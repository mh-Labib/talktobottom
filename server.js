// talktobottom — anonymous random text chat
// Specialty: save a stranger with a name; if the same two people meet again
// randomly, both sides recognise each other. Chat content is NEVER stored
// (except a reported chat, kept for admin review only).
const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'store.json');
const MAX_MSG = 1000;

// ---------- one-time photo: PREMIUM-ONLY, locked by default ----------
// Labib's rule: photo sharing stays LOCKED for the public until he says to
// open it. Server-side enforcement (client UI lock alone is not enough):
//   PREMIUM_PHOTO=1        -> feature exists, but only for premium users
//   PREMIUM_TOKEN=<secret> -> clients presenting this token are premium
//   PREMIUM_PHOTO_FREE=1   -> Labib opened it: everyone may use it
// With none of these set (default), every photo event is rejected.
const PREMIUM_PHOTO = process.env.PREMIUM_PHOTO === '1';
const PREMIUM_PHOTO_FREE = process.env.PREMIUM_PHOTO_FREE === '1';
const PREMIUM_TOKEN = process.env.PREMIUM_TOKEN || '';
const MAX_PHOTO_B64 = 900 * 1024; // ~675KB image after base64
const PHOTO_TTL_MS = 5 * 60 * 1000;
const pendingPhotos = new Map(); // photoId -> {from, to, dataUrl, at, timer}
// After a one-time view the image is gone from chat, but a copy is held
// server-side for 2 minutes ONLY so the viewer can report it (safety);
// it can never be fetched again — photoReport is its only exit.
const reportablePhotos = new Map(); // photoId -> {from, to, dataUrl, timer}

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (req, res) => res.json({ ok: true, online: io.engine.clientsCount }));
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' }, maxHttpBufferSize: 2 * 1024 * 1024 });

// ---------- persistent store (pair links + blocks + reports only) ----------
// Scale note: move this to Postgres/Redis when users grow (see README).
let store = { pairs: {}, blocks: {}, reports: [] };
try { store = Object.assign(store, JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'))); } catch (e) { /* first run */ }
let saveTimer = null;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
      fs.writeFileSync(DATA_FILE, JSON.stringify(store));
    } catch (e) { console.error('persist failed', e.message); }
  }, 250);
}

const hash = (id) => crypto.createHash('sha256').update(String(id)).digest('hex');
const pairKey = (a, b) => [a, b].sort().join(':');
function getPair(a, b) {
  const k = pairKey(a, b);
  if (!store.pairs[k]) store.pairs[k] = { names: {}, lastMet: null, metCount: 0 };
  return store.pairs[k];
}
const isBlocked = (a, b) =>
  (store.blocks[a] || []).includes(b) || (store.blocks[b] || []).includes(a);

// ---------- matchmaking ----------
let queue = []; // {socket, scope}
const partnerOf = new Map(); // socketId -> socketId
const roomLog = new Map();   // socketId -> [{from:'me'|'stranger', text}] (memory only, for reports)

function broadcastOnline() { io.emit('online', io.engine.clientsCount); }

function tryMatch(entry) {
  queue = queue.filter(q => q.socket.id !== entry.socket.id && q.socket.connected);
  const idx = queue.findIndex(q =>
    q.socket.id !== entry.socket.id &&
    q.socket.connected &&
    (q.scope === entry.scope || q.scope === 'worldwide' || entry.scope === 'worldwide') &&
    !isBlocked(q.socket.data.hash, entry.socket.data.hash));
  if (idx === -1) { queue.push(entry); entry.socket.emit('searching'); return; }
  const other = queue.splice(idx, 1)[0];
  connectPair(entry.socket, other.socket);
}

function connectPair(a, b) {
  partnerOf.set(a.id, b.id); partnerOf.set(b.id, a.id);
  roomLog.set(a.id, []); roomLog.set(b.id, []);
  // NOTHING persists unless someone explicitly saved this stranger.
  // No save -> no pair record, no recognition on a future rematch.
  const pair = store.pairs[pairKey(a.data.hash, b.data.hash)];
  const recognised = !!(pair && Object.keys(pair.names).length);
  if (recognised) { pair.metCount += 1; pair.lastMet = Date.now(); persist(); }
  for (const [me, them] of [[a, b], [b, a]]) {
    me.emit('matched', {
      savedName: recognised ? (pair.names[me.data.hash] || null) : null,
      previouslyMet: recognised,
      theySavedMe: recognised && !!pair.names[them.data.hash],
      metCount: recognised ? pair.metCount : 1,
    });
  }
}

function dropPhotosFor(socketId) {
  for (const [id, p] of pendingPhotos) {
    if (p.from === socketId || p.to === socketId) { clearTimeout(p.timer); pendingPhotos.delete(id); }
  }
  for (const [id, p] of reportablePhotos) {
    if (p.from === socketId || p.to === socketId) { clearTimeout(p.timer); reportablePhotos.delete(id); }
  }
}

function endPair(socket, notifyPartner = true) {
  const pid = partnerOf.get(socket.id);
  partnerOf.delete(socket.id); roomLog.delete(socket.id);
  queue = queue.filter(q => q.socket.id !== socket.id);
  dropPhotosFor(socket.id);
  if (pid) {
    partnerOf.delete(pid); roomLog.delete(pid);
    dropPhotosFor(pid);
    if (notifyPartner) io.to(pid).emit('partnerLeft');
  }
}

const LINK_RE = /(https?:\/\/|www\.|\b[\w.-]+\.(com|net|org|bd|io|me|xyz)\b|01[3-9]\d{8})/i;

const REACTIONS = ['❤️', '😂', '😮', '😢', '😠', '👍', '🔥', '🥰'];
let msgSeq = 0;

io.on('connection', (socket) => {
  const auth = socket.handshake.auth || {};
  const deviceId = auth.deviceId || socket.id;
  socket.data.hash = hash(deviceId); // only the hash is ever stored
  socket.data.lastMsg = 0;
  socket.data.lastPhoto = 0;
  socket.data.premium = PREMIUM_PHOTO_FREE ||
    (PREMIUM_PHOTO && PREMIUM_TOKEN && auth.premiumToken === PREMIUM_TOKEN);
  socket.emit('features', {
    premiumPhoto: PREMIUM_PHOTO || PREMIUM_PHOTO_FREE, // feature exists at all
    canPhoto: !!socket.data.premium,                    // this user may use it
  });
  broadcastOnline();

  socket.on('find', ({ scope } = {}) => {
    endPair(socket, true); // partner must be told, not left hanging
    tryMatch({ socket, scope: scope === 'bd' ? 'bd' : 'worldwide' });
  });

  socket.on('message', ({ text, replyTo } = {}) => {
    const pid = partnerOf.get(socket.id);
    if (!pid || typeof text !== 'string') return;
    text = text.trim().slice(0, MAX_MSG);
    if (!text) return;
    const now = Date.now();
    if (now - socket.data.lastMsg < 300) { socket.emit('system', 'Ektu dhire likho 🙂'); return; }
    socket.data.lastMsg = now;
    if (LINK_RE.test(text)) { socket.emit('system', 'Link / phone number deya nishiddho.'); return; }
    // replyTo: {id, text, who} from new clients, plain string from old ones
    let quote = null;
    if (replyTo && typeof replyTo === 'object' && replyTo.text) {
      quote = {
        id: String(replyTo.id || '').slice(0, 40),
        text: String(replyTo.text).slice(0, 200),
        who: replyTo.who === 'me' ? 'me' : 'them',
      };
    } else if (replyTo) {
      quote = { id: '', text: String(replyTo).slice(0, 200), who: 'them' };
    }
    const msg = { id: 'm' + (++msgSeq) + '-' + now.toString(36), text, replyTo: quote, at: now };
    (roomLog.get(socket.id) || []).push({ from: 'me', text });
    (roomLog.get(pid) || []).push({ from: 'stranger', text });
    io.to(pid).emit('message', msg);
    socket.emit('sent', msg);
  });

  // ----- quick reactions (Messenger style) -----
  socket.on('react', ({ msgId, emoji } = {}) => {
    const pid = partnerOf.get(socket.id);
    if (!pid || !REACTIONS.includes(emoji)) return;
    io.to(pid).emit('reaction', { msgId: String(msgId || '').slice(0, 40), emoji });
  });

  // ----- one-time photo (premium only, locked by default) -----
  socket.on('photo', ({ dataUrl } = {}) => {
    const pid = partnerOf.get(socket.id);
    if (!socket.data.premium) { socket.emit('photoLocked'); return; }
    if (!pid || typeof dataUrl !== 'string') return;
    if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(dataUrl)) {
      socket.emit('system', 'Shudhu chhobi pathano jabe.'); return;
    }
    if (dataUrl.length > MAX_PHOTO_B64) { socket.emit('system', 'Chhobi ta beshi boro.'); return; }
    const now = Date.now();
    if (now - socket.data.lastPhoto < 5000) { socket.emit('system', 'Ektu opekkha kore abar chhobi pathao.'); return; }
    socket.data.lastPhoto = now;
    const id = 'p' + (++msgSeq) + '-' + now.toString(36);
    const timer = setTimeout(() => {
      if (pendingPhotos.delete(id)) {
        io.to(pid).emit('photoExpired', { id });
        socket.emit('photoExpired', { id });
      }
    }, PHOTO_TTL_MS);
    pendingPhotos.set(id, { from: socket.id, to: pid, dataUrl, at: now, timer });
    (roomLog.get(socket.id) || []).push({ from: 'me', text: '[one-time photo]' });
    (roomLog.get(pid) || []).push({ from: 'stranger', text: '[one-time photo]' });
    io.to(pid).emit('photoOffer', { id }); // image itself is NOT sent yet
    socket.emit('photoSent', { id });
  });

  socket.on('photoView', ({ id } = {}) => {
    const p = pendingPhotos.get(id);
    if (!p || p.to !== socket.id) { socket.emit('photoExpired', { id }); return; }
    clearTimeout(p.timer); pendingPhotos.delete(id); // one view only, then gone
    const rtimer = setTimeout(() => reportablePhotos.delete(id), 2 * 60 * 1000);
    reportablePhotos.set(id, { from: p.from, to: p.to, dataUrl: p.dataUrl, timer: rtimer });
    socket.emit('photoData', { id, dataUrl: p.dataUrl });
    io.to(p.from).emit('photoViewed', { id });
  });

  socket.on('photoDecline', ({ id } = {}) => {
    const p = pendingPhotos.get(id);
    if (!p || p.to !== socket.id) return;
    clearTimeout(p.timer); pendingPhotos.delete(id);
    io.to(p.from).emit('photoExpired', { id });
  });

  // Report an unviewed photo: image moves into the report for admin review
  // and is deleted from the chat. (Viewed photos are already gone.)
  socket.on('photoReport', ({ id } = {}) => {
    const p = pendingPhotos.get(id) || reportablePhotos.get(id);
    if (!p || p.to !== socket.id) return;
    clearTimeout(p.timer); pendingPhotos.delete(id); reportablePhotos.delete(id);
    const sender = io.sockets.sockets.get(p.from);
    store.reports.push({
      at: new Date().toISOString(),
      reporter: socket.data.hash,
      reported: sender ? sender.data.hash : null,
      reason: 'one-time photo report',
      log: (roomLog.get(socket.id) || []).slice(-100),
      photo: p.dataUrl,
    });
    if (store.reports.length > 500) store.reports = store.reports.slice(-500);
    persist();
    socket.emit('reported');
    io.to(p.from).emit('photoExpired', { id });
  });

  socket.on('typing', (on) => { const pid = partnerOf.get(socket.id); if (pid) io.to(pid).emit('typing', !!on); });
  socket.on('seen', () => { const pid = partnerOf.get(socket.id); if (pid) io.to(pid).emit('seen'); });

  // ----- specialty: save stranger with a name -----
  socket.on('saveStranger', ({ name } = {}) => {
    const pid = partnerOf.get(socket.id);
    const partner = pid && io.sockets.sockets.get(pid);
    if (!partner || !name) return;
    name = String(name).trim().slice(0, 40);
    if (!name) return;
    const pair = getPair(socket.data.hash, partner.data.hash); // record created ONLY on explicit save
    pair.names[socket.data.hash] = name;
    pair.lastMet = Date.now(); pair.metCount = Math.max(1, pair.metCount);
    persist();
    socket.emit('saved', { name });
  });

  socket.on('savedList', () => {
    const me = socket.data.hash, list = [];
    for (const [k, pair] of Object.entries(store.pairs)) {
      if (!pair.names[me]) continue;
      const partnerHash = k.split(':').find(h => h !== me);
      list.push({ partnerHash, name: pair.names[me], lastMet: pair.lastMet, metCount: pair.metCount });
    }
    list.sort((x, y) => (y.lastMet || 0) - (x.lastMet || 0));
    socket.emit('savedList', list);
  });

  socket.on('renameSaved', ({ partnerHash, name } = {}) => {
    const pair = store.pairs[pairKey(socket.data.hash, partnerHash || '')];
    if (pair && pair.names[socket.data.hash] && name) {
      pair.names[socket.data.hash] = String(name).trim().slice(0, 40); persist();
    }
    socket.emit('savedListRefresh');
  });

  socket.on('deleteSaved', ({ partnerHash } = {}) => {
    const k = pairKey(socket.data.hash, partnerHash || '');
    const pair = store.pairs[k];
    if (pair) {
      delete pair.names[socket.data.hash];
      if (!Object.keys(pair.names).length) delete store.pairs[k]; // record fully removed
      persist();
    }
    socket.emit('savedListRefresh');
  });

  socket.on('block', () => {
    const pid = partnerOf.get(socket.id);
    const partner = pid && io.sockets.sockets.get(pid);
    if (partner) {
      const me = socket.data.hash;
      store.blocks[me] = store.blocks[me] || [];
      if (!store.blocks[me].includes(partner.data.hash)) store.blocks[me].push(partner.data.hash);
      persist();
    }
    endPair(socket); socket.emit('blocked');
  });

  socket.on('report', ({ reason } = {}) => {
    const pid = partnerOf.get(socket.id);
    const partner = pid && io.sockets.sockets.get(pid);
    store.reports.push({
      at: new Date().toISOString(),
      reporter: socket.data.hash,
      reported: partner ? partner.data.hash : null,
      reason: String(reason || '').slice(0, 200),
      log: (roomLog.get(socket.id) || []).slice(-100), // only reported chats are kept
    });
    if (store.reports.length > 500) store.reports = store.reports.slice(-500);
    persist();
    socket.emit('reported');
  });

  socket.on('end', () => endPair(socket));
  socket.on('disconnect', () => { endPair(socket); broadcastOnline(); });
});

server.listen(PORT, () => console.log(`talktobottom running on http://localhost:${PORT}`));

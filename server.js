// Kotha — anonymous random text chat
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

// ---------- Speedies: public anonymous photo feed (Instagram Instants style) ----------
// Person-to-person chat photo sharing is REMOVED. A Speedy is public: everyone
// can see everyone's Speedies for 12h, then it expires. Stored in memory only
// (gone on restart), anonymous (no names), reportable, rate/size limited.
// Emergency off-switch: SPEEDIES_DISABLED=1. TTL override for tests: SPEEDY_TTL_MS.
const SPEEDIES_DISABLED = process.env.SPEEDIES_DISABLED === '1';
const MAX_SPEEDY_B64 = 900 * 1024; // ~675KB image after base64
const SPEEDY_TTL_MS = Number(process.env.SPEEDY_TTL_MS) || 12 * 60 * 60 * 1000;
const SPEEDY_RATE_MS = Number(process.env.SPEEDY_RATE_MS ?? 5000);
const SPEEDY_REPORT_HIDE = Number(process.env.SPEEDY_REPORT_HIDE) || 3; // unique reports -> hidden
const MAX_SPEEDIES = 200;
const speedies = new Map(); // id -> {id, ownerHash, dataUrl, at, expiresAt, reports:Set, hidden}
let speedySeq = 0;
function pruneSpeedies() {
  const now = Date.now();
  for (const [id, sp] of speedies) {
    if (sp.expiresAt <= now) { speedies.delete(id); io.emit('speedyRemoved', { id }); }
  }
}
setInterval(pruneSpeedies, 60 * 1000).unref?.();
function speedyView(sp, meHash) {
  return { id: sp.id, dataUrl: sp.dataUrl, at: sp.at, expiresAt: sp.expiresAt, mine: sp.ownerHash === meHash };
}
function speedyListFor(meHash) {
  pruneSpeedies();
  return [...speedies.values()]
    .filter(sp => !sp.hidden && !sp.reports.has(meHash))
    .sort((a, b) => b.at - a.at)
    .map(sp => speedyView(sp, meHash));
}
const app = express();
app.use(express.static(path.join(__dirname, 'public')));
// Lightweight health check — GitHub Actions pings this every 10 minutes
// (.github/workflows/keep-alive.yml) so Render's free plan does not spin
// the service down after ~15 idle minutes and freeze the next visitor.
app.get('/health', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ ok: true, online: io.engine.clientsCount, speedies: speedies.size, uptime: Math.round(process.uptime()) });
});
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

function endPair(socket, notifyPartner = true) {
  const pid = partnerOf.get(socket.id);
  partnerOf.delete(socket.id); roomLog.delete(socket.id);
  queue = queue.filter(q => q.socket.id !== socket.id);
  if (pid) {
    partnerOf.delete(pid); roomLog.delete(pid);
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
  socket.data.lastSpeedy = 0;
  socket.emit('features', { speedies: !SPEEDIES_DISABLED });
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
    if (now - socket.data.lastMsg < 300) { socket.emit('system', 'Slow down a little 🙂'); return; }
    socket.data.lastMsg = now;
    if (LINK_RE.test(text)) { socket.emit('system', 'Links and phone numbers are not allowed.'); return; }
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

  // ----- Speedies: public photo feed (no person-to-person photo) -----
  socket.on('speedyList', () => socket.emit('speedyList', speedyListFor(socket.data.hash)));

  socket.on('speedyUpload', ({ dataUrl } = {}) => {
    if (SPEEDIES_DISABLED) { socket.emit('speedyError', 'Speedies are currently turned off.'); return; }
    if (typeof dataUrl !== 'string' ||
        !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(dataUrl)) {
      socket.emit('speedyError', 'Only photos can be uploaded.'); return;
    }
    if (dataUrl.length > MAX_SPEEDY_B64) { socket.emit('speedyError', 'That photo is too large.'); return; }
    const now = Date.now();
    if (now - socket.data.lastSpeedy < SPEEDY_RATE_MS) {
      socket.emit('speedyError', 'Please wait a moment before posting another Speedy.'); return;
    }
    socket.data.lastSpeedy = now;
    pruneSpeedies();
    while (speedies.size >= MAX_SPEEDIES) { // evict oldest
      const oldest = [...speedies.values()].sort((a, b) => a.at - b.at)[0];
      speedies.delete(oldest.id); io.emit('speedyRemoved', { id: oldest.id });
    }
    const sp = {
      id: 'sp' + (++speedySeq) + '-' + now.toString(36),
      ownerHash: socket.data.hash, dataUrl,
      at: now, expiresAt: now + SPEEDY_TTL_MS,
      reports: new Set(), hidden: false,
    };
    speedies.set(sp.id, sp);
    socket.emit('speedyUploaded', { id: sp.id, expiresAt: sp.expiresAt });
    // everyone sees it (mine flag is per-viewer, so emit per socket)
    for (const [, other] of io.sockets.sockets) {
      other.emit('speedyNew', speedyView(sp, other.data.hash));
    }
  });

  socket.on('speedyGet', ({ id } = {}) => {
    pruneSpeedies();
    const sp = speedies.get(id);
    if (!sp || sp.hidden || sp.reports.has(socket.data.hash)) {
      socket.emit('speedyGone', { id }); return;
    }
    socket.emit('speedyData', speedyView(sp, socket.data.hash));
  });

  socket.on('speedyDelete', ({ id } = {}) => {
    const sp = speedies.get(id);
    if (!sp || sp.ownerHash !== socket.data.hash) return;
    speedies.delete(id);
    io.emit('speedyRemoved', { id });
  });

  socket.on('speedyReport', ({ id } = {}) => {
    const sp = speedies.get(id);
    if (!sp) { socket.emit('speedyReported', { id }); return; }
    sp.reports.add(socket.data.hash);
    socket.emit('speedyReported', { id });
    socket.emit('speedyRemoved', { id }); // gone for the reporter right away
    if (!sp.hidden && sp.reports.size >= SPEEDY_REPORT_HIDE) {
      sp.hidden = true;
      store.reports.push({
        at: new Date().toISOString(),
        reporter: socket.data.hash,
        reported: sp.ownerHash,
        reason: 'speedy hidden after ' + sp.reports.size + ' reports',
        log: [],
        photo: sp.dataUrl, // admin review only
      });
      if (store.reports.length > 500) store.reports = store.reports.slice(-500);
      persist();
      speedies.delete(id);
      io.emit('speedyRemoved', { id });
    }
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

server.listen(PORT, () => console.log(`Kotha running on http://localhost:${PORT}`));

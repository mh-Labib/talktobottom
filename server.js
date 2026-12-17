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

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (req, res) => res.json({ ok: true, online: io.engine.clientsCount }));
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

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

io.on('connection', (socket) => {
  const deviceId = (socket.handshake.auth && socket.handshake.auth.deviceId) || socket.id;
  socket.data.hash = hash(deviceId); // only the hash is ever stored
  socket.data.lastMsg = 0;
  broadcastOnline();

  socket.on('find', ({ scope } = {}) => {
    endPair(socket, false);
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
    const msg = { text, replyTo: replyTo ? String(replyTo).slice(0, 200) : null, at: now };
    (roomLog.get(socket.id) || []).push({ from: 'me', text });
    (roomLog.get(pid) || []).push({ from: 'stranger', text });
    io.to(pid).emit('message', msg);
    socket.emit('sent', msg);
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

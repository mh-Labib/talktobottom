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
const { createBotSession, botGreeting, getBotReply, botBrainMode } = require('./bot-brain');
const Games = require('./games');

const PORT = process.env.PORT || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'store.json');
const MAX_MSG = 1000;
// Voice messages are relayed partner-to-partner in memory only. The audio is
// never written to the store, room log, disk, or Cloudinary.
const MAX_VOICE_SECONDS = 60;
const MIN_VOICE_SECONDS = 0.3;
const MAX_VOICE_DATA_URL = 2200 * 1024; // allows processed 60s WAV; normal Opus/AAC is far smaller
const VOICE_RATE_MS = Number(process.env.VOICE_RATE_MS ?? 1000);
const VOICE_MIME_RE = /^audio\/(webm|ogg|mp4|mpeg|aac|x-m4a|wav)(?:\s*;\s*codecs?=[a-z0-9.,_-]+)?$/i;
const VOICE_EFFECTS = new Set([
  'normal', 'baby', 'deep', 'robot', 'echo', 'chipmunk',
  // Character-inspired archetype presets (local pitch/EQ/space effects,
  // not cloned actor voices).
  'thor', 'captain-america', 'iron-man', 'doctor-doom', 'loki',
  'black-widow', 'agent-carter', 'wonder-woman', 'ms-marvel',
]);
// Kotha Bot fallback: only after a real human search fails. It is always
// explicitly labelled as an AI bot in the client — never a fake human.
// BOT_WAIT_MS is configurable for tests; production default is 18 seconds.
const BOT_DISABLED = process.env.BOT_DISABLED === '1';
const BOT_WAIT_MS = Number(process.env.BOT_WAIT_MS ?? 18000);
const BOT_REPLY_MIN_MS = Number(process.env.BOT_REPLY_MIN_MS ?? 700);
const BOT_REPLY_MAX_MS = Number(process.env.BOT_REPLY_MAX_MS ?? 4500);

// ---------- Speedies: public anonymous photo feed (Instagram Instants style) ----------
// Person-to-person chat photo sharing is REMOVED. A Speedy is public: everyone
// can see everyone's Speedies for a full 12h, then it expires and is deleted.
// PERSISTENCE: with Cloudinary env vars set (CLOUDINARY_CLOUD_NAME /
// CLOUDINARY_API_KEY / CLOUDINARY_API_SECRET) the image lives on Cloudinary
// with expiry+owner-hash in its context metadata, and unexpired Speedies are
// reloaded from Cloudinary on every boot — so restarts/redeploys do NOT lose
// them before 12h. Without those env vars it falls back to memory only
// (gone on restart) and logs a loud warning. Anonymous (no names),
// reportable, rate/size limited.
// Emergency off-switch: SPEEDIES_DISABLED=1. TTL override for tests: SPEEDY_TTL_MS.
const SPEEDIES_DISABLED = process.env.SPEEDIES_DISABLED === '1';
const MAX_SPEEDY_B64 = 900 * 1024; // ~675KB image after base64
const SPEEDY_TTL_MS = Number(process.env.SPEEDY_TTL_MS) || 12 * 60 * 60 * 1000;
const SPEEDY_RATE_MS = Number(process.env.SPEEDY_RATE_MS ?? 5000);
const SPEEDY_REPORT_HIDE = Number(process.env.SPEEDY_REPORT_HIDE) || 3; // unique reports -> hidden
const MAX_SPEEDIES = 200;
const speedies = new Map(); // id -> {id, ownerHash, dataUrl, cloudId, at, expiresAt, reports:Set, hidden}
let speedySeq = 0;

// --- Cloudinary REST (no SDK dependency; Node >=18 fetch + SHA1 signing) ---
const CLD = {
  cloud: process.env.CLOUDINARY_CLOUD_NAME || '',
  key: process.env.CLOUDINARY_API_KEY || '',
  secret: process.env.CLOUDINARY_API_SECRET || '',
  base: (process.env.CLOUDINARY_API_BASE || 'https://api.cloudinary.com').replace(/\/$/, ''),
  folder: process.env.CLOUDINARY_SPEEDY_FOLDER || 'kotha-speedies',
  tag: 'kotha-speedy',
};
const cloudinaryOn = !!(CLD.cloud && CLD.key && CLD.secret);
let speediesLoaded = !cloudinaryOn; // memory mode: nothing to load
function cldSign(params) {
  const str = Object.keys(params).sort().map(k => k + '=' + params[k]).join('&') + CLD.secret;
  return crypto.createHash('sha1').update(str).digest('hex');
}
async function cldUpload(sp, dataUrl) {
  const timestamp = Math.floor(Date.now() / 1000);
  const context = 'owner=' + sp.ownerHash + '|at=' + sp.at + '|expires=' + sp.expiresAt;
  const params = { context, folder: CLD.folder, public_id: sp.id, tags: CLD.tag, timestamp };
  const form = new FormData();
  form.append('file', dataUrl);
  form.append('api_key', CLD.key);
  for (const [k, v] of Object.entries(params)) form.append(k, String(v));
  form.append('signature', cldSign(params));
  const r = await fetch(CLD.base + '/v1_1/' + CLD.cloud + '/image/upload', { method: 'POST', body: form });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.secure_url) throw new Error('cloudinary upload ' + r.status + ' ' + (j.error?.message || ''));
  sp.cloudId = j.public_id; sp.dataUrl = j.secure_url;
}
async function cldDestroy(cloudId) {
  if (!cloudinaryOn || !cloudId) return;
  try {
    const timestamp = Math.floor(Date.now() / 1000);
    const params = { public_id: cloudId, timestamp };
    const form = new FormData();
    form.append('api_key', CLD.key);
    for (const [k, v] of Object.entries(params)) form.append(k, String(v));
    form.append('signature', cldSign(params));
    await fetch(CLD.base + '/v1_1/' + CLD.cloud + '/image/destroy', { method: 'POST', body: form });
  } catch (e) { console.error('cloudinary destroy failed', cloudId, e.message); }
}
async function loadSpeediesFromCloudinary() {
  if (!cloudinaryOn) {
    console.warn('⚠️ Speedies: Cloudinary env vars nai — memory-only mode, restart/redeploy hole Speedy muche jabe. 12h guarantee-r jonno CLOUDINARY_CLOUD_NAME/API_KEY/API_SECRET set koro.');
    return;
  }
  try {
    const auth = Buffer.from(CLD.key + ':' + CLD.secret).toString('base64');
    const url = CLD.base + '/v1_1/' + CLD.cloud + '/resources/image/tags/' + CLD.tag + '?context=true&max_results=500';
    const r = await fetch(url, { headers: { Authorization: 'Basic ' + auth } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('cloudinary list ' + r.status + ' ' + (j.error?.message || ''));
    const now = Date.now(); let loaded = 0, expired = 0;
    for (const res of (j.resources || [])) {
      const ctx = (res.context && (res.context.custom || res.context)) || {};
      const at = Number(ctx.at) || Date.parse(res.created_at) || now;
      const expiresAt = Number(ctx.expires) || (at + SPEEDY_TTL_MS);
      const id = String(res.public_id || '').split('/').pop();
      if (!id || !res.secure_url) continue;
      if (expiresAt <= now) { expired++; cldDestroy(res.public_id); continue; }
      if (speedies.has(id)) continue;
      const sp = { id, ownerHash: ctx.owner || '', dataUrl: res.secure_url, cloudId: res.public_id,
                   at, expiresAt, reports: new Set(), hidden: false };
      speedies.set(id, sp); loaded++;
      for (const [, other] of io.sockets.sockets) other.emit('speedyNew', speedyView(sp, other.data.hash));
    }
    speediesLoaded = true;
    console.log('☁️ Speedies: Cloudinary theke ' + loaded + ' ta reload holo (' + expired + ' expired delete) — restart-eo 12h thakbe.');
  } catch (e) {
    speediesLoaded = true;
    console.error('⚠️ Speedies Cloudinary load failed (memory fallback for new posts):', e.message);
  }
}
function removeSpeedy(id) { // map + cloudinary + notify everyone
  const sp = speedies.get(id);
  if (!sp) return;
  speedies.delete(id);
  io.emit('speedyRemoved', { id });
  if (sp.cloudId) cldDestroy(sp.cloudId);
}
function pruneSpeedies() {
  const now = Date.now();
  for (const [id, sp] of [...speedies]) {
    if (sp.expiresAt <= now) removeSpeedy(id);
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
  res.json({ ok: true, online: io.engine.clientsCount, speedies: speedies.size, speediesStorage: cloudinaryOn ? 'cloudinary' : 'memory', speediesLoaded, botChats: botSessions.size, botBrain: botBrainMode, games: activeGames.size, uptime: Math.round(process.uptime()) });
});
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' }, maxHttpBufferSize: 3 * 1024 * 1024 });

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

// ---------- Kotha Bot (clearly labelled AI fallback) ----------
// Brain lives in bot-brain.js: rich local Bangla/Banglish/English engine,
// plus optional Groq LLM when GROQ_API_KEY is set (local fallback on any
// error). Always labelled AI — no fake name, gender, age or human story.
const botSessions = new Map(); // socketId -> session state (memory only)

function clearBotSession(socket) {
  const session = botSessions.get(socket.id);
  if (!session) return;
  (session.timers || []).forEach(t => clearTimeout(t));
  botSessions.delete(socket.id);
}

function scheduleBotMessage(socket, session, text, delay) {
  const typingTimer = setTimeout(() => {
    if (!botSessions.has(socket.id) || !socket.connected) return;
    socket.emit('typing', true);
  }, Math.max(150, delay - 650));
  const msgTimer = setTimeout(() => {
    if (!botSessions.has(socket.id) || !socket.connected) return;
    socket.emit('typing', false);
    const msg = { id: 'bot-' + (++msgSeq) + '-' + Date.now().toString(36), text, replyTo: null, at: Date.now(), isBot: true };
    (roomLog.get(socket.id) || []).push({ from: 'stranger', text });
    socket.emit('message', msg);
  }, delay);
  session.timers.push(typingTimer, msgTimer);
}

function startBotChat(socket, scope) {
  if (BOT_DISABLED || !socket.connected || partnerOf.has(socket.id)) return;
  queue = queue.filter(q => q.socket.id !== socket.id);
  clearBotSession(socket);
  const session = createBotSession(scope);
  botSessions.set(socket.id, session);
  roomLog.set(socket.id, []);
  socket.emit('matched', {
    isBot: true,
    botName: 'Kotha Bot',
    savedName: null,
    previouslyMet: false,
    theySavedMe: false,
    metCount: 1,
  });
  scheduleBotMessage(socket, session, botGreeting(session), 1100);
}

function notifyBotUsersHumanWaiting(seeker) {
  if (!seeker) return;
  for (const [socketId, session] of botSessions) {
    const user = io.sockets.sockets.get(socketId);
    if (!user || user.id === seeker.socket.id || !user.connected) continue;
    const compatible = session.scope === seeker.scope || session.scope === 'worldwide' || seeker.scope === 'worldwide';
    if (compatible && !isBlocked(user.data.hash, seeker.socket.data.hash)) {
      user.emit('humanAvailable');
    }
  }
}

// ---------- matchmaking ----------
let queue = []; // {socket, scope}
const partnerOf = new Map(); // socketId -> socketId
const roomLog = new Map();   // socketId -> [{from:'me'|'stranger', text}] (memory only, for reports)


// ---------- mini-games (2-player, server-authoritative; see games.js) ----------
// Invite flow: one side taps a game -> partner gets accept/decline popup ->
// accept starts a synced game, decline/timeout/cancel posts a system
// message in chat (like 'left the chat'). Kotha Bot auto-accepts and plays
// simple AI as player 1, still clearly labelled AI everywhere.
const GAMES_ENABLED = process.env.GAMES_ENABLED === '1'; // OFF until Labib approves sample (env only for tests)
const GAME_INVITE_MS = Number(process.env.GAME_INVITE_MS ?? 30000);
const activeGames = new Map();   // socketId -> {g, players:[idA,idB|'bot'], wins:[a,b], timers:[]}
const pendingInvites = new Map(); // inviter socketId -> {game, to, timer}
const pairWins = new Map();      // sorted socket ids -> [winsA, winsB] for this pairing

function gamePartnerId(socket){
  if (botSessions.has(socket.id)) return 'bot';
  return partnerOf.get(socket.id) || null;
}
function winsFor(a, b){
  const k=[a,b].sort().join(':');
  if(!pairWins.has(k)) pairWins.set(k,[0,0]);
  return pairWins.get(k);
}
function emitGameState(rec){
  rec.players.forEach((id,p)=>{
    if(id==='bot') return;
    const sock=io.sockets.sockets.get(id);
    if(sock) sock.emit('gameState', { ...Games.view(rec.g,p), wins: rec.players[0]===id?rec.wins:[rec.wins[1],rec.wins[0]] });
  });
}
function clearGameTimers(rec){ (rec.timers||[]).forEach(t=>{clearTimeout(t);clearInterval(t);}); rec.timers=[]; }
function endActiveGame(socketId, notifyText){
  const rec=activeGames.get(socketId); if(!rec) return;
  clearGameTimers(rec);
  rec.players.forEach(id=>{ if(id!=='bot') activeGames.delete(id); });
  if(notifyText) rec.players.forEach(id=>{
    if(id!=='bot'&&id!==socketId) io.to(id).emit('gameEnded',{text:notifyText});
  });
}
function cancelInvite(socketId, reason){
  const inv=pendingInvites.get(socketId); if(!inv) return false;
  clearTimeout(inv.timer); pendingInvites.delete(socketId);
  if(inv.to!=='bot') io.to(inv.to).emit('gameInviteGone',{game:inv.game,reason});
  return true;
}
function scheduleBotGameMove(rec){
  if(rec.players[1]!=='bot'||rec.g.over) return;
  const fast={flappy:150,chicken:160,slap:150,wrestle:230,rope:230,spike:280,crash:300,
              hammer:220,darts:220,archery:220,stack:220};
  const base=fast[rec.g.type];
  const delay = base ? base+Math.random()*220 : 650+Math.random()*800;
  const t=setTimeout(()=>{
    if(activeGames.get(rec.players[0])!==rec||rec.g.over) return;
    if(Games.botShouldMove(rec.g)){
      const mv=Games.botMove(rec.g);
      if(mv && Games.applyMove(rec.g,1,mv)) afterGameMove(rec);
      else if(mv) emitGameState(rec);
    }
    scheduleBotGameMove(rec);
  }, delay);
  rec.timers.push(t);
}
function afterGameMove(rec){
  if(rec.g.over && !rec.counted){
    rec.counted=true;
    if(rec.g.winner===0||rec.g.winner===1) rec.wins[rec.g.winner]++;
    rec.players.forEach(id=>{ if(id!=='bot')
      io.to(id).emit('gameSystem',{text:'🎮 '+rec.g.name+' finished — '+
        (rec.g.winner===-1?'it was a draw!':(rec.players[rec.g.winner]===id?'you won! 🏆':(rec.players[rec.g.winner]==='bot'?'Kotha Bot won.':'the stranger won.')))}); });
  }
  emitGameState(rec);
}
function startGame(inviterId, partnerId, type){
  const g=Games.createGame(type);
  const wins=winsFor(inviterId, partnerId==='bot'?'bot:'+inviterId:partnerId);
  // wins array is keyed by sorted ids; orient to [inviter, partner]
  const sorted=[inviterId, partnerId==='bot'?'bot:'+inviterId:partnerId].sort();
  const oriented = sorted[0]===inviterId ? wins : [wins[1],wins[0]];
  const rec={g, players:[inviterId,partnerId], wins:oriented, rawWins:wins, sorted, timers:[], counted:false};
  // keep rec.wins writes flowing into the stored pair wins
  rec.wins=new Proxy(oriented,{set(t,k,v){t[k]=v;
    if(sorted[0]===inviterId) wins[k]=v; else wins[1-k]=v; return true;}});
  activeGames.set(inviterId,rec);
  if(partnerId!=='bot') activeGames.set(partnerId,rec);
  rec.players.forEach((id,p)=>{ if(id!=='bot')
    io.to(id).emit('gameStart',{game:type,name:g.name,icon:g.icon,you:p,
      vsBot:partnerId==='bot'}); });
  emitGameState(rec);
  if(Games.REALTIME.has(type)){
    const iv=setInterval(()=>{
      if(activeGames.get(inviterId)!==rec){clearInterval(iv);return;}
      if(Games.tick(rec.g,Date.now())) afterGameMove(rec);
    }, 33);
    iv.unref?.(); rec.timers.push(iv);
  }
  scheduleBotGameMove(rec);
  return rec;
}

function broadcastOnline() { io.emit('online', io.engine.clientsCount); }

function tryMatch(entry) {
  queue = queue.filter(q => {
    const keep = q.socket.id !== entry.socket.id && q.socket.connected;
    if (!keep && q.botTimer) clearTimeout(q.botTimer);
    return keep;
  });
  const idx = queue.findIndex(q =>
    q.socket.id !== entry.socket.id &&
    q.socket.connected &&
    (q.scope === entry.scope || q.scope === 'worldwide' || entry.scope === 'worldwide') &&
    !isBlocked(q.socket.data.hash, entry.socket.data.hash));
  if (idx === -1) {
    queue.push(entry);
    entry.socket.emit('searching');
    notifyBotUsersHumanWaiting(entry);
    if (!BOT_DISABLED) {
      entry.botTimer = setTimeout(() => {
        // Only fall back if this exact search is still waiting for a human.
        if (!queue.includes(entry) || !entry.socket.connected || partnerOf.has(entry.socket.id)) return;
        queue = queue.filter(q => q !== entry);
        startBotChat(entry.socket, entry.scope);
      }, BOT_WAIT_MS);
      entry.botTimer.unref?.();
    }
    return;
  }
  const other = queue.splice(idx, 1)[0];
  if (other.botTimer) clearTimeout(other.botTimer);
  if (entry.botTimer) clearTimeout(entry.botTimer);
  connectPair(entry.socket, other.socket);
}

function connectPair(a, b) {
  clearBotSession(a); clearBotSession(b);
  partnerOf.set(a.id, b.id); partnerOf.set(b.id, a.id);
  roomLog.set(a.id, []); roomLog.set(b.id, []);
  // NOTHING persists unless someone explicitly saved this stranger.
  // No save -> no pair record, no recognition on a future rematch.
  const pair = store.pairs[pairKey(a.data.hash, b.data.hash)];
  const recognised = !!(pair && Object.keys(pair.names).length);
  if (recognised) { pair.metCount += 1; pair.lastMet = Date.now(); persist(); }
  for (const [me, them] of [[a, b], [b, a]]) {
    me.emit('matched', {
      isBot: false,
      savedName: recognised ? (pair.names[me.data.hash] || null) : null,
      previouslyMet: recognised,
      theySavedMe: recognised && !!pair.names[them.data.hash],
      metCount: recognised ? pair.metCount : 1,
    });
  }
}

function endPair(socket, notifyPartner = true) {
  cancelInvite(socket.id, 'left');
  const _pid0 = partnerOf.get(socket.id);
  if (_pid0) cancelInvite(_pid0, 'left');
  endActiveGame(socket.id, notifyPartner ? '🎮 The stranger left, so the game ended.' : null);
  clearBotSession(socket);
  const pid = partnerOf.get(socket.id);
  partnerOf.delete(socket.id); roomLog.delete(socket.id);
  queue = queue.filter(q => {
    if (q.socket.id === socket.id && q.botTimer) clearTimeout(q.botTimer);
    return q.socket.id !== socket.id;
  });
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
  socket.data.lastVoice = 0;
  socket.data.lastSpeedy = 0;
  socket.emit('features', { speedies: !SPEEDIES_DISABLED, kothaBot: !BOT_DISABLED, voiceMessages: true, games: GAMES_ENABLED });
  broadcastOnline();

  socket.on('find', ({ scope } = {}) => {
    endPair(socket, true); // partner must be told, not left hanging
    tryMatch({ socket, scope: scope === 'bd' ? 'bd' : 'worldwide' });
  });

  socket.on('message', ({ text, replyTo } = {}) => {
    const pid = partnerOf.get(socket.id);
    const botSession = botSessions.get(socket.id);
    if ((!pid && !botSession) || typeof text !== 'string') return;
    text = text.trim().slice(0, MAX_MSG);
    if (!text) return;
    const now = Date.now();
    if (!botSession && now - socket.data.lastMsg < 300) { socket.emit('system', 'Slow down a little 🙂'); return; }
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
    socket.emit('sent', msg);
    if (botSession) {
      const seenTimer = setTimeout(() => {
        if (botSessions.has(socket.id) && socket.connected) socket.emit('seen');
      }, 350);
      botSession.timers.push(seenTimer);
      // Queue replies so multi-message bursts stay in order. Typing delay
      // is proportional to reply length (reading + typing), clamped to
      // BOT_REPLY_MIN_MS..BOT_REPLY_MAX_MS (tests set a tiny window).
      botSession.queue = (botSession.queue || Promise.resolve()).then(async () => {
        if (!botSessions.has(socket.id) || !socket.connected) return;
        socket.emit('typing', true);
        const started = Date.now();
        let reply;
        try { reply = await getBotReply(botSession, text); }
        catch (e) { console.error('Kotha Bot reply failed:', e.message); reply = 'Hmm, ekta chhoto problem holo. Abar bolo to?'; }
        const proportional = 500 + Math.min(3200, reply.length * 22) + Math.floor(Math.random() * 500);
        const delay = Math.max(BOT_REPLY_MIN_MS, Math.min(BOT_REPLY_MAX_MS, proportional));
        const wait = Math.max(0, delay - (Date.now() - started));
        await new Promise(r => { const t = setTimeout(r, wait); botSession.timers.push(t); });
        if (!botSessions.has(socket.id) || !socket.connected) return;
        socket.emit('typing', false);
        const bmsg = { id: 'bot-' + (++msgSeq) + '-' + Date.now().toString(36), text: reply, replyTo: null, at: Date.now(), isBot: true };
        (roomLog.get(socket.id) || []).push({ from: 'stranger', text: reply });
        socket.emit('message', bmsg);
      }).catch(e => console.error('Kotha Bot queue failed:', e.message));
      return;
    }
    (roomLog.get(pid) || []).push({ from: 'stranger', text });
    io.to(pid).emit('message', msg);
  });

  // ----- voice messages (WhatsApp/Messenger style, relay only) -----
  // Audio is validated and forwarded to the current partner (or acknowledged
  // by Kotha Bot). It is deliberately NOT added to roomLog/store/disk, so a
  // later report cannot persist the recording either.
  socket.on('voiceMessage', ({ clientId, dataUrl, mimeType, duration, originalDuration, waveform, effect } = {}) => {
    const pid = partnerOf.get(socket.id);
    const botSession = botSessions.get(socket.id);
    const fail = (text) => socket.emit('voiceError', { clientId: String(clientId || '').slice(0, 80), text });
    if (!pid && !botSession) { fail('Connect with a stranger first, then send a voice message.'); return; }
    const now = Date.now();
    if (now - socket.data.lastVoice < VOICE_RATE_MS) { fail('Please wait a moment before sending another voice message.'); return; }

    const dur = Number(duration);
    const origDur = Number(originalDuration ?? duration);
    const fx = String(effect || 'normal').toLowerCase();
    if (!VOICE_EFFECTS.has(fx)) { fail('That voice effect is not available.'); return; }
    if (!Number.isFinite(origDur) || origDur < MIN_VOICE_SECONDS || origDur > MAX_VOICE_SECONDS + 0.25 ||
        !Number.isFinite(dur) || dur < 0.15 || dur > 95) {
      fail('Voice messages can be up to 60 seconds.'); return;
    }
    if (typeof dataUrl !== 'string' || dataUrl.length > MAX_VOICE_DATA_URL) {
      fail('That voice message is too large.'); return;
    }
    const match = /^data:([^;,]+(?:\s*;\s*codecs?=[a-z0-9.,_-]+)?);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(dataUrl);
    const mime = String(mimeType || (match && match[1]) || '').trim();
    if (!match || !VOICE_MIME_RE.test(mime) || !VOICE_MIME_RE.test(match[1].trim())) {
      fail('That audio format is not supported.'); return;
    }
    // Reject obviously truncated/non-canonical base64 without decoding/storing it.
    if (match[2].length % 4 === 1) { fail('That voice message could not be read.'); return; }

    const peaks = Array.isArray(waveform)
      ? waveform.slice(0, 48).map(v => {
          const n = Number(v);
          return Number.isFinite(n) ? Math.max(0.04, Math.min(1, Math.round(n * 1000) / 1000)) : 0.08;
        })
      : [];
    while (peaks.length < 24) peaks.push(0.12 + ((peaks.length * 37) % 40) / 100);

    socket.data.lastVoice = now;
    const msg = {
      id: 'v' + (++msgSeq) + '-' + now.toString(36),
      clientId: String(clientId || '').slice(0, 80),
      kind: 'voice',
      mimeType: mime,
      duration: Math.round(dur * 10) / 10,
      originalDuration: Math.round(origDur * 10) / 10,
      waveform: peaks,
      effect: fx,
      at: now,
    };
    // Sender already has the audio locally; ack without echoing it back.
    socket.emit('voiceSent', msg);
    if (botSession) {
      const seenTimer = setTimeout(() => {
        if (botSessions.has(socket.id) && socket.connected) socket.emit('seen');
      }, 350);
      botSession.timers.push(seenTimer);
      const lang = botSession.lang || 'en';
      const fxName = {
        baby: 'baby', deep: 'deep', robot: 'robot', echo: 'echo', chipmunk: 'chipmunk',
        thor: 'Thor-inspired', 'captain-america': 'Captain America-inspired',
        'iron-man': 'Iron Man-inspired', 'doctor-doom': 'Doctor Doom-inspired',
        loki: 'Loki-inspired', 'black-widow': 'Black Widow-inspired',
        'agent-carter': 'Agent Carter-inspired',
        'wonder-woman': 'Wonder Woman-inspired', 'ms-marvel': 'Ms Marvel-inspired',
      }[fx];
      const ack = lang === 'bn'
        ? `🎤 তোমার ভয়েস মেসেজটা পেয়েছি${fxName ? ` — ${fxName} effect-টা বেশ মজার হয়েছে!` : '!'} আমি AI, তাই শুনে উত্তর দিতে পারি না, কিন্তু টেক্সটে আড্ডা চলুক।`
        : lang === 'banglish'
          ? `🎤 Tomar voice message ta peyechi${fxName ? ` — ${fxName} effect ta besh mojar hoise!` : '!'} Ami AI, tai shune uttor dite pari na, kintu text-e adda choluk.`
          : `🎤 I got your voice message${fxName ? ` — the ${fxName} effect sounds fun!` : '!'} I’m an AI and can’t listen to it, but let’s keep chatting in text.`;
      scheduleBotMessage(socket, botSession, ack, 1100);
      return;
    }
    io.to(pid).emit('voiceMessage', { ...msg, dataUrl });
  });

  socket.on('voicePlayed', ({ msgId } = {}) => {
    const pid = partnerOf.get(socket.id);
    if (pid) io.to(pid).emit('voicePlayed', { msgId: String(msgId || '').slice(0, 80) });
  });

  // ----- quick reactions (Messenger style) -----
  socket.on('react', ({ msgId, emoji } = {}) => {
    if (!REACTIONS.includes(emoji)) return;
    const botSession = botSessions.get(socket.id);
    if (botSession) {
      const now = Date.now();
      if (now - (botSession.lastReactionReply || 0) > 20000) {
        botSession.lastReactionReply = now;
        const lang = botSession.lang || 'en';
        const text = lang === 'bn' ? `${emoji} ধন্যবাদ! আড্ডাটা ভালো লাগছে।`
          : lang === 'banglish' ? `${emoji} Dhonnobad! Adda ta bhalo lagche.`
          : `${emoji} Thanks! I’m enjoying our chat.`;
        scheduleBotMessage(socket, botSession, text, 900);
      }
      return;
    }
    const pid = partnerOf.get(socket.id);
    if (!pid) return;
    io.to(pid).emit('reaction', { msgId: String(msgId || '').slice(0, 40), emoji });
  });

  // ----- Speedies: public photo feed (no person-to-person photo) -----
  socket.on('speedyList', () => socket.emit('speedyList', speedyListFor(socket.data.hash)));

  socket.on('speedyUpload', async ({ dataUrl } = {}) => {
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
      removeSpeedy(oldest.id);
    }
    const sp = {
      id: 'sp' + (++speedySeq) + '-' + now.toString(36) + '-' + crypto.randomBytes(3).toString('hex'),
      ownerHash: socket.data.hash, dataUrl, cloudId: null,
      at: now, expiresAt: now + SPEEDY_TTL_MS,
      reports: new Set(), hidden: false,
    };
    if (cloudinaryOn) {
      try { await cldUpload(sp, dataUrl); } // image + expiry/owner metadata -> Cloudinary
      catch (e) {
        console.error('speedy cloudinary upload failed:', e.message);
        socket.emit('speedyError', 'Photo upload failed, please try again.'); return;
      }
    }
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
    removeSpeedy(id); // also deletes from Cloudinary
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
      removeSpeedy(id); // hidden for everyone + deleted from Cloudinary
    }
  });


  // ----- mini-games -----
  socket.on('gameCatalog', () => socket.emit('gameCatalog', GAMES_ENABLED ? Games.CATALOG : []));
  socket.on('gameRequest', ({ game } = {}) => {
    if (!GAMES_ENABLED) { socket.emit('gameSystem', { text: '🎮 Games are temporarily unavailable.' }); return; }
    if (!Games.byId[game]) return;
    const pid = gamePartnerId(socket);
    if (!pid) { socket.emit('gameSystem', { text: '🎮 Connect with a stranger first, then tap a game.' }); return; }
    if (activeGames.has(socket.id) && !activeGames.get(socket.id).g.over) return;
    if (pendingInvites.has(socket.id)) return;
    endActiveGame(socket.id, null); // clear a finished game before a rematch/new one
    const meta = Games.byId[game];
    if (pid === 'bot') {
      socket.emit('gameRequestSent', { game, name: meta.name, vsBot: true });
      const t = setTimeout(() => {
        if (!botSessions.has(socket.id) || !socket.connected) return;
        socket.emit('gameSystem', { text: '🤖 Kotha Bot accepted your ' + meta.name + ' challenge!' });
        startGame(socket.id, 'bot', game);
      }, Number(process.env.GAME_BOT_ACCEPT_MS ?? 900));
      t.unref?.();
      return;
    }
    const timer = setTimeout(() => {
      if (!pendingInvites.delete(socket.id)) return;
      socket.emit('gameInviteTimeout', { game });
      socket.emit('gameSystem', { text: '🎮 The stranger did not answer your ' + meta.name + ' challenge.' });
      io.to(pid).emit('gameInviteGone', { game, reason: 'timeout' });
    }, GAME_INVITE_MS);
    timer.unref?.();
    pendingInvites.set(socket.id, { game, to: pid, timer });
    socket.emit('gameRequestSent', { game, name: meta.name, vsBot: false });
    io.to(pid).emit('gameInvite', { game, name: meta.name, icon: meta.icon, how: meta.how });
  });
  socket.on('gameRespond', ({ accept } = {}) => {
    // find an invite addressed to me
    let inviterId = null, inv = null;
    for (const [id, v] of pendingInvites) if (v.to === socket.id) { inviterId = id; inv = v; break; }
    if (!inv) return;
    clearTimeout(inv.timer); pendingInvites.delete(inviterId);
    const meta = Games.byId[inv.game];
    if (!accept) {
      io.to(inviterId).emit('gameDeclined', { game: inv.game });
      io.to(inviterId).emit('gameSystem', { text: '🎮 The stranger declined the game (' + meta.name + ').' });
      socket.emit('gameSystem', { text: '🎮 You declined the ' + meta.name + ' game.' });
      return;
    }
    if (partnerOf.get(socket.id) !== inviterId) return; // pair changed meanwhile
    io.to(inviterId).emit('gameSystem', { text: '🎮 The stranger accepted! ' + meta.name + ' started.' });
    socket.emit('gameSystem', { text: '🎮 You accepted! ' + meta.name + ' started.' });
    startGame(inviterId, socket.id, inv.game);
  });
  socket.on('gameCancel', () => {
    if (cancelInvite(socket.id, 'cancelled'))
      socket.emit('gameSystem', { text: '🎮 Game request cancelled.' });
  });
  socket.on('gameMove', (move) => {
    const rec = activeGames.get(socket.id); if (!rec) return;
    const p = rec.players.indexOf(socket.id); if (p < 0) return;
    // light rate limit for tap races / paddle updates
    const now = Date.now();
    const spammy = Games.REALTIME.has(rec.g.type) ||
      ['rope','wrestle','stack','hammer','darts','archery','slap'].includes(rec.g.type);
    if (spammy && now - (socket.data.lastGameMove || 0) < 24) return;
    socket.data.lastGameMove = now;
    if (Games.applyMove(rec.g, p, move || {})) afterGameMove(rec);
  });
  socket.on('gameLeave', () => {
    endActiveGame(socket.id, '🎮 The stranger left the game.');
    cancelInvite(socket.id, 'left');
  });

  socket.on('typing', (on) => { const pid = partnerOf.get(socket.id); if (pid) io.to(pid).emit('typing', !!on); });
  socket.on('seen', () => { const pid = partnerOf.get(socket.id); if (pid) io.to(pid).emit('seen'); });

  // ----- specialty: save stranger with a name -----
  socket.on('saveStranger', ({ name } = {}) => {
    if (botSessions.has(socket.id)) {
      socket.emit('system', '🤖 Kotha Bot is an AI companion, so it cannot be saved as a stranger.');
      return;
    }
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
    if (botSessions.has(socket.id)) {
      socket.emit('system', '🤖 Kotha Bot cannot be blocked. Tap Next to look for a human.');
      return;
    }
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
    if (botSessions.has(socket.id)) {
      socket.emit('system', '🤖 You are chatting with Kotha Bot, an AI companion. Tap Next to look for a human.');
      return;
    }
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

server.listen(PORT, () => { console.log(`Kotha running on http://localhost:${PORT}`); loadSpeediesFromCloudinary(); });

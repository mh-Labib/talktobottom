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
// Kotha Bot fallback: only after a real human search fails. It is always
// explicitly labelled as an AI bot in the client — never a fake human.
// BOT_WAIT_MS is configurable for tests; production default is 18 seconds.
const BOT_DISABLED = process.env.BOT_DISABLED === '1';
const BOT_WAIT_MS = Number(process.env.BOT_WAIT_MS ?? 18000);
const BOT_REPLY_MIN_MS = Number(process.env.BOT_REPLY_MIN_MS ?? 900);
const BOT_REPLY_MAX_MS = Number(process.env.BOT_REPLY_MAX_MS ?? 2400);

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
  res.json({ ok: true, online: io.engine.clientsCount, speedies: speedies.size, speediesStorage: cloudinaryOn ? 'cloudinary' : 'memory', speediesLoaded, botChats: botSessions.size, uptime: Math.round(process.uptime()) });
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

// ---------- Kotha Bot (clearly labelled AI fallback, local rules only) ----------
// No external AI API and no pretend-human identity: no fake name, gender,
// age, photo, location or personal history. Replies are generated locally.
const botSessions = new Map(); // socketId -> session state (memory only)

function detectBotLang(text, fallback = 'en') {
  if (/[\u0980-\u09FF]/.test(text)) return 'bn';
  const t = ' ' + text.toLowerCase().replace(/[^a-z0-9 ]/g, ' ') + ' ';
  const banglish = [' ami ', ' tumi ', ' apni ', ' kemon ', ' valo ', ' bhalo ', ' ki ', ' korcho ', ' koro ', ' ache ', ' nai ', ' na ', ' ha ', ' hmm ', ' bhai ', ' apu ', ' cha ', ' class ', ' pora ', ' ghum ', ' khaiso ', ' khaisi ', ' bolo ', ' shuno ', ' ekhon ', ' ajke ', ' kalke ', ' mon ', ' kharap ', ' lagche ', ' lagtese ', ' hocche ', ' hoise ', ' jani ', ' bujhlam ', ' thik ', ' accha ', ' assalamu ', ' dhonnobad ', ' moja ', ' birokto ', ' eka ', ' bondhu '];
  if (banglish.some(w => t.includes(w))) return 'banglish';
  return /[a-z]/i.test(text) ? 'en' : fallback;
}

const BOT_LINES = {
  greeting: {
    bn: [
      'হ্যালো! আমি Kotha Bot — একজন AI সঙ্গী, মানুষ নই। এখন কোনো stranger পাওয়া যায়নি, তাই আমি আছি। কেমন আছো?',
      'আসসালামু আলাইকুম! আমি Kotha Bot, AI। মানুষ খুঁজে না পাওয়া পর্যন্ত আমার সাথে আড্ডা দিতে পারো। আজকের দিনটা কেমন গেল?',
      'হাই! আমি Kotha Bot 🤖 AI সঙ্গী হিসেবে আছি। চাইলে মানুষ খুঁজতে যেকোনো সময় Next চাপতে পারো। কী নিয়ে কথা বলতে ইচ্ছে করছে?'
    ],
    banglish: [
      'Hello! Ami Kotha Bot — ekjon AI companion, manush na. Ekhon kono stranger pawa jayni, tai ami achi. Kemon acho?',
      'Assalamu alaikum! Ami Kotha Bot, AI. Manush khuje na pawa porjonto amar sathe adda dite paro. Ajker din ta kemon gelo?',
      'Hi! Ami Kotha Bot 🤖 AI companion hishebe achi. Chaile manush khujte jekono somoy Next chapte paro. Ki niye kotha bolte iccha korche?'
    ],
    en: [
      'Hello! I’m Kotha Bot — an AI companion, not a human. No stranger was available just now, so I’m here. How are you doing?',
      'Hi there! I’m Kotha Bot, an AI companion — not a human. We can chat until you tap Next to look for a human again. How has your day been?',
      'Hey! Kotha Bot here 🤖 I’m an AI companion, not a human. What would you like to talk about?'
    ]
  },
  identity: {
    bn: ['আমি Kotha Bot, একটি AI। আমার বয়স, লিঙ্গ বা ব্যক্তিগত জীবন নেই — মানুষ সাজার চেষ্টাও করি না।', 'আমি মানুষ নই, AI সঙ্গী। আমার বয়স বা লিঙ্গ নেই। তুমি চাইলে Next চেপে মানুষ খুঁজতে পারো।'],
    banglish: ['Ami Kotha Bot, ekta AI. Amar boyosh, gender ba personal life nai — manush shajar cheshtao kori na.', 'Ami manush na, AI companion. Amar boyosh ba gender nai. Chaile Next chepe manush khujte paro.'],
    en: ['I’m Kotha Bot, an AI. I don’t have an age, gender, or personal life — and I won’t pretend to be human.', 'I’m not a human; I’m an AI companion with no age or gender. You can tap Next anytime to look for a human.']
  },
  howAreYou: {
    bn: ['আমি AI, তাই আমার অনুভূতি নেই — কিন্তু তোমার সাথে কথা বলতে ভালো লাগছে বলতে পারি। তুমি কেমন আছো?', 'আমার দিনটা কোড আর কথাতেই কাটে 😄 তোমার খবর বলো, আজ মন কেমন?'],
    banglish: ['Ami AI, tai amar onubhuti nai — kintu tomar sathe kotha bolte bhalo lagche bolte pari. Tumi kemon acho?', 'Amar din ta code ar kothatei kate 😄 Tomar khobor bolo, aj mon kemon?'],
    en: ['As an AI I don’t have feelings, but I’m glad to chat with you. How are you?', 'My day is all code and conversation 😄 How is yours going?']
  },
  fine: {
    bn: ['শুনে ভালো লাগলো। আজকের সবচেয়ে ভালো মুহূর্তটা কী ছিল?', 'বাহ, ভালো! এখন আড্ডা, গল্প, নাকি হালকা মজার কিছু শুনতে চাও?'],
    banglish: ['Shune bhalo laglo. Ajker shobcheye bhalo moment ta ki chilo?', 'Bah, bhalo! Ekhon adda, golpo, naki halka mojar kichu shunte chao?'],
    en: ['Glad to hear that. What was the best part of your day?', 'Nice! Want casual chat, a tiny story, or something funny?']
  },
  sad: {
    bn: ['শুনে খারাপ লাগলো। আমি AI, তবু মন দিয়ে শুনতে পারি। কী হয়েছে, চাইলে ধীরে ধীরে বলো।', 'মন খারাপ থাকলে কথা বলাটাই অনেক সময় হালকা করে। আমি আছি — কী নিয়ে সবচেয়ে বেশি চাপ লাগছে?', 'আজ একটু নিজের যত্ন নিও: পানি খাও, একটু হাঁটো বা কাছের কারো সাথে কথা বলো। চাইলে এখানেই বলো, আমি শুনছি।'],
    banglish: ['Shune kharap laglo. Ami AI, tobu mon diye shunte pari. Ki hoise, chaile dhire dhire bolo.', 'Mon kharap thakle kotha bolatai onek somoy halka kore. Ami achi — ki niye shobcheye beshi chap lagche?', 'Aj ektu nijer jotno nio: pani khao, ektu hato ba kacher karo sathe kotha bolo. Chaile ekhanei bolo, ami shunchi.'],
    en: ['I’m sorry you’re feeling low. I’m an AI, but I can listen. What happened?', 'Talking can make a heavy day feel a little lighter. I’m here — what’s weighing on you most?', 'Please take a small kind step for yourself: drink some water, step outside, or message someone you trust. You can also tell me here.']
  },
  bored: {
    bn: ['বিরক্ত লাগছে? একটা খেলা খেলি — আমি তিনটা শব্দ বলবো, তুমি এক লাইনে গল্প বানাবে: মেঘ, কবুতর, চা।', 'চলো ছোট্ট আড্ডা দিই। তুমি বেশি পছন্দ করো কোনটা: বৃষ্টির দিন, শীতের সকাল, নাকি পূর্ণিমার রাত?', 'বোর লাগলে Speedies ঘুরে দেখতে পারো, অথবা আমাকে আজকের অদ্ভুত কোনো ঘটনা বলো।'],
    banglish: ['Birokto lagche? Ekta khela kheli — ami tinta shobdo bolbo, tumi ek line e golpo banaba: megh, kobutor, cha.', 'Cholo chhoto adda dii. Tumi beshi pochondo koro konta: brishtir din, shiter shokal, naki purnimar raat?', 'Bore lagle Speedies ghure dekhte paro, othoba amake ajker odbhut kono ghotona bolo.'],
    en: ['Bored? Let’s play: I’ll give three words and you make a one-line story — cloud, pigeon, tea.', 'Let’s chat. Which do you prefer: a rainy day, a winter morning, or a full-moon night?', 'You could peek at Speedies, or tell me the strangest thing that happened today.']
  },
  cuet: {
    bn: ['CUET-এর আড্ডা মানেই ক্লাস, ল্যাব, অ্যাসাইনমেন্ট আর চায়ের দোকানের গল্প। আজ ক্যাম্পাসে দিনটা কেমন গেল?', 'CUET জীবনে সবচেয়ে কঠিন কোনটা লাগে — সকালের ক্লাস, ল্যাব রিপোর্ট, নাকি পরীক্ষার আগের রাত?', 'পাহাড়ঘেরা ক্যাম্পাসে সন্ধ্যার হাওয়া কিন্তু আলাদা। তোমার প্রিয় আড্ডার জায়গা কোনটা?'],
    banglish: ['CUET er adda manei class, lab, assignment ar cha er dokaner golpo. Aj campus e din ta kemon gelo?', 'CUET jibone shobcheye kothin konta lage — shokaler class, lab report, naki porikkhar ager raat?', 'Pahar-ghera campus e shondhar hawa kintu alada. Tomar priyo addar jayga konta?'],
    en: ['CUET life sounds like classes, labs, assignments, and tea-stall stories. How was campus today?', 'What feels hardest at CUET: morning classes, lab reports, or the night before an exam?', 'Evenings around the green campus must feel special. What’s your favourite hangout spot?']
  },
  study: {
    bn: ['পড়াশোনা নিয়ে চাপ থাকলে ছোট ছোট ভাগে ভাগ করে শুরু করো — ২৫ মিনিট পড়া, ৫ মিনিট বিরতি। কোন বিষয়টা আটকাচ্ছে?', 'আমি সাধারণ ধারণা বুঝিয়ে দিতে পারি। কোন টপিকটা নিয়ে সমস্যা হচ্ছে?', 'অ্যাসাইনমেন্টের আগে মূল পয়েন্টগুলো লিখে ফেললে কাজটা সহজ হয়। তুমি কোনটা দিয়ে শুরু করতে চাও?'],
    banglish: ['Porashona niye chap thakle chhoto chhoto bhage bhag kore shuru koro — 25 minute pora, 5 minute break. Kon subject ta atkacche?', 'Ami general concept bujhiye dite pari. Kon topic ta niye problem hocche?', 'Assignment er age main point gula likhe felle kaj ta shohoj hoy. Tumi konta diye shuru korte chao?'],
    en: ['If study pressure is high, split it into small blocks: 25 minutes on, 5 minutes off. Which subject is stuck?', 'I can explain general concepts. Which topic are you struggling with?', 'Listing the main points first makes assignments easier. Where would you like to start?']
  },
  food: {
    bn: ['চা নাকি কফি — এই বিতর্কে তুমি কোন দলে? আমি AI, তবু চায়ের পক্ষে ভোট দিলাম ☕', 'খাওয়া হয়েছে? আড্ডার আগে পেট খালি থাকলে মনও খালি লাগে। আজ কী খেলে?', 'বিরিয়ানি, খিচুড়ি, নাকি ফুচকা — একটা বেছে নিতে হলে কোনটা?'],
    banglish: ['Cha naki coffee — ei bitorke tumi kon dole? Ami AI, tobu cha er pokkhe vote dilam ☕', 'Khawa hoise? Addar age pet khali thakle mono khali lage. Aj ki khele?', 'Biryani, khichuri, naki fuchka — ekta beche nite hole konta?'],
    en: ['Tea or coffee — which side are you on? As an AI, I’m voting tea ☕', 'Have you eaten? Chatting on an empty stomach is hard. What did you have today?', 'Biryani, khichuri, or fuchka — if you had to pick one, which wins?']
  },
  joke: {
    bn: ['কবুতরটা মেঘকে বলল, “তুমি এত নরম কেন?” মেঘ বলল, “আমি তো প্রতিদিন আকাশে ভেসে বেড়াই, চাপ নিই না!” 😄', 'Wi-Fi রাউটারটা দুঃখী কেন? কারণ সে সবার সাথে কানেক্টেড, কিন্তু কেউ তার খবর নেয় না 😄'],
    banglish: ['Kobutor ta megh ke bollo, “Tumi eto norom keno?” Megh bollo, “Ami to protidin akashe bheshe berai, chap nii na!” 😄', 'Wi-Fi router ta dukhi keno? Karon se shobar sathe connected, kintu keu tar khobor ney na 😄'],
    en: ['Why did the pigeon sit on the cloud? It wanted a soft place to send its messages from 😄', 'Why was the Wi-Fi router lonely? Everyone connected to it, but nobody asked how it was 😄']
  },
  thanks: {
    bn: ['তোমাকেও ধন্যবাদ! আরো আড্ডা দিতে চাইলে আমি আছি, মানুষ খুঁজতে চাইলে Next চাপো।', 'স্বাগতম ☁️ কথা বলতে ভালো লাগলো।'],
    banglish: ['Tomakeo dhonnobad! Aro adda dite chaile ami achi, manush khujte chaile Next chapo.', 'Welcome ☁️ Kotha bolte bhalo laglo.'],
    en: ['You’re welcome! I’m here if you want to keep chatting, or tap Next to look for a human.', 'Anytime ☁️ Glad we could talk.']
  },
  bye: {
    bn: ['বিদায়! ভালো থেকো। মানুষের সাথে কথা বলতে চাইলে Next চাপলেই হবে।', 'আবার কথা হবে আশা করি। নিজের যত্ন নিও ☁️'],
    banglish: ['Biday! Bhalo theko. Manusher sathe kotha bolte chaile Next chaplei hobe.', 'Abar kotha hobe asha kori. Nijer jotno nio ☁️'],
    en: ['Goodbye! Take care. Tap Next whenever you want to look for a human.', 'Hope we chat again. Take care ☁️']
  },
  romantic: {
    bn: ['আমি AI সঙ্গী, প্রেমের সম্পর্ক বা মানুষের মতো রোমান্টিক রোলপ্লে করতে পারি না। তবে বন্ধুর মতো আড্ডা দিতে পারি — দিনটা কেমন গেল বলো।', 'এই জায়গায় আমি সীমা রাখবো, কারণ আমি মানুষ নই। চাইলে গান, সিনেমা বা ক্যাম্পাসের গল্প নিয়ে কথা বলি।'],
    banglish: ['Ami AI companion, premer shomporko ba manusher moto romantic roleplay korte pari na. Tobe bondhur moto adda dite pari — din ta kemon gelo bolo.', 'Ei jaygay ami shima rakhbo, karon ami manush na. Chaile gaan, cinema ba campus er golpo niye kotha boli.'],
    en: ['I’m an AI companion, so I can’t do romance or human-style romantic roleplay. I’m happy to chat as a friendly bot though — how was your day?', 'I’ll keep a clear boundary there because I’m not human. We can talk music, films, or campus stories instead.']
  },
  personal: {
    bn: ['নিজের ফোন নম্বর, ঠিকানা বা সোশ্যাল মিডিয়া এখানে শেয়ার কোরো না — নিরাপত্তার জন্য এগুলো ব্যক্তিগত রাখাই ভালো। অন্য কিছু নিয়ে আড্ডা দিই?', 'আমার কোনো ব্যক্তিগত যোগাযোগের তথ্য নেই, আর তোমারটাও চাইবো না। এখানেই নিরাপদে কথা বলি।'],
    banglish: ['Nijer phone number, thikana ba social media ekhane share koro na — safety er jonno egula personal rakhai bhalo. Onno kichu niye adda dii?', 'Amar kono personal contact info nai, ar tomarta o chaibo na. Ekhanei nirapode kotha boli.'],
    en: ['Please don’t share your phone number, address, or social accounts here — keeping those private is safer. Shall we chat about something else?', 'I don’t have personal contact details, and I won’t ask for yours. Let’s keep the conversation safely here.']
  },
  unsafe: {
    bn: ['এই ধরনের কথায় আমি যাবো না। সম্মানজনক আড্ডা হলে আমি আছি — অন্য বিষয়ে কথা বলি?', 'আমি AI সঙ্গী, অশালীন বা হয়রানিমূলক কথায় অংশ নিই না। চাইলে ভদ্রভাবে নতুন করে শুরু করি।'],
    banglish: ['Ei dhoroner kothay ami jabo na. Shommanjonok adda hole ami achi — onno bishoye kotha boli?', 'Ami AI companion, oshalin ba hoyranimulok kothay ongsho nii na. Chaile bhodro bhabe notun kore shuru kori.'],
    en: ['I won’t join that kind of conversation. I’m happy to keep chatting respectfully about something else.', 'As an AI companion, I don’t take part in explicit or harassing talk. We can restart politely if you like.']
  },
  crisis: {
    bn: ['তুমি নিরাপদে আছো তো? নিজেকে আঘাত করার ইচ্ছে হলে এখনই কাছের বিশ্বস্ত কাউকে জানাও বা জরুরি সেবায় যোগাযোগ করো। আমি AI, কিন্তু তোমার নিরাপত্তা সবচেয়ে গুরুত্বপূর্ণ।', 'এটা শুনে চিন্তা হচ্ছে। একা থেকো না — বিশ্বস্ত বন্ধু, পরিবার বা শিক্ষকের সাথে এখনই কথা বলো। চাইলে এখানে ধীরে ধীরে বলো কী হচ্ছে।'],
    banglish: ['Tumi nirapode acho to? Nijeke aghat korar iccha hole ekhoni kacher bishwasto kauke janao ba emergency service e jogajog koro. Ami AI, kintu tomar safety shobcheye important.', 'Eta shune chinta hocche. Eka theko na — bishwasto bondhu, poribar ba teacher er sathe ekhoni kotha bolo. Chaile ekhane dhire dhire bolo ki hocche.'],
    en: ['Are you safe right now? If you might hurt yourself, please contact a trusted person or emergency services immediately. I’m an AI, and your safety matters most.', 'I’m concerned hearing that. Please don’t stay alone with it — talk to a trusted friend, family member, or teacher now. You can also tell me slowly what’s happening.']
  },
  question: {
    bn: ['ভালো প্রশ্ন। আমার কাছে সব উত্তর নেই, কিন্তু ভাবতে সাহায্য করতে পারি। তুমি নিজে কোন দিকটা বেশি সম্ভব মনে করো?', 'হুম, এটা নিয়ে দুইভাবে ভাবা যায়। তুমি কোন দিকটা আগে জানতে চাও?', 'আমি নিশ্চিত না হলেও আড্ডার ছলে ভাবতে পারি। আরেকটু বিস্তারিত বলবে?'],
    banglish: ['Bhalo proshno. Amar kache shob uttor nai, kintu bhabte shahajjo korte pari. Tumi nije kon dik ta beshi sombhob mone koro?', 'Hmm, eta niye duibhabe bhaba jay. Tumi kon dik ta age jante chao?', 'Ami nishchit na holeo addar chole bhabte pari. Arektu details bolba?'],
    en: ['Good question. I don’t have every answer, but I can think it through with you. Which side seems more likely to you?', 'Hmm, there are a couple of ways to look at that. Which part do you want to explore first?', 'I’m not certain, but I’m happy to reason it out. Can you tell me a bit more?']
  },
  generic: {
    bn: ['হুম, বুঝলাম। তারপর কী হলো?', 'মজার তো! এটা নিয়ে তোমার নিজের ভাবনা কী?', 'আচ্ছা, আরেকটু বলো — আমি শুনছি।', 'এই বিষয়টা আগে এভাবে ভাবিনি। তোমার কাছে সবচেয়ে গুরুত্বপূর্ণ দিক কোনটা?', 'আড্ডা জমছে ☁️ আজ আর কী কী হলো?'],
    banglish: ['Hmm, bujhlam. Tarpor ki holo?', 'Mojar to! Eta niye tomar nijer bhabna ki?', 'Accha, arektu bolo — ami shunchi.', 'Ei bishoy ta age evabe bhabini. Tomar kache shobcheye important dik konta?', 'Adda jomche ☁️ Aj ar ki ki holo?'],
    en: ['Hmm, I see. What happened next?', 'Interesting! What’s your own take on it?', 'Go on — I’m listening.', 'I hadn’t thought of it that way. Which part matters most to you?', 'This chat is warming up ☁️ What else happened today?']
  }
};

function pickBotLine(session, key, lang) {
  const lines = (BOT_LINES[key] && BOT_LINES[key][lang]) || BOT_LINES.generic[lang] || BOT_LINES.generic.en;
  let line = lines[Math.floor(Math.random() * lines.length)];
  if (lines.length > 1 && line === session.lastReply) line = lines[(lines.indexOf(line) + 1) % lines.length];
  session.lastReply = line;
  return line;
}

function botReply(session, rawText) {
  const text = String(rawText || '').trim();
  const lower = text.toLowerCase();
  const lang = detectBotLang(text, session.lang || 'en');
  session.lang = lang;
  session.turn = (session.turn || 0) + 1;

  const nameMatch = text.match(/(?:amar nam|আমার নাম|my name is|i am|i'm)\s+([A-Za-z\u0980-\u09FF]{2,24})/i);
  if (nameMatch && !/bot|ai|student|cuetian/i.test(nameMatch[1])) {
    session.userName = nameMatch[1];
    return lang === 'bn' ? `পরিচিত হয়ে ভালো লাগলো, ${session.userName}। আমি Kotha Bot, AI সঙ্গী। আজ কী নিয়ে আড্ডা দেবে?`
      : lang === 'banglish' ? `Porichito hoye bhalo laglo, ${session.userName}. Ami Kotha Bot, AI companion. Aj ki niye adda diba?`
      : `Nice to meet you, ${session.userName}. I’m Kotha Bot, an AI companion. What shall we chat about?`;
  }

  const has = (re) => re.test(lower) || re.test(text);
  if (has(/suicide|kill myself|end my life|self.?harm|আত্মহত্যা|মরে যেতে|নিজেকে শেষ|more jete chai|nijeke shesh/)) return pickBotLine(session, 'crisis', lang);
  if (has(/sex|nude|naked|porn|horny|অশ্লীল|নগ্ন|যৌন|fuck|bitch|motherfucker|শালা|হারামি/)) return pickBotLine(session, 'unsafe', lang);
  if (has(/phone number|whatsapp|facebook|instagram|insta id|fb id|address|ঠিকানা|ফোন নম্বর|নাম্বার দাও|number dao|tomar number/)) return pickBotLine(session, 'personal', lang);
  if (has(/girlfriend|boyfriend|date me|love you|marry me|kiss|প্রেম|ভালোবাসি|বিয়ে কর|prem kor|bhalobashi|biye kor/)) return pickBotLine(session, 'romantic', lang);
  if (has(/are you (a )?(bot|human|real|boy|girl|male|female)|your (name|age|gender)|tumi ki (bot|manush|chele|meye)|tomar (nam|boyosh|gender)|তুমি কি (বট|মানুষ|ছেলে|মেয়ে)|তোমার (নাম|বয়স)|who are you|tumi ke|তুমি কে/)) return pickBotLine(session, 'identity', lang);
  if (has(/^(hi|hello|hey|assalamu|আসসালামু|হ্যালো|হাই|সালাম)\b/)) return pickBotLine(session, 'greeting', lang);
  if (has(/how are you|kemon acho|কেমন আছো|কেমন আছেন/)) return pickBotLine(session, 'howAreYou', lang);
  if (has(/sad|lonely|depress|upset|crying|মন খারাপ|একা লাগ|কান্না|mon kharap|eka lag|kharap lagche|bhalo lagche na|ভালো লাগছে না/)) return pickBotLine(session, 'sad', lang);
  if (has(/bored|boring|বিরক্ত|বোর|birokto|bore lag/)) return pickBotLine(session, 'bored', lang);
  if (has(/cuet|চুয়েট|campus|ক্যাম্পাস|hall|হল|dept|department|ডিপার্টমেন্ট/)) return pickBotLine(session, 'cuet', lang);
  if (has(/exam|assignment|class|lab|study|porashona|porikkha|পরীক্ষা|অ্যাসাইনমেন্ট|ক্লাস|ল্যাব|পড়াশোনা|math|code|coding/)) return pickBotLine(session, 'study', lang);
  if (has(/tea|coffee|cha|biryani|khichuri|fuchka|hungry|খাবার|চা|কফি|বিরিয়ানি|খিচুড়ি|ফুচকা|khaiso|khele/)) return pickBotLine(session, 'food', lang);
  if (has(/joke|funny|মজার|কৌতুক|mojar|hashao|হাসাও/)) return pickBotLine(session, 'joke', lang);
  if (has(/thank|dhonnobad|ধন্যবাদ|thanks/)) return pickBotLine(session, 'thanks', lang);
  if (has(/bye|goodbye|বিদায়|biday|allah hafez|আল্লাহ হাফেজ/)) return pickBotLine(session, 'bye', lang);
  if (has(/^(valo|bhalo|ভালো|fine|good|great|alhamdulillah|আলহামদুলিল্লাহ)[.! ]*$/)) return pickBotLine(session, 'fine', lang);
  if (text.includes('?') || has(/^(ki|keno|kivabe|kobe|kothay|কী|কেন|কীভাবে|কবে|কোথায়|what|why|how|when|where|which)\b/)) return pickBotLine(session, 'question', lang);
  if (session.turn % 5 === 0) return pickBotLine(session, Math.random() < 0.5 ? 'cuet' : 'bored', lang);
  return pickBotLine(session, 'generic', lang);
}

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
  const session = { scope, lang: 'en', turn: 0, timers: [], lastReply: '' };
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
  scheduleBotMessage(socket, session, pickBotLine(session, 'greeting', 'en'), 1100);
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
  socket.data.lastSpeedy = 0;
  socket.emit('features', { speedies: !SPEEDIES_DISABLED, kothaBot: !BOT_DISABLED });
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
    socket.emit('sent', msg);
    if (botSession) {
      const seenTimer = setTimeout(() => {
        if (botSessions.has(socket.id) && socket.connected) socket.emit('seen');
      }, 350);
      botSession.timers.push(seenTimer);
      const reply = botReply(botSession, text);
      const span = Math.max(0, BOT_REPLY_MAX_MS - BOT_REPLY_MIN_MS);
      const delay = BOT_REPLY_MIN_MS + Math.floor(Math.random() * (span + 1)) + Math.min(900, reply.length * 4);
      scheduleBotMessage(socket, botSession, reply, delay);
      return;
    }
    (roomLog.get(pid) || []).push({ from: 'stranger', text });
    io.to(pid).emit('message', msg);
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

// ============ MAIN (ESM, Baileys v7) ============
import express from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import pino from 'pino';
import mongoose from 'mongoose';
import QRCode from 'qrcode';
import qrcode from 'qrcode-terminal';
import { fileURLToPath, pathToFileURL } from 'url';
import makeWASocket, {
  DisconnectReason, fetchLatestBaileysVersion, Browsers, makeCacheableSignalKeyStore
} from 'baileys';
import config from './config.js';
import { useMongoAuthState, loadSettings, saveSettings, getPassword, regenPassword } from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const logger = pino({ level: 'silent' });
const commands = new Map();          // O(1) command lookup
let settings = { ...config.DEFAULTS }; // memory cache (DB read නැතුව ඉක්මනින්)
let webPassword = '';
let sock = null;
let sentConnectMsg = false;
let pairingRequested = false;
let connState = 'starting';   // starting | qr | connecting | connected
let qrDataUrl = null;
const startedAt = Date.now();

// ---------- load commands/ ----------
async function loadCommands() {
  const dir = path.join(__dirname, 'commands');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    try {
      const c = (await import(pathToFileURL(path.join(dir, f)).href)).default;
      commands.set(c.name, c);
      (c.alias || []).forEach((al) => commands.set(al, c));
    } catch (e) { console.error(`❌ ${f}:`, e.message); }
  }
  console.log(`✅ Commands loaded: ${new Set(commands.values()).size}`);
}

// ---------- message handler ----------
const getText = (msg) =>
  msg.conversation || msg.extendedTextMessage?.text ||
  msg.imageMessage?.caption || msg.videoMessage?.caption || '';

async function handle(m) {
  if (!m.message || m.key.remoteJid === 'status@broadcast') return;
  let msg = m.message;
  if (msg.ephemeralMessage) msg = msg.ephemeralMessage.message;
  if (!msg) return;

  if (settings.autoRead) sock.readMessages([m.key]).catch(() => {});

  const text = getText(msg).trim();
  const prefix = settings.prefix;
  if (!text.startsWith(prefix)) return;

  const from = m.key.remoteJid;
  // v7: sender LID එකක් වෙන්න පුළුවන් -> Alt (phone number) එකත් check කරනවා
  const ids = [m.key.participant, m.key.participantAlt, m.key.remoteJid, m.key.remoteJidAlt, m.key.fromMe && sock.user.id]
    .filter(Boolean).map((j) => j.split('@')[0].split(':')[0]);
  const sender = m.key.participant || from;
  const senderNum = ids[0];
  const isOwner = m.key.fromMe || ids.some((n) => config.OWNER.includes(n));
  if (settings.mode === 'private' && !isOwner) return;

  const [cmdName, ...args] = text.slice(prefix.length).trim().split(/\s+/);
  const cmd = commands.get(cmdName.toLowerCase());
  if (!cmd) return;
  if (cmd.owner && !isOwner) return;

  const ctx = {
    from, sender, senderNum, isOwner, args, text: args.join(' '), prefix,
    settings, commands, startedAt,
    reply: (t) => sock.sendMessage(from, { text: t }, { quoted: m })
  };
  await cmd.run(sock, m, ctx);
}

// ---------- WhatsApp connection ----------
async function startBot() {
  const { state, saveCreds, clear } = await useMongoAuthState(config.SESSION_ID);
  const { version } = await fetchLatestBaileysVersion();

  sock = makeWASocket({
    version, logger,
    auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, logger) },
    browser: Browsers.macOS('Chrome'),
    markOnlineOnConnect: false,
    syncFullHistory: false,
    generateHighQualityLinkPreview: false
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      connState = 'qr';
      QRCode.toDataURL(qr, { margin: 1, width: 300 }).then((u) => (qrDataUrl = u)).catch(() => {});
      if (config.PAIR_NUMBER && !pairingRequested) {
        requestPair(config.PAIR_NUMBER)
          .then((c) => console.log(`\n🔑 PAIRING CODE: ${c}\n`))
          .catch((e) => console.error('Pairing error:', e.message));
      } else if (!config.PAIR_NUMBER) {
        console.log('📱 QR scan කරන්න (නැත්නම් /pair page එක පාවිච්චි කරන්න):');
        qrcode.generate(qr, { small: true });
      }
    }

    if (connection === 'open') {
      console.log('✅ WhatsApp connected');
      pairingRequested = false; connState = 'connected'; qrDataUrl = null;
      if (!sentConnectMsg) {
        sentConnectMsg = true;
        const botNumber = sock.user.id.split('@')[0].split(':')[0];
        const url = config.WEB_URL || `http://localhost:${config.PORT}`;
        await sock.sendMessage(`${botNumber}@s.whatsapp.net`, {
          text:
`✅ *${settings.botName} Connected!*

🤖 Bot Number : ${botNumber}
🔣 Prefix     : ${settings.prefix}
⚙️ Mode       : ${settings.mode}

🌐 Web Panel  : ${url}
🔐 Password   : ${webPassword}

Settings වෙනස් කරන්න web panel එකට login වෙන්න.
Commands බලන්න: ${settings.prefix}menu`
        }).catch((e) => console.error('connect msg error:', e.message));
      }
    }

    if (connection === 'close') {
      connState = 'connecting'; qrDataUrl = null; pairingRequested = false;
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        console.log('❌ Logged out. Session cleared, restarting...');
        await clear();
        sentConnectMsg = false;
        pairingRequested = false;
      }
      setTimeout(startBot, 2000);
    }
  });

  sock.ev.on('messages.upsert', ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const m of messages) handle(m).catch((e) => console.error('cmd error:', e.message));
  });
}

// ---------- Pair code ----------
async function requestPair(number) {
  if (!sock || sock.authState.creds.registered || connState === 'connected') throw new Error('Bot දැනටමත් connect වෙලා');
  if (connState !== 'qr') throw new Error('Bot ready වෙනවා... තත්පර කිහිපයකින් නැවත try කරන්න');
  const n = String(number).replace(/\D/g, '');
  if (n.length < 9 || n.length > 15) throw new Error('Number එක වැරදියි (country code එක්ක, උදා: 94771234567)');
  pairingRequested = true;
  try {
    const code = await sock.requestPairingCode(n);
    return code.match(/.{1,4}/g).join('-');
  } catch (e) { pairingRequested = false; throw e; }
}

// ---------- Web panel ----------
function startWeb() {
  const app = express();
  app.use(express.json({ limit: '10kb' }));
  app.use(express.static(path.join(__dirname, 'public')));

  const tokens = new Map();   // token -> expiry
  const tries = new Map();    // ip -> {n, reset}

  const same = (a, b) => {
    const x = Buffer.from(String(a)), y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  };
  const auth = (req, res, next) => {
    const t = req.headers['x-token'];
    const exp = tokens.get(t);
    if (!exp || exp < Date.now()) return res.status(401).json({ error: 'Unauthorized' });
    next();
  };

  // ----- Pair page (public, bot link වෙලා නැති වෙලාවට විතරයි වැඩ) -----
  app.get('/pair', (req, res) => res.sendFile(path.join(__dirname, 'public', 'pair.html')));
  app.get('/api/status', (req, res) => {
    const botNumber = connState === 'connected' && sock?.user ? sock.user.id.split('@')[0].split(':')[0] : null;
    res.json({ state: connState, qr: connState === 'qr' ? qrDataUrl : null, botNumber });
  });
  const pairTries = new Map();
  app.post('/api/pair', async (req, res) => {
    const ip = req.ip, now = Date.now();
    const r = pairTries.get(ip) || { n: 0, reset: now + 600000 };
    if (now > r.reset) { r.n = 0; r.reset = now + 600000; }
    if (r.n >= 8) return res.status(429).json({ error: 'Too many attempts. විනාඩි 10කින් try කරන්න.' });
    r.n++; pairTries.set(ip, r);
    try { res.json({ code: await requestPair(req.body.number) }); }
    catch (e) { res.status(400).json({ error: e.message }); }
  });

  app.post('/api/login', (req, res) => {
    const ip = req.ip, now = Date.now();
    const r = tries.get(ip) || { n: 0, reset: now + 600000 };
    if (now > r.reset) { r.n = 0; r.reset = now + 600000; }
    if (r.n >= 10) return res.status(429).json({ error: 'Too many attempts. පස්සේ try කරන්න.' });
    r.n++; tries.set(ip, r);
    if (!same(req.body.password || '', webPassword)) return res.status(401).json({ error: 'Password වැරදියි' });
    const token = crypto.randomBytes(24).toString('hex');
    tokens.set(token, now + 3600000);
    res.json({ token });
  });

  app.get('/api/settings', auth, (req, res) => {
    const botNumber = sock?.user ? sock.user.id.split('@')[0].split(':')[0] : null;
    res.json({ settings, botNumber, uptime: Math.floor((Date.now() - startedAt) / 1000) });
  });

  app.post('/api/settings', auth, async (req, res) => {
    const b = req.body || {};
    const next = { ...settings };
    if (typeof b.botName === 'string' && b.botName.trim()) next.botName = b.botName.trim().slice(0, 30);
    if (typeof b.prefix === 'string' && b.prefix.trim()) next.prefix = b.prefix.trim().slice(0, 3);
    if (['public', 'private'].includes(b.mode)) next.mode = b.mode;
    if (typeof b.autoRead === 'boolean') next.autoRead = b.autoRead;
    settings = next;
    await saveSettings(settings);
    res.json({ ok: true, settings });
  });

  app.post('/api/password', auth, async (req, res) => {
    webPassword = await regenPassword();
    tokens.clear();
    // අලුත් password එක bot ගේ own chat එකට යවනවා
    if (sock?.user) {
      const n = sock.user.id.split('@')[0].split(':')[0];
      sock.sendMessage(`${n}@s.whatsapp.net`, { text: `🔐 New Web Password: ${webPassword}` }).catch(() => {});
    }
    res.json({ ok: true, message: 'අලුත් password එක WhatsApp එකට යැව්වා' });
  });

  app.listen(config.PORT, () => console.log(`🌐 Web panel: http://localhost:${config.PORT}`));
}

// ---------- boot ----------
(async () => {
  await mongoose.connect(config.MONGODB_URI);
  console.log('✅ MongoDB connected');
  settings = await loadSettings(config.DEFAULTS);
  webPassword = await getPassword();
  await loadCommands();
  startWeb();
  await startBot();
})();

process.on('unhandledRejection', (e) => console.error('unhandled:', e?.message || e));
process.on('uncaughtException', (e) => console.error('uncaught:', e?.message || e));

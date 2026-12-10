// ============ MAIN (ESM, Baileys v7 - Multi-Instance Fast & Safe) ============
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
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers,
  makeCacheableSignalKeyStore
} from 'baileys';
import config from './config.js';
import {
  useMongoAuthState,
  markSessionLinked,
  loadSettings,
  saveSettings,
  getPassword,
  regenPassword
} from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const logger = pino({ level: 'silent' });
const sessionId = String(config.SESSION_ID || 'bot_default').trim();

const commands = new Map();
let settings = { ...config.DEFAULTS };
let webPassword = '';
let sock = null;
let authClearFn = null;
let saveCredsFn = null;

let sentConnectMsg = false;
let pairingRequested = false;
let activePairCode = null;
let connState = 'starting'; // starting | qr | pairing | connecting | connected
let qrDataUrl = null;
let restarting = false;
let openedAt = 0;
let failStreak = 0;
let cachedVersion = null;
const startedAt = Date.now();

// Preload logo buffer once at startup (no disk read on every connect)
function loadLogoBuffer() {
  const candidates = [
    path.join(__dirname, 'img.jpg'),
    path.join(__dirname, 'public', 'img.jpg'),
    path.join(__dirname, 'assets', 'img.jpg')
  ];
  const hit = candidates.find((p) => fs.existsSync(p));
  if (!hit) return null;
  try {
    return fs.readFileSync(hit);
  } catch {
    return null;
  }
}
const logoBuffer = loadLogoBuffer();

// ---------- load commands/ (fast & safe) ----------
async function loadCommands() {
  commands.clear();
  const dir = path.join(__dirname, 'commands');
  if (!fs.existsSync(dir)) return;

  const files = fs.readdirSync(dir).filter((x) => x.endsWith('.js'));
  for (const f of files) {
    try {
      const mod = await import(`${pathToFileURL(path.join(dir, f)).href}?v=${Date.now()}`);
      const c = mod?.default;
      if (!c?.name || typeof c.run !== 'function') {
        console.warn(`⚠️ [${sessionId}] Skipping invalid command: ${f}`);
        continue;
      }
      commands.set(String(c.name).toLowerCase(), c);
      (Array.isArray(c.alias) ? c.alias : []).forEach((al) => {
        if (al) commands.set(String(al).toLowerCase(), c);
      });
    } catch (e) {
      console.error(`❌ [${sessionId}] ${f}:`, e?.message || e);
    }
  }
  console.log(`✅ [${sessionId}] Commands loaded: ${new Set(commands.values()).size}`);
}

// ---------- fast text extractor ----------
const getText = (msg) =>
  msg?.conversation ||
  msg?.extendedTextMessage?.text ||
  msg?.imageMessage?.caption ||
  msg?.videoMessage?.caption ||
  '';

// ---------- fast message handler ----------
async function handle(m) {
  try {
    if (!m?.message || m.key?.remoteJid === 'status@broadcast') return;

    let msg = m.message;
    if (msg.ephemeralMessage) msg = msg.ephemeralMessage.message;
    if (msg.viewOnceMessageV2) msg = msg.viewOnceMessageV2.message;
    if (!msg) return;

    const text = getText(msg).trim();
    const prefix = settings.prefix || '.';
    if (!text.startsWith(prefix)) return;

    if (settings.autoRead && sock) {
      sock.readMessages([m.key]).catch(() => {});
    }

    const from = m.key.remoteJid;
    const ids = [
      m.key.participant,
      m.key.participantAlt,
      m.key.remoteJid,
      m.key.remoteJidAlt,
      m.key.fromMe && sock?.user?.id
    ]
      .filter(Boolean)
      .map((j) => String(j).split('@')[0].split(':')[0]);

    const sender = m.key.participant || from;
    const senderNum = ids[0] || '';
    const isOwner = Boolean(m.key.fromMe) || ids.some((n) => config.OWNER.includes(n));

    if (settings.mode === 'private' && !isOwner) return;

    const body = text.slice(prefix.length).trim();
    if (!body) return;

    const [cmdName, ...args] = body.split(/\s+/);
    const cmd = commands.get(String(cmdName || '').toLowerCase());
    if (!cmd) return;
    if (cmd.owner && !isOwner) return;

    const ctx = {
      from,
      sender,
      senderNum,
      isOwner,
      args,
      text: args.join(' '),
      prefix,
      sessionId,
      settings,
      commands,
      startedAt,
      reply: (t) => sock.sendMessage(from, { text: String(t) }, { quoted: m })
    };

    await cmd.run(sock, m, ctx);
  } catch (err) {
    console.error(`❌ [${sessionId}] Handle error:`, err?.message || err);
  }
}

// ---------- WhatsApp connection ----------
async function startBot(delayMs = 0) {
  if (restarting) return;
  restarting = true;

  if (delayMs > 0) {
    await new Promise((r) => setTimeout(r, delayMs));
  }

  try {
    if (sock?.ws) {
      try {
        sock.ev.removeAllListeners();
        sock.ws.close();
      } catch {}
    }

    const { state, saveCreds, clear } = await useMongoAuthState(sessionId);
    authClearFn = clear;
    saveCredsFn = saveCreds;

    if (!cachedVersion) {
      const latest = await fetchLatestBaileysVersion();
      cachedVersion = latest.version;
    }

    const nextSock = makeWASocket({
      version: cachedVersion,
      logger,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, logger)
      },
      browser: Browsers.macOS('Chrome'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      generateHighQualityLinkPreview: false
    });

    sock = nextSock;
    restarting = false;

    nextSock.ev.on('creds.update', async () => {
      await saveCreds().catch(() => {});
    });

    nextSock.ev.on('connection.update', async (update) => {
      if (sock !== nextSock) return;
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        if (!activePairCode) connState = 'qr';
        QRCode.toDataURL(qr, { margin: 1, width: 320 })
          .then((u) => {
            if (sock === nextSock) qrDataUrl = u;
          })
          .catch(() => {});

        if (config.PAIR_NUMBER && !pairingRequested) {
          requestPair(config.PAIR_NUMBER)
            .then((c) => console.log(`\n🔑 [${sessionId}] PAIRING CODE: ${c}\n`))
            .catch((e) => console.error(`[${sessionId}] Pairing error:`, e.message));
        } else if (!config.PAIR_NUMBER && !activePairCode) {
          console.log(`📱 [${sessionId}] QR scan කරන්න හෝ / page එක පාවිච්චි කරන්න:`);
          qrcode.generate(qr, { small: true });
        }
      }

      if (connection === 'open') {
        openedAt = Date.now();
        console.log(`✅ [${sessionId}] WhatsApp connected`);
        pairingRequested = false;
        activePairCode = null;
        qrDataUrl = null;
        connState = 'connected';

        webPassword = await getPassword(sessionId);
        const botNumber = nextSock.user?.id ? nextSock.user.id.split('@')[0].split(':')[0] : '';
        await Promise.all([
          saveCreds().catch(() => {}),
          markSessionLinked(sessionId, botNumber).catch(() => {})
        ]);

        if (!sentConnectMsg && botNumber) {
          sentConnectMsg = true;
          const baseUrl = (config.WEB_URL || `http://localhost:${config.PORT}`).replace(/\/+$/, '');
          const caption =
            `✅ *${settings.botName} Connected!*\n\n` +
            `🆔 Session    : ${sessionId}\n` +
            `🤖 Bot Number : ${botNumber}\n` +
            `🔣 Prefix     : ${settings.prefix}\n` +
            `⚙️ Mode       : ${settings.mode}\n\n` +
            `🌐 Home       : ${baseUrl}\n` +
            `⚙️ Settings   : ${baseUrl}/setting\n` +
            `🔐 Password   : ${webPassword}\n\n` +
            `Settings වෙනස් කරන්න ${baseUrl}/setting වෙත යන්න.\n` +
            `Commands බලන්න: ${settings.prefix}menu`;

          const jid = `${botNumber}@s.whatsapp.net`;
          if (logoBuffer) {
            nextSock
              .sendMessage(jid, { image: logoBuffer, caption })
              .catch(() => nextSock.sendMessage(jid, { text: caption }).catch(() => {}));
          } else {
            nextSock.sendMessage(jid, { text: caption }).catch(() => {});
          }
        }

        setTimeout(() => {
          if (sock === nextSock && connState === 'connected') {
            failStreak = 0;
          }
        }, 15000);
      }

      if (connection === 'close') {
        await saveCreds().catch(() => {});
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const isLoggedOut = statusCode === DisconnectReason.loggedOut;
        const isRestartRequired = statusCode === DisconnectReason.restartRequired;
        const livedMs = openedAt ? Date.now() - openedAt : 999999;

        qrDataUrl = null;
        pairingRequested = false;

        if (!isRestartRequired) {
          activePairCode = null;
        }

        if (isLoggedOut) {
          console.log(`❌ [${sessionId}] Logged out (401). Clearing session...`);
          failStreak = 0;
          connState = 'starting';
          sentConnectMsg = false;
          await clear().catch(() => {});
          startBot(1200);
          return;
        }

        if (livedMs < 12000 && !isRestartRequired) {
          failStreak++;
        }

        connState = activePairCode ? 'pairing' : 'connecting';
        const backoffMs = isRestartRequired
          ? 300
          : Math.min(25000, 1500 * Math.pow(2, Math.min(failStreak, 4)));

        console.log(`🔄 [${sessionId}] Reconnecting in ${backoffMs}ms (code: ${statusCode || 'unknown'})`);
        startBot(backoffMs);
      }
    });

    nextSock.ev.on('messages.upsert', ({ messages, type }) => {
      if (type !== 'notify' && type !== 'append') return;
      for (const m of messages) {
        if (!m?.message) continue;
        if (type === 'append') {
          const ts = Number(m.messageTimestamp || 0) * 1000;
          if (ts && Date.now() - ts > 15000) continue;
        }
        handle(m).catch((e) => console.error('cmd error:', e?.message || e));
      }
    });
  } catch (err) {
    restarting = false;
    connState = 'connecting';
    console.error(`[${sessionId}] startBot error:`, err?.message || err);
    startBot(2000);
  }
}

// ---------- Pair code ----------
async function requestPair(number) {
  if (!sock || connState === 'connected' || sock.authState?.creds?.registered) {
    throw new Error('Bot දැනටමත් connect වෙලා තියෙන්නේ');
  }
  if (connState === 'starting') {
    throw new Error('Bot socket එක ready වෙනවා... තත්පර 2-3කින් නැවත try කරන්න');
  }

  const n = String(number || '').replace(/\D/g, '');
  if (n.length < 9 || n.length > 15) {
    throw new Error('Number එක වැරදියි (country code එක්ක, උදා: 94771234567)');
  }

  pairingRequested = true;
  try {
    const rawCode = await sock.requestPairingCode(n);
    const formatted =
      String(rawCode || '')
        .replace(/[^a-zA-Z0-9]/g, '')
        .toUpperCase()
        .match(/.{1,4}/g)
        ?.join('-') || rawCode;

    activePairCode = formatted;
    connState = 'pairing';
    return formatted;
  } catch (e) {
    pairingRequested = false;
    activePairCode = null;
    throw new Error(e?.message || 'Pairing code ගන්න බැරි වුණා, නැවත try කරන්න');
  }
}

async function resetSessionForPair() {
  activePairCode = null;
  pairingRequested = false;
  qrDataUrl = null;
  sentConnectMsg = false;
  connState = 'starting';
  if (authClearFn) {
    await authClearFn().catch(() => {});
  }
  startBot(400);
}

// ---------- Web panel ----------
function startWeb() {
  const app = express();
  app.use(express.json({ limit: '16kb' }));
  app.use(express.static(path.join(__dirname, 'public')));

  const tokens = new Map();
  const tries = new Map();
  const pairTries = new Map();

  const same = (a, b) => {
    const x = Buffer.from(String(a));
    const y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  };

  const auth = (req, res, next) => {
    const t = req.headers['x-token'];
    const exp = tokens.get(t);
    if (!exp || exp < Date.now()) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    next();
  };

  app.get('/setting', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'setting.html'));
  });

  app.get('/pair', (req, res) => {
    res.redirect('/#pairSection');
  });

  app.get('/api/status', (req, res) => {
    const botNumber =
      connState === 'connected' && sock?.user
        ? sock.user.id.split('@')[0].split(':')[0]
        : null;
    res.json({
      state: connState,
      sessionId,
      botName: settings.botName,
      qr: connState === 'qr' ? qrDataUrl : null,
      pairCode: activePairCode,
      botNumber
    });
  });

  app.post('/api/pair', async (req, res) => {
    const ip = req.ip;
    const now = Date.now();
    const r = pairTries.get(ip) || { n: 0, reset: now + 600000 };
    if (now > r.reset) {
      r.n = 0;
      r.reset = now + 600000;
    }
    if (r.n >= 12) {
      return res.status(429).json({ error: 'Too many attempts. විනාඩි 10කින් try කරන්න.' });
    }
    r.n++;
    pairTries.set(ip, r);

    try {
      const code = await requestPair(req.body?.number);
      res.json({ code, state: connState });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  app.post('/api/reset-pair', async (req, res) => {
    try {
      await resetSessionForPair();
      res.json({ ok: true, message: 'Session reset කළා. අලුත් QR / Pair code ready වෙනවා...' });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post('/api/login', (req, res) => {
    const ip = req.ip;
    const now = Date.now();
    const r = tries.get(ip) || { n: 0, reset: now + 600000 };
    if (now > r.reset) {
      r.n = 0;
      r.reset = now + 600000;
    }
    if (r.n >= 10) {
      return res.status(429).json({ error: 'Too many attempts. පස්සේ try කරන්න.' });
    }
    r.n++;
    tries.set(ip, r);

    if (!same(req.body?.password || '', webPassword)) {
      return res.status(401).json({ error: 'Password වැරදියි' });
    }

    const token = crypto.randomBytes(24).toString('hex');
    tokens.set(token, now + 3600000);
    res.json({ token });
  });

  app.get('/api/settings', auth, (req, res) => {
    const botNumber = sock?.user ? sock.user.id.split('@')[0].split(':')[0] : null;
    res.json({
      sessionId,
      settings,
      botNumber,
      state: connState,
      uptime: Math.floor((Date.now() - startedAt) / 1000)
    });
  });

  app.post('/api/settings', auth, async (req, res) => {
    const b = req.body || {};
    const next = { ...settings };
    if (typeof b.botName === 'string' && b.botName.trim()) {
      next.botName = b.botName.trim().slice(0, 30);
    }
    if (typeof b.prefix === 'string' && b.prefix.trim()) {
      next.prefix = b.prefix.trim().slice(0, 3);
    }
    if (['public', 'private'].includes(b.mode)) {
      next.mode = b.mode;
    }
    if (typeof b.autoRead === 'boolean') {
      next.autoRead = b.autoRead;
    }
    settings = next;
    await saveSettings(settings, sessionId);
    res.json({ ok: true, settings });
  });

  app.post('/api/password', auth, async (req, res) => {
    webPassword = await regenPassword(sessionId);
    tokens.clear();
    if (sock?.user) {
      const n = sock.user.id.split('@')[0].split(':')[0];
      sock
        .sendMessage(`${n}@s.whatsapp.net`, {
          text: `🔐 New Web Password (${sessionId}): ${webPassword}`
        })
        .catch(() => {});
    }
    res.json({ ok: true, message: 'අලුත් password එක WhatsApp එකට යැව්වා' });
  });

  app.listen(config.PORT, () => {
    console.log(`🌐 [${sessionId}] Web panel: http://localhost:${config.PORT}`);
  });
}

// ---------- boot ----------
(async () => {
  await mongoose.connect(config.MONGODB_URI);
  console.log(`✅ [${sessionId}] MongoDB connected`);
  settings = await loadSettings(config.DEFAULTS, sessionId);
  webPassword = await getPassword(sessionId);
  await loadCommands();
  startWeb();
  await startBot();
})();

process.on('unhandledRejection', (e) => console.error('unhandled:', e?.message || e));
process.on('uncaughtException', (e) => console.error('uncaught:', e?.message || e));

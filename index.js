// ============ MAIN (ESM, Baileys v7 - Unlimited Multi-Bot Fast & Safe) ============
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
  regenPassword,
  listSessions,
  ensureSessionRecord
} from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const logger = pino({ level: 'silent' });
const defaultSessionId = String(config.SESSION_ID || 'heshan-ofc-main').trim();

const commands = new Map();
const instances = new Map(); // sessionId -> isolated bot instance
let cachedVersion = null;

// Preload logo buffer once at startup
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
        console.warn(`⚠️ Skipping invalid command: ${f}`);
        continue;
      }
      commands.set(String(c.name).toLowerCase(), c);
      (Array.isArray(c.alias) ? c.alias : []).forEach((al) => {
        if (al) commands.set(String(al).toLowerCase(), c);
      });
    } catch (e) {
      console.error(`❌ ${f}:`, e?.message || e);
    }
  }
  console.log(`✅ Commands loaded: ${new Set(commands.values()).size}`);
}

const getText = (msg) =>
  msg?.conversation ||
  msg?.extendedTextMessage?.text ||
  msg?.imageMessage?.caption ||
  msg?.videoMessage?.caption ||
  '';

// ---------- Multi-Instance Manager ----------
function createInstance(sid) {
  const cleanId = String(sid || '').trim();
  if (!cleanId) throw new Error('Invalid session ID');
  if (instances.has(cleanId)) return instances.get(cleanId);

  const inst = {
    sessionId: cleanId,
    settings: { ...config.DEFAULTS },
    webPassword: '',
    sock: null,
    authClearFn: null,
    saveCredsFn: null,
    sentConnectMsg: false,
    pairingRequested: false,
    activePairCode: null,
    connState: 'starting', // starting | qr | pairing | connecting | connected
    qrDataUrl: null,
    restarting: false,
    openedAt: 0,
    failStreak: 0,
    startedAt: Date.now()
  };

  instances.set(cleanId, inst);
  return inst;
}

async function initInstance(sid) {
  const cleanId = String(sid || '').trim();
  await ensureSessionRecord(cleanId, config.DEFAULTS);
  const inst = createInstance(cleanId);
  inst.settings = await loadSettings(config.DEFAULTS, cleanId);
  inst.webPassword = await getPassword(cleanId);
  if (!inst.sock && !inst.restarting) {
    await startBotFor(inst, 0);
  }
  return inst;
}

async function handleForInst(inst, m) {
  try {
    if (!m?.message || m.key?.remoteJid === 'status@broadcast') return;

    let msg = m.message;
    if (msg.ephemeralMessage) msg = msg.ephemeralMessage.message;
    if (msg.viewOnceMessageV2) msg = msg.viewOnceMessageV2.message;
    if (!msg) return;

    const text = getText(msg).trim();
    const prefix = inst.settings.prefix || '.';
    if (!text.startsWith(prefix)) return;

    if (inst.settings.autoRead && inst.sock) {
      inst.sock.readMessages([m.key]).catch(() => {});
    }

    const from = m.key.remoteJid;
    const ids = [
      m.key.participant,
      m.key.participantAlt,
      m.key.remoteJid,
      m.key.remoteJidAlt,
      m.key.fromMe && inst.sock?.user?.id
    ]
      .filter(Boolean)
      .map((j) => String(j).split('@')[0].split(':')[0]);

    const sender = m.key.participant || from;
    const senderNum = ids[0] || '';
    const isOwner = Boolean(m.key.fromMe) || ids.some((n) => config.OWNER.includes(n));

    if (inst.settings.mode === 'private' && !isOwner) return;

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
      sessionId: inst.sessionId,
      settings: inst.settings,
      commands,
      startedAt: inst.startedAt,
      reply: (t) => inst.sock.sendMessage(from, { text: String(t) }, { quoted: m })
    };

    await cmd.run(inst.sock, m, ctx);
  } catch (err) {
    console.error(`❌ [${inst.sessionId}] Handle error:`, err?.message || err);
  }
}

async function startBotFor(inst, delayMs = 0) {
  if (inst.restarting) return;
  inst.restarting = true;

  if (delayMs > 0) {
    await new Promise((r) => setTimeout(r, delayMs));
  }

  try {
    if (inst.sock?.ws) {
      try {
        inst.sock.ev.removeAllListeners();
        inst.sock.ws.close();
      } catch {}
    }

    const { state, saveCreds, clear } = await useMongoAuthState(inst.sessionId);
    inst.authClearFn = clear;
    inst.saveCredsFn = saveCreds;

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

    inst.sock = nextSock;
    inst.restarting = false;

    nextSock.ev.on('creds.update', async () => {
      await saveCreds().catch(() => {});
    });

    nextSock.ev.on('connection.update', async (update) => {
      if (inst.sock !== nextSock) return;
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        if (!inst.activePairCode) inst.connState = 'qr';
        QRCode.toDataURL(qr, { margin: 1, width: 320 })
          .then((u) => {
            if (inst.sock === nextSock) inst.qrDataUrl = u;
          })
          .catch(() => {});

        if (inst.sessionId === defaultSessionId && config.PAIR_NUMBER && !inst.pairingRequested) {
          requestPairFor(inst, config.PAIR_NUMBER)
            .then((c) => console.log(`\n🔑 [${inst.sessionId}] PAIRING CODE: ${c}\n`))
            .catch((e) => console.error(`[${inst.sessionId}] Pairing error:`, e?.message || e));
        } else if (!inst.activePairCode) {
          console.log(`📱 [${inst.sessionId}] QR ready on web panel`);
          qrcode.generate(qr, { small: true });
        }
      }

      if (connection === 'open') {
        inst.openedAt = Date.now();
        console.log(`✅ [${inst.sessionId}] WhatsApp connected`);
        inst.pairingRequested = false;
        inst.activePairCode = null;
        inst.qrDataUrl = null;
        inst.connState = 'connected';

        inst.webPassword = await getPassword(inst.sessionId);
        const botNumber = nextSock.user?.id ? nextSock.user.id.split('@')[0].split(':')[0] : '';
        await Promise.all([
          saveCreds().catch(() => {}),
          markSessionLinked(inst.sessionId, botNumber).catch(() => {})
        ]);

        if (!inst.sentConnectMsg && botNumber) {
          inst.sentConnectMsg = true;
          const baseUrl = (config.WEB_URL || `http://localhost:${config.PORT}`).replace(/\/+$/, '');
          const caption =
            `✅ *${inst.settings.botName} Connected!*\n\n` +
            `🆔 Session    : ${inst.sessionId}\n` +
            `🤖 Bot Number : ${botNumber}\n` +
            `🔣 Prefix     : ${inst.settings.prefix}\n` +
            `⚙️ Mode       : ${inst.settings.mode}\n\n` +
            `🌐 Home       : ${baseUrl}\n` +
            `⚙️ Settings   : ${baseUrl}/setting?session=${encodeURIComponent(inst.sessionId)}\n` +
            `🔐 Password   : ${inst.webPassword}\n\n` +
            `Settings වෙනස් කරන්න web panel එකට login වෙන්න.\n` +
            `Commands බලන්න: ${inst.settings.prefix}menu`;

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
          if (inst.sock === nextSock && inst.connState === 'connected') {
            inst.failStreak = 0;
          }
        }, 15000);
      }

      if (connection === 'close') {
        await saveCreds().catch(() => {});
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const isLoggedOut = statusCode === DisconnectReason.loggedOut;
        const isRestartRequired = statusCode === DisconnectReason.restartRequired;
        const livedMs = inst.openedAt ? Date.now() - inst.openedAt : 999999;

        inst.qrDataUrl = null;
        inst.pairingRequested = false;

        if (!isRestartRequired) {
          inst.activePairCode = null;
        }

        if (isLoggedOut) {
          console.log(`❌ [${inst.sessionId}] Logged out (401). Clearing session...`);
          inst.failStreak = 0;
          inst.connState = 'starting';
          inst.sentConnectMsg = false;
          await clear().catch(() => {});
          startBotFor(inst, 1200);
          return;
        }

        if (livedMs < 12000 && !isRestartRequired) {
          inst.failStreak++;
        }

        inst.connState = inst.activePairCode ? 'pairing' : 'connecting';
        const backoffMs = isRestartRequired
          ? 300
          : Math.min(25000, 1500 * Math.pow(2, Math.min(inst.failStreak, 4)));

        console.log(`🔄 [${inst.sessionId}] Reconnecting in ${backoffMs}ms (code: ${statusCode || 'unknown'})`);
        startBotFor(inst, backoffMs);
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
        handleForInst(inst, m).catch((e) => console.error('cmd error:', e?.message || e));
      }
    });
  } catch (err) {
    inst.restarting = false;
    inst.connState = 'connecting';
    console.error(`[${inst.sessionId}] startBot error:`, err?.message || err);
    startBotFor(inst, 2000);
  }
}

async function requestPairFor(inst, number) {
  if (!inst?.sock || inst.connState === 'connected' || inst.sock.authState?.creds?.registered) {
    throw new Error('මේ Session එක දැනටමත් connect වෙලා තියෙන්නේ. අලුත් Session ID එකක් සාදා link කරන්න.');
  }
  if (inst.connState === 'starting') {
    throw new Error('Bot socket එක ready වෙනවා... තත්පර 2-3කින් නැවත try කරන්න');
  }

  const n = String(number || '').replace(/\D/g, '');
  if (n.length < 9 || n.length > 15) {
    throw new Error('Number එක වැරදියි (country code එක්ක, උදා: 94771234567)');
  }

  inst.pairingRequested = true;
  try {
    const rawCode = await inst.sock.requestPairingCode(n);
    const formatted =
      String(rawCode || '')
        .replace(/[^a-zA-Z0-9]/g, '')
        .toUpperCase()
        .match(/.{1,4}/g)
        ?.join('-') || rawCode;

    inst.activePairCode = formatted;
    inst.connState = 'pairing';
    return formatted;
  } catch (e) {
    inst.pairingRequested = false;
    inst.activePairCode = null;
    throw new Error(e?.message || 'Pairing code ගන්න බැරි වුණා, නැවත try කරන්න');
  }
}

async function resetSessionForInst(inst) {
  inst.activePairCode = null;
  inst.pairingRequested = false;
  inst.qrDataUrl = null;
  inst.sentConnectMsg = false;
  inst.connState = 'starting';
  if (inst.authClearFn) {
    await inst.authClearFn().catch(() => {});
  }
  startBotFor(inst, 400);
}

// ---------- Web panel ----------
function startWeb() {
  const app = express();
  app.use(express.json({ limit: '16kb' }));
  app.use(express.static(path.join(__dirname, 'public')));

  const tokens = new Map(); // token -> { sessionId, exp }
  const tries = new Map();
  const pairTries = new Map();

  const same = (a, b) => {
    const x = Buffer.from(String(a));
    const y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  };

  const auth = (req, res, next) => {
    const t = req.headers['x-token'];
    const rec = tokens.get(t);
    if (!rec || rec.exp < Date.now()) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    req.authSessionId = rec.sessionId;
    next();
  };

  app.get('/setting', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'setting.html'));
  });

  app.get('/pair', (req, res) => {
    res.redirect('/#pairSection');
  });

  app.get('/api/status', async (req, res) => {
    const targetSid = String(req.query.session || defaultSessionId).trim();
    const inst = instances.get(targetSid) || (await initInstance(targetSid));

    const botNumber =
      inst.connState === 'connected' && inst.sock?.user
        ? inst.sock.user.id.split('@')[0].split(':')[0]
        : null;

    const allSessions = await listSessions(defaultSessionId).catch(() => []);
    const mergedSessions = allSessions.map((s) => {
      const live = instances.get(s.sessionId);
      return {
        ...s,
        state: live?.connState || (s.linkedNumber ? 'saved' : 'ready'),
        liveNumber: live?.sock?.user?.id
          ? live.sock.user.id.split('@')[0].split(':')[0]
          : s.linkedNumber || ''
      };
    });

    res.json({
      state: inst.connState,
      sessionId: inst.sessionId,
      botName: inst.settings.botName,
      qr: inst.connState === 'qr' ? inst.qrDataUrl : null,
      pairCode: inst.activePairCode,
      botNumber,
      sessions: mergedSessions
    });
  });

  app.post('/api/create-session', async (req, res) => {
    try {
      const rawName = String(req.body?.sessionId || '')
        .trim()
        .replace(/[^a-zA-Z0-9_-]/g, '-');
      const newSid = rawName || `bot-${Date.now().toString(36)}`;
      if (instances.has(newSid) && instances.get(newSid).connState === 'connected') {
        return res.status(400).json({ error: 'මේ Session ID එක දැනටමත් connected! වෙන නමක් දෙන්න.' });
      }
      await initInstance(newSid);
      res.json({ ok: true, sessionId: newSid });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  app.post('/api/pair', async (req, res) => {
    const ip = req.ip;
    const now = Date.now();
    const r = pairTries.get(ip) || { n: 0, reset: now + 600000 };
    if (now > r.reset) {
      r.n = 0;
      r.reset = now + 600000;
    }
    if (r.n >= 20) {
      return res.status(429).json({ error: 'Too many attempts. ටික වෙලාවකින් try කරන්න.' });
    }
    r.n++;
    pairTries.set(ip, r);

    try {
      const targetSid = String(req.body?.sessionId || defaultSessionId).trim();
      const inst = instances.get(targetSid) || (await initInstance(targetSid));
      const code = await requestPairFor(inst, req.body?.number);
      res.json({ code, state: inst.connState, sessionId: inst.sessionId });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  app.post('/api/reset-pair', async (req, res) => {
    try {
      const targetSid = String(req.body?.sessionId || defaultSessionId).trim();
      const inst = instances.get(targetSid) || (await initInstance(targetSid));
      await resetSessionForInst(inst);
      res.json({
        ok: true,
        sessionId: inst.sessionId,
        message: 'Session reset කළා. අලුත් QR / Pair code ready වෙනවා...'
      });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post('/api/login', async (req, res) => {
    const ip = req.ip;
    const now = Date.now();
    const r = tries.get(ip) || { n: 0, reset: now + 600000 };
    if (now > r.reset) {
      r.n = 0;
      r.reset = now + 600000;
    }
    if (r.n >= 12) {
      return res.status(429).json({ error: 'Too many attempts. පස්සේ try කරන්න.' });
    }
    r.n++;
    tries.set(ip, r);

    const targetSid = String(req.body?.sessionId || defaultSessionId).trim();
    const inst = instances.get(targetSid) || (await initInstance(targetSid));
    const currentPass = await getPassword(targetSid);
    inst.webPassword = currentPass;

    if (!same(req.body?.password || '', currentPass)) {
      return res.status(401).json({ error: 'Password වැරදියි' });
    }

    const token = crypto.randomBytes(24).toString('hex');
    tokens.set(token, { sessionId: targetSid, exp: now + 3600000 });
    res.json({ token, sessionId: targetSid });
  });

  app.get('/api/settings', auth, async (req, res) => {
    const targetSid = req.authSessionId || defaultSessionId;
    const inst = instances.get(targetSid) || (await initInstance(targetSid));
    const botNumber = inst.sock?.user ? inst.sock.user.id.split('@')[0].split(':')[0] : null;
    res.json({
      sessionId: inst.sessionId,
      settings: inst.settings,
      botNumber,
      state: inst.connState,
      uptime: Math.floor((Date.now() - inst.startedAt) / 1000)
    });
  });

  app.post('/api/settings', auth, async (req, res) => {
    const targetSid = req.authSessionId || defaultSessionId;
    const inst = instances.get(targetSid) || (await initInstance(targetSid));
    const b = req.body || {};
    const next = { ...inst.settings };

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

    inst.settings = next;
    await saveSettings(inst.settings, inst.sessionId);
    res.json({ ok: true, settings: inst.settings });
  });

  app.post('/api/password', auth, async (req, res) => {
    const targetSid = req.authSessionId || defaultSessionId;
    const inst = instances.get(targetSid) || (await initInstance(targetSid));
    inst.webPassword = await regenPassword(inst.sessionId);

    for (const [tk, rec] of tokens.entries()) {
      if (rec.sessionId === inst.sessionId) tokens.delete(tk);
    }

    if (inst.sock?.user) {
      const n = inst.sock.user.id.split('@')[0].split(':')[0];
      inst.sock
        .sendMessage(`${n}@s.whatsapp.net`, {
          text: `🔐 New Web Password (${inst.sessionId}): ${inst.webPassword}`
        })
        .catch(() => {});
    }
    res.json({ ok: true, message: 'අලුත් password එක WhatsApp එකට යැව්වා' });
  });

  app.listen(config.PORT, () => {
    console.log(`🌐 Web panel: http://localhost:${config.PORT}`);
  });
}

// ---------- boot ----------
(async () => {
  await mongoose.connect(config.MONGODB_URI);
  console.log(`✅ MongoDB connected`);
  await loadCommands();
  startWeb();

  // Start main bot + auto-restore all previously linked bots from DB
  await initInstance(defaultSessionId);
  const saved = await listSessions(defaultSessionId);
  for (const s of saved) {
    if (s.sessionId !== defaultSessionId && s.linkedNumber) {
      initInstance(s.sessionId).catch((e) =>
        console.error(`[${s.sessionId}] restore error:`, e?.message || e)
      );
    }
  }
})();

process.on('unhandledRejection', (e) => console.error('unhandled:', e?.message || e));
process.on('uncaughtException', (e) => console.error('uncaught:', e?.message || e));

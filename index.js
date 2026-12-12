// ============ MAIN (ESM, Baileys v7 - Auto-Plugin Multi-Bot) ============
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
  findSessionByNumber,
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
const instances = new Map();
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

// ---------- load commands/ & plugin schemas ----------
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

function getPluginSchemas() {
  const schemas = [];
  for (const cmd of new Set(commands.values())) {
    if (cmd?.settingsSchema?.section && Array.isArray(cmd.settingsSchema.fields)) {
      schemas.push(cmd.settingsSchema);
    }
  }
  return schemas;
}

function getPluginDefaults() {
  const defs = {};
  for (const s of getPluginSchemas()) {
    for (const f of s.fields) {
      if (f?.key) defs[f.key] = f.default;
    }
  }
  return defs;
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
    settings: { ...config.DEFAULTS, ...getPluginDefaults() },
    webPassword: '',
    sock: null,
    authClearFn: null,
    saveCredsFn: null,
    sentConnectMsg: false,
    pairingRequested: false,
    activePairCode: null,
    connState: 'starting',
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
  inst.settings = await loadSettings(config.DEFAULTS, cleanId, getPluginDefaults());
  inst.webPassword = await getPassword(cleanId);
  if (!inst.sock && !inst.restarting) {
    await startBotFor(inst, 0);
  }
  for (const cmd of new Set(commands.values())) {
    if (typeof cmd.onBoot === 'function') {
      cmd.onBoot(inst.sock, inst).catch(() => {});
    }
  }
  return inst;
}

async function handleForInst(inst, m) {
  try {
    if (!m?.message) return;

    // 1) Status Broadcast Hook (Auto Status Seen / React)
    if (m.key?.remoteJid === 'status@broadcast') {
      for (const cmd of new Set(commands.values())) {
        if (typeof cmd.onStatus === 'function') {
          cmd.onStatus(inst.sock, m, inst).catch(() => {});
        }
      }
      return;
    }

    // 2) Raw Message Hook (Anti-Delete, Anti-View-Once, etc.)
    for (const cmd of new Set(commands.values())) {
      if (typeof cmd.onRawMessage === 'function') {
        cmd.onRawMessage(inst.sock, m, inst).catch(() => {});
      }
    }

    let msg = m.message;
    if (msg.ephemeralMessage) msg = msg.ephemeralMessage.message;
    if (msg.viewOnceMessageV2) msg = msg.viewOnceMessageV2.message;
    if (!msg) return;

    const text = getText(msg).trim();

    // 3) Non-prefix Message Hook (Status Save keywords, etc.)
    if (text) {
      for (const cmd of new Set(commands.values())) {
        if (typeof cmd.onMessage === 'function') {
          cmd.onMessage(inst.sock, m, inst, text).catch(() => {});
        }
      }
    }

    const prefix = inst.settings.prefix || '.';
    if (!text.startsWith(prefix)) return;

    if (inst.settings.autoRead && inst.sock) {
      inst.sock.readMessages([m.key]).catch(() => {});
    }

    const from = m.key.remoteJid;
    const isGroup = from.endsWith('@g.us');

    // Only check the actual sender (participant in groups, remoteJid in DM)
    const rawSenders = isGroup
      ? [m.key.participant, m.key.participantAlt]
      : [m.key.remoteJid, m.key.remoteJidAlt];

    const senderNums = rawSenders
      .filter(Boolean)
      .map((j) => String(j).split('@')[0].split(':')[0].replace(/\D/g, ''))
      .filter(Boolean);

    const sender = m.key.participant || from;
    const senderNum = senderNums[0] || '';

    const botNum = inst.sock?.user?.id
      ? String(inst.sock.user.id).split('@')[0].split(':')[0].replace(/\D/g, '')
      : '';
    const botLid = inst.sock?.user?.lid
      ? String(inst.sock.user.lid).split('@')[0].split(':')[0].replace(/\D/g, '')
      : '';

    const allowedOwners = new Set(
      [...(Array.isArray(config.OWNER) ? config.OWNER : []), botNum, botLid]
        .map((x) => String(x || '').replace(/\D/g, ''))
        .filter(Boolean)
    );

    const isOwner =
      Boolean(m.key.fromMe) ||
      senderNums.some((n) => allowedOwners.has(n));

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
      inst,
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
            `Use your Phone Number & Password above to manage this bot.\n` +
            `Type ${inst.settings.prefix}menu to view commands.`;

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

    nextSock.ev.on('call', (calls) => {
      const ac = commands.get('anticall');
      if (typeof ac?.onCall === 'function') {
        ac.onCall(nextSock, calls, inst).catch(() => {});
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
    throw new Error('This session is already connected.');
  }
  if (inst.connState === 'starting') {
    throw new Error('Socket is initializing... Please try again in 2-3 seconds.');
  }

  const n = String(number || '').replace(/\D/g, '');
  if (n.length < 9 || n.length > 15) {
    throw new Error('Invalid phone number (include country code, e.g. 94771234567).');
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
    throw new Error(e?.message || 'Unable to generate pairing code. Please try again.');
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

// ---------- Web panel (Privacy-Hardened + Dynamic Plugin Settings) ----------
function startWeb() {
  const app = express();
  app.use(express.json({ limit: '64kb' }));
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

  app.get('/api/public-stats', async (req, res) => {
    let activeBots = 0;
    for (const inst of instances.values()) {
      if (inst.connState === 'connected') activeBots++;
    }
    const all = await listSessions(defaultSessionId).catch(() => []);
    const linkedCount = all.filter((s) => s.linkedNumber).length;
    res.json({
      activeBots: Math.max(activeBots, linkedCount),
      status: 'operational',
      uptime: Math.floor(process.uptime())
    });
  });

  app.get('/api/status', async (req, res) => {
    const targetSid = String(req.query.session || '').trim();
    if (!targetSid || !instances.has(targetSid)) {
      return res.json({ state: 'idle' });
    }
    const inst = instances.get(targetSid);
    res.json({
      state: inst.connState,
      qr: inst.connState === 'qr' ? inst.qrDataUrl : null,
      pairCode: inst.connState === 'connected' ? null : inst.activePairCode
    });
  });

  app.post('/api/create-session', async (req, res) => {
    try {
      const newSid = `bot-${crypto.randomBytes(4).toString('hex')}`;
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
      return res.status(429).json({ error: 'Too many attempts. Please try again later.' });
    }
    r.n++;
    pairTries.set(ip, r);

    try {
      const targetSid = String(req.body?.sessionId || '').trim();
      if (!targetSid || !instances.has(targetSid)) {
        return res.status(400).json({ error: 'Invalid pairing session. Please click Pair Device again.' });
      }
      const inst = instances.get(targetSid);
      const code = await requestPairFor(inst, req.body?.number);
      res.json({ code, state: inst.connState });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  app.post('/api/reset-pair', async (req, res) => {
    try {
      const targetSid = String(req.body?.sessionId || '').trim();
      const inst = instances.get(targetSid);
      if (!inst) return res.status(400).json({ error: 'Session not found.' });
      if (inst.connState === 'connected') {
        return res.status(403).json({ error: 'Cannot reset an active connected bot.' });
      }
      await resetSessionForInst(inst);
      res.json({ ok: true, message: 'Session refreshed. Generating new QR / Pair Code...' });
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
      return res.status(429).json({ error: 'Too many attempts. Please wait.' });
    }
    r.n++;
    tries.set(ip, r);

    const rawPhone = String(req.body?.phoneNumber || '').replace(/\D/g, '');
    let targetSid = String(req.body?.sessionId || '').trim();

    if (rawPhone) {
      const rec = await findSessionByNumber(rawPhone);
      if (!rec) {
        return res.status(401).json({ error: 'No linked bot found for this phone number.' });
      }
      targetSid = rec.sessionId;
    }

    if (!targetSid) {
      return res.status(400).json({ error: 'Phone number is required.' });
    }

    const currentPass = await getPassword(targetSid);
    if (!same(req.body?.password || '', currentPass)) {
      return res.status(401).json({ error: 'Invalid Phone Number or Password.' });
    }

    const inst = instances.get(targetSid) || (await initInstance(targetSid));
    inst.webPassword = currentPass;

    const token = crypto.randomBytes(24).toString('hex');
    tokens.set(token, { sessionId: targetSid, exp: now + 3600000 });
    res.json({ token, sessionId: targetSid });
  });

  app.get('/api/settings', auth, async (req, res) => {
    const targetSid = req.authSessionId;
    const inst = instances.get(targetSid) || (await initInstance(targetSid));
    const botNumber = inst.sock?.user ? inst.sock.user.id.split('@')[0].split(':')[0] : null;
    res.json({
      sessionId: inst.sessionId,
      settings: inst.settings,
      schemas: getPluginSchemas(),
      botNumber,
      state: inst.connState,
      uptime: Math.floor((Date.now() - inst.startedAt) / 1000)
    });
  });

  app.post('/api/settings', auth, async (req, res) => {
    const targetSid = req.authSessionId;
    const inst = instances.get(targetSid) || (await initInstance(targetSid));
    const b = req.body || {};
    const next = { ...inst.settings };

    if (typeof b.botName === 'string' && b.botName.trim()) next.botName = b.botName.trim().slice(0, 30);
    if (typeof b.prefix === 'string' && b.prefix.trim()) next.prefix = b.prefix.trim().slice(0, 3);
    if (['public', 'private'].includes(b.mode)) next.mode = b.mode;
    if (typeof b.autoRead === 'boolean') next.autoRead = b.autoRead;
    if (typeof b.antiCall === 'boolean') next.antiCall = b.antiCall;
    if (typeof b.timeMsgEnabled === 'boolean') next.timeMsgEnabled = b.timeMsgEnabled;

    if (Array.isArray(b.timeMessages)) {
      next.timeMessages = b.timeMessages
        .slice(0, 50)
        .map((item) => ({
          id: String(item?.id || `tm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`),
          number: String(item?.number || '').replace(/\D/g, '').slice(0, 15),
          time: String(item?.time || '').trim().slice(0, 5),
          message: String(item?.message || '').trim().slice(0, 1000),
          enabled: item?.enabled !== false
        }))
        .filter((x) => x.number && /^\d{2}:\d{2}$/.test(x.time) && x.message);
    }

    for (const s of getPluginSchemas()) {
      for (const f of s.fields) {
        if (!(f.key in b)) continue;
        const val = b[f.key];
        if (f.type === 'toggle' && typeof val === 'boolean') next[f.key] = val;
        if (f.type === 'text' && typeof val === 'string') next[f.key] = val.trim().slice(0, f.max || 80);
        if (f.type === 'select' && Array.isArray(f.options)) {
          if (f.options.some((o) => o.value === val)) next[f.key] = val;
        }
      }
    }

    inst.settings = next;
    await saveSettings(inst.settings, inst.sessionId);

    const tmCmd = commands.get('timemsg');
    if (typeof tmCmd?.onBoot === 'function') {
      tmCmd.onBoot(inst.sock, inst).catch(() => {});
    }

    res.json({ ok: true, settings: inst.settings });
  });

  app.post('/api/test-timemsg', auth, async (req, res) => {
    try {
      const targetSid = req.authSessionId;
      const inst = instances.get(targetSid) || (await initInstance(targetSid));
      const tmCmd = commands.get('timemsg');
      if (!tmCmd || typeof tmCmd.sendNow !== 'function') {
        return res.status(500).json({ error: 'timemsg plugin not loaded on server' });
      }
      await tmCmd.sendNow(inst, {
        number: req.body?.number,
        message: req.body?.message
      });
      res.json({ ok: true });
    } catch (e) {
      res.status(400).json({ error: e?.message || 'Failed to send test message' });
    }
  });

  app.post('/api/password', auth, async (req, res) => {
    const targetSid = req.authSessionId;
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
    res.json({ ok: true, message: 'New password sent to your WhatsApp.' });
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

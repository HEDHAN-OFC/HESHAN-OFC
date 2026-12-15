// ============ MAIN (ESM, Baileys v7 - Auto-Plugin Multi-Bot) ============
import express from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import pino from 'pino';
import mongoose from 'mongoose';
import QRCode from 'qrcode';
import qrcode from 'qrcode-terminal';
import { fileURLToPath } from 'url';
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
  ensureSessionRecord,
  deleteSession
} from './auth.js';
import NodeCache from 'node-cache';
import { createRegistry } from './lib/registry.js';
import { getText, unwrapMessage, jidNum } from './lib/utils.js';

// Optional gzip (graceful if the package is not installed yet)
let compression = null;
try {
  compression = (await import('compression')).default;
} catch {
  console.warn('ℹ️ "compression" not installed — run npm install for gzip responses.');
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const logger = pino({ level: 'silent' });
const defaultSessionId = String(config.SESSION_ID || 'heshan-ofc-main').trim();

const registry = createRegistry(path.join(__dirname, 'commands'));
const commands = registry.commands;
const instances = new Map();
let cachedVersion = null;
const seen = new NodeCache({ stdTTL: 120, checkperiod: 60, useClones: false }); // duplicate-message guard

// Preload logo buffer once at startup
function loadLogoBuffer() {
  const candidates = [
    path.join(__dirname, 'public', 'assets', 'img', 'logo.jpg'),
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

// ---------- commands / plugin schemas (see lib/registry.js) ----------
async function loadCommands() {
  const r = await registry.load();
  console.log(`✅ Commands loaded: ${r.commands} (files: ${r.files}${r.errors ? `, errors: ${r.errors}` : ''})`);
  return r;
}
const getPluginSchemas = () => registry.schemas();
const getPluginDefaults = () => registry.defaults();

const fire = (fn) => {
  try {
    Promise.resolve(fn()).catch(() => {});
  } catch {}
};

function getStats() {
  let connected = 0;
  for (const i of instances.values()) if (i.connState === 'connected') connected++;
  return {
    sessions: instances.size,
    connected,
    commands: registry.unique.length,
    db: mongoose.connection.readyState === 1 ? 'connected ✅' : 'disconnected ❌'
  };
}

// ---------- Multi-Instance Manager ----------
function createInstance(sid, opts = {}) {
  const cleanId = String(sid || '').trim();
  if (!cleanId) throw new Error('Invalid session ID');
  if (instances.has(cleanId)) return instances.get(cleanId);

  const inst = {
    sessionId: cleanId,
    settings: { cttChannels: [], ...config.DEFAULTS, ...getPluginDefaults() },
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
    startedAt: Date.now(),
    lastActive: Date.now(),
    everConnected: false,
    keep: Boolean(opts.keep),
    destroyed: false,
    cooldowns: new Map(),
    groupCache: new NodeCache({ stdTTL: 300, checkperiod: 120, useClones: false }),
    retryCache: new NodeCache({ stdTTL: 600, checkperiod: 300, useClones: false }),
    flushCreds: null,
    save: () => saveSettings(inst.settings, cleanId)
  };

  instances.set(cleanId, inst);
  return inst;
}

async function initInstance(sid, opts = {}) {
  const cleanId = String(sid || '').trim();
  await ensureSessionRecord(cleanId, { cttChannels: [], ...config.DEFAULTS });
  const inst = createInstance(cleanId, opts);
  inst.settings = await loadSettings({ cttChannels: [], ...config.DEFAULTS }, cleanId, getPluginDefaults());
  if (!Array.isArray(inst.settings.cttChannels)) inst.settings.cttChannels = [];
  inst.webPassword = await getPassword(cleanId);
  if (!inst.sock && !inst.restarting) {
    await startBotFor(inst, 0);
  }
  for (const cmd of registry.hooks.onBoot) fire(() => cmd.onBoot(inst.sock, inst));
  return inst;
}

async function handleForInst(inst, m) {
  try {
    if (!m?.message || inst.destroyed) return;

    // Drop duplicates (WhatsApp can redeliver the same message)
    const mid = m.key?.id;
    if (mid) {
      const dk = `${inst.sessionId}:${mid}`;
      if (seen.has(dk)) return;
      seen.set(dk, 1);
    }
    inst.lastActive = Date.now();
    const { hooks } = registry; // pre-indexed hook lists: no per-message scanning

    // 1) Status Broadcast Hook (Auto Status Seen / React)
    if (m.key?.remoteJid === 'status@broadcast') {
      for (const cmd of hooks.onStatus) fire(() => cmd.onStatus(inst.sock, m, inst));
      return;
    }

    // 2) Raw Message Hook (Anti-Delete, Anti-View-Once, Reply Selectors, etc.)
    for (const cmd of hooks.onRawMessage) fire(() => cmd.onRawMessage(inst.sock, m, inst));

    const msg = unwrapMessage(m.message);
    if (!msg) return;
    const text = getText(msg).trim();
    if (!text) return;

    // 3) Non-prefix Message Hook (Status Save keywords, Anti-Link, etc.)
    for (const cmd of hooks.onMessage) fire(() => cmd.onMessage(inst.sock, m, inst, text));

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
    const senderNums = rawSenders.map(jidNum).filter(Boolean);

    const sender = m.key.participant || from;
    const senderNum = senderNums[0] || '';

    const allowedOwners = new Set([
      ...config.OWNER,
      jidNum(inst.sock?.user?.id),
      jidNum(inst.sock?.user?.lid)
    ].filter(Boolean));

    const isOwner = Boolean(m.key.fromMe) || senderNums.some((n) => allowedOwners.has(n));
    if (inst.settings.mode === 'private' && !isOwner) return;

    const body = text.slice(prefix.length).trim();
    if (!body) return;

    const [cmdName, ...args] = body.split(/\s+/);
    const cmd = commands.get(String(cmdName || '').toLowerCase());
    if (!cmd) return;
    if (cmd.owner && !isOwner) return;

    // Per-user cooldown (owner exempt) — protects the bot from spam floods
    if (!isOwner && config.COOLDOWN_MS > 0) {
      const key = senderNum || sender;
      const now = Date.now();
      if (now - (inst.cooldowns.get(key) || 0) < config.COOLDOWN_MS) return;
      inst.cooldowns.set(key, now);
    }

    const ctx = {
      from,
      sender,
      senderNum,
      senderNums,
      isGroup,
      isOwner,
      cmd: String(cmdName).toLowerCase(),
      args,
      text: args.join(' '),
      prefix,
      sessionId: inst.sessionId,
      settings: inst.settings,
      commands,
      inst,
      startedAt: inst.startedAt,
      save: inst.save,
      reload: loadCommands,
      stats: getStats,
      reply: (t) => inst.sock.sendMessage(from, { text: String(t) }, { quoted: m })
    };

    try {
      await cmd.run(inst.sock, m, ctx);
    } catch (err) {
      console.error(`❌ [${inst.sessionId}] .${cmd.name} failed:`, err?.stack || err?.message || err);
      const why = isOwner ? `\n_${String(err?.message || err).slice(0, 160)}_` : '';
      inst.sock?.sendMessage(from, { text: `⚠️ *${prefix}${cmd.name}* failed. Please try again.${why}` }, { quoted: m }).catch(() => {});
    }
  } catch (err) {
    console.error(`❌ [${inst.sessionId}] Handle error:`, err?.message || err);
  }
}

async function startBotFor(inst, delayMs = 0) {
  if (inst.restarting || inst.destroyed) return;
  inst.restarting = true;

  if (delayMs > 0) {
    await new Promise((r) => setTimeout(r, delayMs));
  }
  if (inst.destroyed) {
    inst.restarting = false;
    return;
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

    const getGroupMeta = async (jid) => {
      const hit = inst.groupCache.get(jid);
      if (hit) return hit;
      try {
        const meta = await nextSock.groupMetadata(jid);
        inst.groupCache.set(jid, meta);
        return meta;
      } catch {
        return undefined; // Baileys falls back to its own fetch
      }
    };

    // creds.update fires in bursts: write once per second instead of every time
    let credsTimer = null;
    const saveCredsSoon = () => {
      clearTimeout(credsTimer);
      credsTimer = setTimeout(() => saveCreds().catch(() => {}), 1000);
    };
    inst.flushCreds = () => {
      clearTimeout(credsTimer);
      return saveCreds().catch(() => {});
    };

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
      generateHighQualityLinkPreview: false,
      // ---- speed / stability ----
      msgRetryCounterCache: inst.retryCache,
      cachedGroupMetadata: getGroupMeta, // group sends skip a metadata round-trip
      keepAliveIntervalMs: 25000,
      connectTimeoutMs: 60000,
      defaultQueryTimeoutMs: 60000,
      retryRequestDelayMs: 250
    });

    inst.sock = nextSock;
    inst.restarting = false;

    nextSock.ev.on('creds.update', saveCredsSoon);
    nextSock.ev.on('groups.update', (u) => {
      for (const g of u || []) if (g?.id) inst.groupCache.del(g.id);
    });
    nextSock.ev.on('group-participants.update', (u) => {
      if (u?.id) inst.groupCache.del(u.id);
    });

    nextSock.ev.on('connection.update', async (update) => {
      if (inst.sock !== nextSock || inst.destroyed) return;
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
        inst.everConnected = true;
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
        await inst.flushCreds();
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
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  if (compression) app.use(compression());
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
    });
    next();
  });
  app.use(express.json({ limit: '64kb' }));
  app.use(
    express.static(path.join(__dirname, 'public'), {
      extensions: ['html'],
      setHeaders: (res, file) => {
        res.setHeader('Cache-Control', file.endsWith('.html') ? 'no-cache' : 'public, max-age=3600');
      }
    })
  );

  const tokens = new Map();
  const tries = new Map();
  const pairTries = new Map();
  const createTries = new Map();

  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of tokens) if (v.exp < now) tokens.delete(k);
    for (const map of [tries, pairTries, createTries]) {
      for (const [k, v] of map) if (v.reset < now) map.delete(k);
    }
  }, 5 * 60_000).unref();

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

  app.get(['/pair', '/pair.html'], (req, res) => {
    res.redirect('/#pairSection');
  });

  app.get('/healthz', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ ok: true, uptime: Math.floor(process.uptime()), ...getStats() });
  });

  // Public, owner-only commands hidden — feeds /commands page
  app.get('/api/commands', (req, res) => {
    res.set('Cache-Control', 'public, max-age=60');
    res.json({
      prefix: config.DEFAULTS.prefix,
      botName: config.DEFAULTS.botName,
      commands: registry.unique
        .filter((c) => !c.owner)
        .map((c) => ({
          name: c.name,
          alias: c.alias || [],
          desc: c.desc || '',
          category: c.category || 'Other'
        }))
    });
  });

  let statsCache = { at: 0, linked: 0 };
  app.get('/api/public-stats', async (req, res) => {
    let activeBots = 0;
    for (const inst of instances.values()) {
      if (inst.connState === 'connected') activeBots++;
    }
    if (Date.now() - statsCache.at > 10_000) {
      const all = await listSessions(defaultSessionId).catch(() => []);
      statsCache = { at: Date.now(), linked: all.filter((s) => s.linkedNumber).length };
    }
    res.set('Cache-Control', 'no-store');
    res.json({
      activeBots: Math.max(activeBots, statsCache.linked),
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
    const now = Date.now();
    const r = createTries.get(req.ip) || { n: 0, reset: now + 600000 };
    if (now > r.reset) {
      r.n = 0;
      r.reset = now + 600000;
    }
    if (r.n >= 6) return res.status(429).json({ error: 'Too many pairing sessions. Please wait a few minutes.' });
    if (instances.size >= config.MAX_SESSIONS) {
      return res.status(503).json({ error: 'Server is at capacity right now. Please try again shortly.' });
    }
    r.n++;
    createTries.set(req.ip, r);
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

    const inst = instances.get(targetSid) || (await initInstance(targetSid, { keep: true }));
    inst.webPassword = currentPass;

    const token = crypto.randomBytes(24).toString('hex');
    tokens.set(token, { sessionId: targetSid, exp: now + 3600000 });
    res.json({ token, sessionId: targetSid });
  });

  app.get('/api/settings', auth, async (req, res) => {
    const targetSid = req.authSessionId;
    const inst = instances.get(targetSid) || (await initInstance(targetSid, { keep: true }));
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

  app.get('/api/channels', auth, async (req, res) => {
    try {
      const targetSid = req.authSessionId;
      const inst = instances.get(targetSid) || (await initInstance(targetSid, { keep: true }));
      const sock = inst.sock;
      if (!sock || inst.connState !== 'connected') {
        return res.status(400).json({ error: 'Bot is not connected right now.' });
      }

      const found = new Map();

      // 1) Fetch subscribed / owned newsletters if supported by Baileys build
      if (typeof sock.newsletterFetchAllParticipating === 'function') {
        try {
          const list = await sock.newsletterFetchAllParticipating();
          const items = Array.isArray(list) ? list : Object.values(list || {});
          for (const ch of items) {
            const jid = ch?.id || ch?.jid;
            if (jid && String(jid).endsWith('@newsletter')) {
              found.set(jid, {
                jid,
                name: ch?.name || ch?.thread_metadata?.name?.text || jid.split('@')[0]
              });
            }
          }
        } catch {}
      }

      // 2) Also check sock.store / chats cache for any @newsletter JIDs
      const chats = sock.store?.chats?.all ? sock.store.chats.all() : Object.values(sock.store?.chats || {});
      for (const c of chats || []) {
        const jid = c?.id;
        if (jid && String(jid).endsWith('@newsletter') && !found.has(jid)) {
          found.set(jid, { jid, name: c?.name || c?.subject || jid.split('@')[0] });
        }
      }

      // 3) Include already saved channels
      for (const s of inst.settings.cttChannels || []) {
        if (s?.jid && !found.has(s.jid)) {
          found.set(s.jid, { jid: s.jid, name: s.name || s.jid.split('@')[0] });
        }
      }

      res.json({ channels: [...found.values()] });
    } catch (e) {
      res.status(500).json({ error: e?.message || 'Failed to load channels' });
    }
  });

  app.post('/api/settings', auth, async (req, res) => {
    const targetSid = req.authSessionId;
    const inst = instances.get(targetSid) || (await initInstance(targetSid, { keep: true }));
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

    // Channel TikTok Forwarder (.ctt) channels
    if (Array.isArray(b.cttChannels)) {
      next.cttChannels = b.cttChannels
        .slice(0, 30)
        .map((ch, idx) => {
          const rawJid = String(ch?.jid || '').trim();
          const digits = rawJid.replace(/\D/g, '');
          const jid = rawJid.endsWith('@newsletter')
            ? rawJid
            : digits
              ? `${digits}@newsletter`
              : '';
          return {
            id: String(ch?.id || `ch_${Date.now()}_${idx}`),
            name: String(ch?.name || `Channel ${idx + 1}`).trim().slice(0, 50),
            jid
          };
        })
        .filter((x) => x.jid.endsWith('@newsletter'));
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
      const inst = instances.get(targetSid) || (await initInstance(targetSid, { keep: true }));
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
    const inst = instances.get(targetSid) || (await initInstance(targetSid, { keep: true }));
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

  // 404 (pages get the styled page, API gets JSON)
  app.use((req, res) => {
    if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Not found' });
    res.status(404).sendFile(path.join(__dirname, 'public', '404.html'));
  });
  app.use((err, req, res, next) => {
    console.error('web error:', err?.message || err);
    res.status(err?.status || 500).json({ error: 'Server error' });
  });

  return app.listen(config.PORT, () => {
    console.log(`🌐 Web panel: http://localhost:${config.PORT}`);
  });
}

// ---------- housekeeping ----------
async function destroyInstance(inst, { wipe = false } = {}) {
  inst.destroyed = true;
  try {
    inst.sock?.ev.removeAllListeners();
    inst.sock?.ws?.close();
  } catch {}
  inst.groupCache?.close();
  inst.retryCache?.close();
  instances.delete(inst.sessionId);
  if (wipe) await deleteSession(inst.sessionId).catch(() => {});
  console.log(`🧹 Released idle pairing session ${inst.sessionId}`);
}

function startSweeper() {
  setInterval(() => {
    const now = Date.now();
    for (const inst of [...instances.values()]) {
      if (
        !inst.keep &&
        !inst.everConnected &&
        inst.sessionId !== defaultSessionId &&
        now - inst.startedAt > config.UNLINKED_TTL_MS
      ) {
        destroyInstance(inst, { wipe: true });
        continue;
      }
      for (const [k, t] of inst.cooldowns) if (now - t > 60_000) inst.cooldowns.delete(k);
    }
  }, 2 * 60_000).unref();
}

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`🛑 ${signal} — saving sessions before exit...`);
  setTimeout(() => process.exit(0), 8000).unref();
  await Promise.allSettled([...instances.values()].map((i) => i.flushCreds?.()));
  await mongoose.disconnect().catch(() => {});
  process.exit(0);
}
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => shutdown(sig));

// ---------- boot ----------
(async () => {
  if (!config.MONGODB_URI) {
    console.error('❌ MONGODB_URI is not set. Add it to your environment (see .env.example).');
    process.exit(1);
  }
  await mongoose.connect(config.MONGODB_URI, { maxPoolSize: 20, serverSelectionTimeoutMS: 15000 });
  console.log(`✅ MongoDB connected`);
  await loadCommands();
  startWeb();
  startSweeper();

  await initInstance(defaultSessionId, { keep: true });
  const saved = await listSessions(defaultSessionId);
  for (const s of saved) {
    if (s.sessionId !== defaultSessionId && s.linkedNumber) {
      initInstance(s.sessionId, { keep: true }).catch((e) =>
        console.error(`[${s.sessionId}] restore error:`, e?.message || e)
      );
    }
  }
})();

process.on('unhandledRejection', (e) => console.error('unhandled:', e?.message || e));
process.on('uncaughtException', (e) => console.error('uncaught:', e?.message || e));

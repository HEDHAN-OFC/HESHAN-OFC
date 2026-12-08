const pino = require('pino');
const {
  default: makeWASocket, DisconnectReason, fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore, Browsers, jidNormalizedUser
} = require('@whiskeysockets/baileys');
const config = require('../config');
const { Bot } = require('./db');
const useMongoAuthState = require('./mongoAuth');
const AD = require('./antidelete');
const handle = require('./handler');
const { hashPw, sleep } = require('./utils');
const crypto = require('crypto');

const logger = pino({ level: 'silent' });
const bots = new Map(); // number -> entry

const get = (n) => bots.get(n);
const all = () => [...bots.values()];
const count = () => bots.size;

async function startBot(number, opts = {}) {
  const doc = await Bot.findOne({ number });
  if (!doc) return null;
  const entry = bots.get(number) || { number };
  bots.set(number, entry);
  entry.settings = { ...config.DEFAULT_SETTINGS, ...(doc.settings || {}) };
  entry.store = entry.store || new AD.Store();
  entry.removed = false;
  if (entry.sock) { try { entry.sock.ev.removeAllListeners(); entry.sock.end(undefined); } catch {} }

  const auth = await useMongoAuthState(number);
  entry.auth = auth;
  const { version } = await fetchLatestBaileysVersion().catch(() => ({}));
  const sock = makeWASocket({
    version, logger,
    auth: { creds: auth.state.creds, keys: makeCacheableSignalKeyStore(auth.state.keys, logger) },
    browser: Browsers.ubuntu('Chrome'),
    printQRInTerminal: false,
    markOnlineOnConnect: !!entry.settings.alwaysOnline,
    syncFullHistory: false,
    getMessage: async () => undefined
  });
  entry.sock = sock;
  entry.connected = false;
  if (opts.firstPassword) entry.firstPassword = opts.firstPassword;
  if (opts.wantCode) entry.deadline = Date.now() + 3 * 60 * 1000;

  sock.ev.on('creds.update', auth.saveCreds);
  sock.ev.on('connection.update', (u) => onConn(entry, u).catch((e) => console.log('conn err', e.message)));
  sock.ev.on('messages.upsert', ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const m of messages) handle(entry, m).catch((e) => console.log('handler err', e.message));
  });

  if (opts.wantCode && !auth.state.creds.registered) {
    await sleep(2500);
    const raw = await sock.requestPairingCode(number);
    return raw.match(/.{1,4}/g).join('-');
  }
  return null;
}


// Connect වුණාම number + password WhatsApp එකට යවනවා (fail වුණොත් නැවත නැවත try කරනවා)
async function sendWelcome(entry) {
  const n = entry.number;
  await sleep(5000);
  for (let i = 1; i <= 8 && entry.firstPassword && !entry.removed; i++) {
    const text = `✅ *${entry.settings.botName} Connected!*\n\n📱 Number: +${n}\n🔑 Password: ${entry.firstPassword}\n` +
      `${config.PUBLIC_URL ? '🌐 Dashboard: ' + config.PUBLIC_URL + '\n' : ''}` +
      `\nWeb dashboard එකට login වෙන්න මේ number එකයි password එකයි පාවිච්චි කරන්න.\n.menu | .setting\n\n(Password අමතක වුණොත් .resetpw)`;
    try {
      await entry.sock.sendMessage(entry.jid, { text });
      entry.firstPassword = null;
      console.log(`📨 welcome message sent to +${n}`);
      return;
    } catch (e) {
      console.log(`welcome try ${i} failed (+${n}):`, e.message);
      await sleep(4000);
    }
  }
}

async function setPassword(number, password) {
  const salt = crypto.randomBytes(8).toString('hex');
  await Bot.updateOne({ number }, { $set: { salt, hash: hashPw(password, salt) } });
}

async function onConn(entry, { connection, lastDisconnect }) {
  const n = entry.number;
  if (connection === 'open') {
    entry.connected = true;
    entry.jid = jidNormalizedUser(entry.sock.user.id);
    await Bot.updateOne({ number: n }, { paired: true });
    console.log(`🟢 +${n} connected`);
    if (entry.firstPassword && !entry.welcoming) {
      entry.welcoming = true;
      sendWelcome(entry).finally(() => { entry.welcoming = false; });
    }
    if (entry.settings.alwaysOnline) entry.sock.sendPresenceUpdate('available').catch(() => {});
  }
  if (connection === 'close') {
    entry.connected = false;
    if (entry.removed) return;
    const code = lastDisconnect?.error?.output?.statusCode;
    if (code === DisconnectReason.loggedOut) { console.log(`🔴 +${n} logged out`); return removeBot(n); }
    if (!entry.auth.state.creds.registered && Date.now() > (entry.deadline || 0)) return removeBot(n);
    const wait = code === DisconnectReason.restartRequired ? 1500 : 4000;
    setTimeout(() => startBot(n).catch((e) => console.log('restart err', e.message)), wait);
  }
}

async function pair(number, password) {
  const old = bots.get(number);
  if (old) { old.removed = true; try { old.sock.ev.removeAllListeners(); old.sock.end(undefined); } catch {} await old.auth?.clear(); }
  else { (await useMongoAuthState(number)).clear(); }
  const salt = crypto.randomBytes(8).toString('hex');
  const existing = await Bot.findOne({ number });
  await Bot.updateOne({ number }, {
    $set: { salt, hash: hashPw(password, salt), paired: false, settings: existing?.settings || {} },
    $setOnInsert: { createdAt: new Date() }
  }, { upsert: true });
  return startBot(number, { wantCode: true, firstPassword: password });
}

async function removeBot(number) {
  const e = bots.get(number);
  if (e) { e.removed = true; try { e.sock.ev.removeAllListeners(); e.sock.end(undefined); } catch {} await e.auth?.clear(); }
  else { (await useMongoAuthState(number)).clear(); }
  await Bot.deleteOne({ number });
  bots.delete(number);
}

async function updateSettings(number, patch) {
  const def = config.DEFAULT_SETTINGS, out = {};
  for (const k in patch) {
    if (!(k in def)) continue;
    const d = def[k], v = patch[k];
    if (typeof d === 'boolean') out[k] = v === true || v === 'true';
    else if (Array.isArray(d)) out[k] = (Array.isArray(v) ? v : String(v).split(',')).map((x) => String(x).trim()).filter(Boolean).slice(0, 60);
    else out[k] = String(v).trim().slice(0, 40);
  }
  if (out.mode && !['public', 'private'].includes(out.mode)) delete out.mode;
  if (out.antideleteMode && !['inbox', 'chat'].includes(out.antideleteMode)) delete out.antideleteMode;
  if ('prefix' in out && !out.prefix) delete out.prefix;
  if ('botName' in out && !out.botName) delete out.botName;
  const e = bots.get(number);
  const doc = await Bot.findOne({ number });
  if (!doc) throw new Error('Bot not found');
  const merged = { ...config.DEFAULT_SETTINGS, ...(doc.settings || {}), ...out };
  await Bot.updateOne({ number }, { $set: { settings: merged } });
  if (e) {
    e.settings = merged;
    if ('alwaysOnline' in out && e.connected) e.sock.sendPresenceUpdate(out.alwaysOnline ? 'available' : 'unavailable').catch(() => {});
  }
  return merged;
}

async function restoreAll() {
  const docs = await Bot.find({ paired: true });
  console.log(`♻️ Restoring ${docs.length} bots...`);
  for (const d of docs) {
    startBot(d.number).catch((e) => console.log('restore err', d.number, e.message));
    await sleep(1500);
  }
}

module.exports = { get, all, count, pair, setPassword, removeBot, updateSettings, restoreAll, startBot };

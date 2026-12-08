const pino = require('pino');
const {
  default: makeWASocket,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  Browsers,
  jidNormalizedUser,
} = require('@whiskeysockets/baileys');
const config = require('../config');
const { Bot } = require('./db');
const useMongoAuthState = require('./mongoAuth');
const AD = require('./antidelete');
const handle = require('./handler');
const { hashPw, sleep } = require('./utils');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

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

  if (entry.sock) {
    try {
      entry.sock.ev.removeAllListeners();
      entry.sock.end(undefined);
    } catch {}
  }

  const auth = await useMongoAuthState(number);
  entry.auth = auth;
  const { version } = await fetchLatestBaileysVersion().catch(() => ({}));

  const sock = makeWASocket({
    version,
    logger,
    auth: {
      creds: auth.state.creds,
      keys: makeCacheableSignalKeyStore(auth.state.keys, logger),
    },
    browser: Browsers.ubuntu('Chrome'),
    printQRInTerminal: false,
    markOnlineOnConnect: !!entry.settings.alwaysOnline,
    syncFullHistory: false,
    getMessage: async () => undefined,
  });

  entry.sock = sock;
  entry.connected = false;
  if (opts.firstPassword) entry.firstPassword = opts.firstPassword;
  if (opts.wantCode) entry.deadline = Date.now() + 3 * 60 * 1000;

  sock.ev.on('creds.update', auth.saveCreds);
  sock.ev.on('connection.update', (u) =>
    onConn(entry, u).catch((e) => console.log('conn err', e.message))
  );
  sock.ev.on('messages.upsert', ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const m of messages) {
      handle(entry, m).catch((e) => console.log('handler err', e.message));
    }
  });

  if (opts.wantCode && !auth.state.creds.registered) {
    await sleep(2500);
    const raw = await sock.requestPairingCode(number);
    return raw.match(/.{1,4}/g).join('-');
  }
  return null;
}

// ---- Connect message (number + password) ----
const LOGO = ['img.jpg', 'public/img.jpg', 'img.png']
  .map((f) => path.join(__dirname, '..', f))
  .find((f) => fs.existsSync(f));

function welcomeText(entry, pw) {
  const url = config.PUBLIC_URL;
  return `╭━━━━━━━━━━━━━━━━━━╮
  🤖 *${entry.settings.botName.toUpperCase()}*
  ✅ *CONNECTED SUCCESSFULLY*
╰━━━━━━━━━━━━━━━━━━╯

┏━━━「 🔐 *LOGIN DETAILS* 」━━━
┃ 📱 *Number*   : +${entry.number}
┃ 🔑 *Password* : ${pw}
┗━━━━━━━━━━━━━━━━━━

${url ? '🌐 *Dashboard* : ' + url + '\n' : ''}⚙️ Web එකෙන් bot settings වෙනස් කරන්න
ඉහත number එකයි password එකයි දාලා login වෙන්න.

⚠️ _Password එක කාටවත් දෙන්න එපා!_

📜 *.menu*  ⚙️ *.setting*  🔁 *.resetpw*

> ✨ _Powered by ${entry.settings.botName}_`;
}

function maybeWelcome(entry) {
  if (entry.welcoming || entry.removed) return;
  entry.welcoming = true;
  sendWelcome(entry)
    .catch((e) => console.log('welcome err', e.message))
    .finally(() => {
      entry.welcoming = false;
    });
}

async function sendWelcome(entry) {
  const n = entry.number;
  await sleep(4000);
  for (let i = 1; i <= 10 && !entry.removed; i++) {
    const doc = await Bot.findOne({ number: n }).lean();
    const pw = doc?.pendingPw || entry.firstPassword;
    if (!pw) return; // කලින්ම යවලා ඉවරයි
    const text = welcomeText(entry, pw);
    const targets = [entry.jid].filter(Boolean);
    if (entry.sock.user?.lid) targets.push(jidNormalizedUser(entry.sock.user.lid));
    for (const to of targets) {
      try {
        if (LOGO) {
          await entry.sock
            .sendMessage(to, { image: fs.readFileSync(LOGO), caption: text })
            .catch(() => entry.sock.sendMessage(to, { text }));
        } else {
          await entry.sock.sendMessage(to, { text });
        }
        await Bot.updateOne({ number: n }, { $unset: { pendingPw: 1 } });
        entry.firstPassword = null;
        console.log(`📨 connect message sent to +${n}`);
        return;
      } catch (e) {
        console.log(`connect msg try ${i} failed (+${n}, ${to}):`, e.message);
      }
    }
    await sleep(4000);
  }
  console.log(`❌ +${n} connect message යවන්න බැරි වුණා. .resetpw පාවිච්චි කරන්න`);
}

async function setPassword(number, password) {
  const salt = crypto.randomBytes(8).toString('hex');
  await Bot.updateOne({ number }, { $set: { salt, hash: hashPw(password, salt) } });
}

async function onConn(entry, { connection, lastDisconnect, receivedPendingNotifications }) {
  const n = entry.number;
  if (receivedPendingNotifications && entry.connected) maybeWelcome(entry);
  if (connection === 'open') {
    entry.connected = true;
    if (entry.sock.user?.id) entry.jid = jidNormalizedUser(entry.sock.user.id);
    await Bot.updateOne({ number: n }, { paired: true });
    console.log(`🟢 +${n} connected`);
    maybeWelcome(entry);
    if (entry.settings.alwaysOnline) {
      entry.sock.sendPresenceUpdate('available').catch(() => {});
    }
  }
  if (connection === 'close') {
    entry.connected = false;
    if (entry.removed) return;
    const code = lastDisconnect?.error?.output?.statusCode;
    if (code === DisconnectReason.loggedOut) {
      console.log(`🔴 +${n} logged out`);
      return removeBot(n);
    }
    if (!entry.auth.state.creds.registered && Date.now() > (entry.deadline || 0)) {
      return removeBot(n);
    }
    const wait = code === DisconnectReason.restartRequired ? 1500 : 4000;
    setTimeout(
      () => startBot(n).catch((e) => console.log('restart err', e.message)),
      wait
    );
  }
}

async function pair(number, password) {
  const old = bots.get(number);
  if (old) {
    old.removed = true;
    try {
      old.sock.ev.removeAllListeners();
      old.sock.end(undefined);
    } catch {}
    await old.auth?.clear();
  } else {
    const auth = await useMongoAuthState(number);
    await auth.clear();
  }
  const salt = crypto.randomBytes(8).toString('hex');
  const existing = await Bot.findOne({ number });
  await Bot.updateOne(
    { number },
    {
      $set: {
        salt,
        hash: hashPw(password, salt),
        paired: false,
        pendingPw: password,
        settings: existing?.settings || {},
      },
      $setOnInsert: { createdAt: new Date() },
    },
    { upsert: true }
  );
  return startBot(number, { wantCode: true, firstPassword: password });
}

async function removeBot(number) {
  const e = bots.get(number);
  if (e) {
    e.removed = true;
    try {
      e.sock.ev.removeAllListeners();
      e.sock.end(undefined);
    } catch {}
    await e.auth?.clear();
  } else {
    const auth = await useMongoAuthState(number);
    await auth.clear();
  }
  await Bot.deleteOne({ number });
  bots.delete(number);
}

async function updateSettings(number, patch) {
  const def = config.DEFAULT_SETTINGS;
  const out = {};
  for (const k in patch) {
    if (!(k in def)) continue;
    const d = def[k];
    const v = patch[k];
    if (typeof d === 'boolean') out[k] = v === true || v === 'true';
    else if (Array.isArray(d)) {
      out[k] = (Array.isArray(v) ? v : String(v).split(','))
        .map((x) => String(x).trim())
        .filter(Boolean)
        .slice(0, 60);
    } else out[k] = String(v).trim().slice(0, 40);
  }
  if (out.mode && !['public', 'private'].includes(out.mode)) delete out.mode;
  if (out.antideleteMode && !['inbox', 'chat'].includes(out.antideleteMode)) {
    delete out.antideleteMode;
  }
  if ('prefix' in out && !out.prefix) delete out.prefix;
  if ('botName' in out && !out.botName) delete out.botName;

  const e = bots.get(number);
  const doc = await Bot.findOne({ number });
  if (!doc) throw new Error('Bot not found');
  const merged = { ...config.DEFAULT_SETTINGS, ...(doc.settings || {}), ...out };
  await Bot.updateOne({ number }, { $set: { settings: merged } });
  if (e) {
    e.settings = merged;
    if ('alwaysOnline' in out && e.connected) {
      e.sock.sendPresenceUpdate(out.alwaysOnline ? 'available' : 'unavailable').catch(() => {});
    }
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

module.exports = {
  get,
  all,
  count,
  pair,
  setPassword,
  removeBot,
  updateSettings,
  restoreAll,
  startBot,
};

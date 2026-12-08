module.exports = {
  // MongoDB Atlas Connection URL (Render/Heroku Env එකේ MONGODB_URL තිබුණොත් ඒක ගනී)
  MONGODB_URL:
    process.env.MONGODB_URL ||
    'mongodb+srv://liyanagekumudu456_db_user:rWVkL37RymhluUJp@cluster0.4umy1ld.mongodb.net/heshan-ofc-bot?retryWrites=true&w=majority',

  PORT: process.env.PORT || 3000,
  MAX_BOTS: 1000,
  BOT_NAME: 'HESHAN OFC',

  // Developer Access (+ නැතුව අංකය)
  DEVELOPERS: ['94719845166'],
  ADMIN_KEY: process.env.ADMIN_KEY || 'HeshanOfcDev@2026',

  // Base Folder Logo Path
  LOGO_PATH: './img.jpg',

  // Web Site URL
  PUBLIC_URL:
    process.env.PUBLIC_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    (process.env.HEROKU_APP_NAME
      ? `https://${process.env.HEROKU_APP_NAME}.herokuapp.com`
      : 'http://localhost:3000'),

  // API Links ({q} තැනට query එක වැටේ)
  APIS: {
    AI: '',
    WEATHER: '',
    NEWS: ''
  },

  // Status Save Keywords (Sinhala + Singlish)
  STATUS_SAVE_KEYWORDS: [
    'oni', 'ona', 'onii', 'one', 'onida', 'ඕනි', 'ඕනේ', 'ඕන', 'ඕනිද',
    'ewanna', 'evanna', 'ewana', 'evana', 'ewannako', 'එවන්න', 'එව', 'එවපන්', 'එවන්නකෝ',
    'denna', 'dnna', 'dennako', 'දෙන්න', 'දෙන්', 'දීපන්', 'දෙන්නකෝ',
    'danna', 'dannako', 'දාන්න', 'දාපන්', 'දාන්නකෝ',
    'send', 'snd', 'save', 'sv', 'share', 'pls send',
    'ek denna', 'eka denna', 'eke denna', 'එක දෙන්න', 'mekath', 'මේකත්', 'meka', 'මේක'
  ],

  // Default Bot Settings
  DEFAULT_SETTINGS: {
    botName: 'HESHAN OFC',
    prefix: '.',
    mode: 'private',
    antidelete: true,
    antideleteMode: 'inbox',
    antiviewonce: true,
    statusSeen: true,
    statusReact: true,
    statusEmojis: ['❤️', '🔥', '😍', '👏', '💯', '😎'],
    statusSave: false,
    statusSaveKeywords: [],
    alwaysOnline: false,
    autoRead: false,
    autoTyping: false
  }
};
```[span_2](start_span)[span_2](end_span)[span_3](start_span)[span_3](end_span)

---

### 2. `lib/botManager.js` (Fast Pairing + `img.jpg` on Connect + Instant Cache)

```javascript
const fs = require('fs');
const path = require('path');
const {
  default: makeWASocket,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const NodeCache = require('node-cache');
const config = require('../config');
const { Bot, hashPassword, generatePassword } = require('./db');
const { useMongoAuthState } = require('./mongoAuth');
const { handleMessage, handleMessageRevoke, settingsCache } = require('./messageHandler');

const activeBots = new Map();
const msgStore = new NodeCache({ stdTTL: 1800, checkperiod: 300 }); // මිනිත්තු 30 cache (වේගවත් & RAM friendly)

// Baileys version එක එක් වරක් cache කරගන්නවා (සෑම bot කෙනෙකුටම fetch වීම නවත්වා speed වැඩි කරයි)
let cachedVersion = null;
async function getFastVersion() {
  if (cachedVersion) return cachedVersion;
  const { version } = await fetchLatestBaileysVersion();
  cachedVersion = version;
  setTimeout(() => { cachedVersion = null; }, 3600000);
  return version;
}

// Logo buffer එක cache කරගන්නවා
let cachedLogo = null;
function getLogoBuffer() {
  if (cachedLogo) return cachedLogo;
  const fullPath = path.resolve(process.cwd(), config.LOGO_PATH || './img.jpg');
  if (fs.existsSync(fullPath)) {
    cachedLogo = fs.readFileSync(fullPath);
  }
  return cachedLogo;
}

function cleanNumber(num) {
  return String(num || '').replace(/[^0-9]/g, '');
}

async function startBot(rawNumber, isPairing = false) {
  const number = cleanNumber(rawNumber);
  if (!number) throw new Error('වලංගු දුරකථන අංකයක් ඇතුළත් කරන්න.');

  if (activeBots.has(number)) {
    const existing = activeBots.get(number);
    if (existing.sock && existing.status === 'connected') {
      return { status: 'already_connected', number };
    }
    try { existing.sock?.end(); } catch {}
    activeBots.delete(number);
  }

  let botDoc = await Bot.findOne({ number }).lean();
  let plainPw = null;

  if (!botDoc) {
    plainPw = generatePassword();
    const { salt, hash } = hashPassword(plainPw);
    const created = await Bot.create({
      number,
      salt,
      hash,
      paired: false,
      pendingPw: plainPw,
      settings: { ...config.DEFAULT_SETTINGS }
    });
    botDoc = created.toObject();
  } else if (isPairing && !botDoc.paired) {
    plainPw = generatePassword();
    const { salt, hash } = hashPassword(plainPw);
    await Bot.updateOne({ number }, { $set: { salt, hash, pendingPw: plainPw } });
    botDoc.pendingPw = plainPw;
  }

  settingsCache.set(`settings:${number}`, { ...config.DEFAULT_SETTINGS, ...(botDoc.settings || {}) });

  const { state, saveCreds, clearSession } = await useMongoAuthState(number);
  const version = await getFastVersion();
  const logger = pino({ level: 'silent' });

  const sock = makeWASocket({
    version,
    logger,
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, logger)
    },
    browser: ['Ubuntu', 'Chrome', '22.04.4'],
    printQRInTerminal: false,
    markOnlineOnConnect: botDoc.settings?.alwaysOnline || false,
    syncFullHistory: false,
    defaultQueryTimeoutMs: 60000,
    getMessage: async (key) => {
      const cached = msgStore.get(`${number}:${key.id}`);
      return cached ? cached.message : undefined;
    }
  });

  activeBots.set(number, {
    sock,
    number,
    status: 'connecting',
    connectedAt: null
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect } = update;

    if (connection === 'open') {
      console.log(`⚡ [${config.BOT_NAME}] Connected: ${number}`);
      const current = activeBots.get(number);
      if (current) {
        current.status = 'connected';
        current.connectedAt = new Date();
      }

      const freshDoc = await Bot.findOne({ number }).lean();
      const activeSettings = { ...config.DEFAULT_SETTINGS, ...(freshDoc?.settings || {}) };
      settingsCache.set(`settings:${number}`, activeSettings);

      await Bot.updateOne({ number }, { $set: { paired: true, pendingPw: null } });

      // පළමු වරට pair වී connect වූ විට img.jpg logo එක සමඟ Welcome Message එක යැවීම
      if (freshDoc?.pendingPw) {
        const passwordToSend = freshDoc.pendingPw;
        const ownerJid = `${number}@s.whatsapp.net`;
        const logoBuf = getLogoBuffer();

        const captionText =
          `╭━━━〔 *${activeSettings.botName || config.BOT_NAME}* 〕━━━╮\n` +
          `┃ ⚡ *${config.BOT_NAME} සාර්ථකව සම්බන්ධ විය!*\n` +
          `┃\n` +
          `┃ 📱 *Number:* +${number}\n` +
          `┃ 🔑 *Web Password:* \`${passwordToSend}\`\n` +
          `┃ 🌐 *Dashboard:* ${config.PUBLIC_URL}\n` +
          `┃\n` +
          `┃ 💡 Web Dashboard එකෙන් හෝ\n` +
          `┃ *${activeSettings.prefix || '.'}setting* command එකෙන්\n` +
          `┃ Settings වෙනස් කරන්න.\n` +
          `╰━━━━━━━━━━━━━━━━━━━━━━╯`;

        setTimeout(async () => {
          try {
            if (logoBuf) {
              await sock.sendMessage(ownerJid, {
                image: logoBuf,
                caption: captionText
              });
            } else {
              await sock.sendMessage(ownerJid, { text: captionText });
            }
          } catch (e) {
            console.error(`Connect msg error (${number}):`, e.message);
          }
        }, 1200);
      }
    }

    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = statusCode === DisconnectReason.loggedOut;

      activeBots.delete(number);

      if (loggedOut) {
        settingsCache.del(`settings:${number}`);
        await clearSession();
        await Bot.deleteOne({ number });
      } else {
        setTimeout(() => {
          startBot(number, false).catch(() => {});
        }, 2000);
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const m of messages) {
      if (!m.message) continue;
      if (m.key?.id) {
        msgStore.set(`${number}:${m.key.id}`, m);
      }
      handleMessage(sock, number, m, msgStore).catch((err) => {
        console.error(`Msg error (${number}):`, err.message);
      });
    }
  });

  sock.ev.on('messages.update', async (updates) => {
    for (const u of updates) {
      if (u.update?.messageStubType === 1 || u.update?.message === null) {
        handleMessageRevoke(sock, number, u.key, msgStore).catch(() => {});
      }
    }
  });

  // එකපාරින් Fast Pairing Code Request
  if (isPairing && !sock.authState.creds.registered) {
    for (let attempt = 0; attempt < 15; attempt++) {
      if (sock.ws?.readyState === 1) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    const rawCode = await sock.requestPairingCode(number);
    const formattedCode = rawCode.match(/.{1,4}/g)?.join('-') || rawCode;
    return { status: 'pairing_code', code: formattedCode, number };
  }

  return { status: 'starting', number };
}

async function stopAndDeleteBot(rawNumber) {
  const number = cleanNumber(rawNumber);
  const active = activeBots.get(number);
  if (active?.sock) {
    try { await active.sock.logout(); } catch {}
    try { active.sock.end(); } catch {}
    activeBots.delete(number);
  }
  settingsCache.del(`settings:${number}`);
  const { clearSession } = await useMongoAuthState(number);
  await clearSession();
  await Bot.deleteOne({ number });
}

async function restoreAllBots() {
  const pairedBots = await Bot.find({ paired: true }, { number: 1 }).lean();
  console.log(`⚡ Restoring ${pairedBots.length} ${config.BOT_NAME} bots...`);
  await Promise.allSettled(
    pairedBots.map((b, idx) =>
      new Promise((r) => setTimeout(r, idx * 350)).then(() => startBot(b.number, false))
    )
  );
}

module.exports = {
  activeBots,
  startBot,
  stopAndDeleteBot,
  restoreAllBots,
  cleanNumber,
  getLogoBuffer
};

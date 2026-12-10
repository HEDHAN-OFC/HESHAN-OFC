// ============ AUTH & SESSION (ESM, MongoDB Multi-Instance) ============
import mongoose from 'mongoose';
import crypto from 'crypto';
import { initAuthCreds, BufferJSON, proto } from 'baileys';

const authSchema = new mongoose.Schema(
  {
    sessionId: { type: String, required: true, index: true },
    key: { type: String, required: true },
    data: { type: String, required: true }
  },
  { timestamps: true }
);
authSchema.index({ sessionId: 1, key: 1 }, { unique: true });

const settingSchema = new mongoose.Schema(
  {
    sessionId: { type: String, required: true, unique: true, index: true },
    botName: { type: String, default: 'HESHAN OFC' },
    prefix: { type: String, default: '.' },
    mode: { type: String, default: 'public' },
    autoRead: { type: Boolean, default: false },
    statusSeen: { type: Boolean, default: true },
    statusReact: { type: Boolean, default: true },
    statusReactEmoji: { type: String, default: '❄️,❤️,🔥,😍,✨' },
    statusSave: { type: Boolean, default: true },
    webPassword: { type: String, default: '' },
    linkedNumber: { type: String, default: '', index: true },
    linkedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

const AuthModel = mongoose.models.WaAuth || mongoose.model('WaAuth', authSchema);
const SettingModel = mongoose.models.WaSetting || mongoose.model('WaSetting', settingSchema);

const serialize = (obj) => JSON.stringify(obj, BufferJSON.replacer);
const deserialize = (str) => JSON.parse(str, BufferJSON.reviver);

function genPass() {
  return crypto.randomBytes(4).toString('hex');
}

export async function useMongoAuthState(sessionId) {
  const sid = String(sessionId || 'bot_default');
  const credsDoc = await AuthModel.findOne({ sessionId: sid, key: 'creds' }).lean();
  const creds = credsDoc ? deserialize(credsDoc.data) : initAuthCreds();
  const keyCache = new Map();

  const readData = async (key) => {
    const k = String(key);
    if (keyCache.has(k)) return keyCache.get(k);
    const doc = await AuthModel.findOne({ sessionId: sid, key: k }).lean();
    const val = doc ? deserialize(doc.data) : null;
    if (val !== null) keyCache.set(k, val);
    return val;
  };

  const writeData = async (key, val) => {
    const k = String(key);
    keyCache.set(k, val);
    await AuthModel.updateOne(
      { sessionId: sid, key: k },
      { $set: { sessionId: sid, key: k, data: serialize(val) } },
      { upsert: true }
    );
  };

  const removeData = async (key) => {
    const k = String(key);
    keyCache.delete(k);
    await AuthModel.deleteOne({ sessionId: sid, key: k });
  };

  const saveCreds = async () => {
    await writeData('creds', creds);
  };

  const clear = async () => {
    keyCache.clear();
    await AuthModel.deleteMany({ sessionId: sid });
  };

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const out = {};
          await Promise.all(
            (ids || []).map(async (id) => {
              const raw = await readData(`${type}-${id}`);
              if (type === 'app-state-sync-key' && raw) {
                out[id] = proto.Message.AppStateSyncKeyData.fromObject(raw);
              } else {
                out[id] = raw || null;
              }
            })
          );
          return out;
        },
        set: async (data) => {
          const tasks = [];
          for (const category of Object.keys(data || {})) {
            const entries = data[category] || {};
            for (const id of Object.keys(entries)) {
              const val = entries[id];
              const k = `${category}-${id}`;
              if (val) tasks.push(writeData(k, val));
              else tasks.push(removeData(k));
            }
          }
          await Promise.all(tasks);
        }
      }
    },
    saveCreds,
    clear
  };
}

export async function markSessionLinked(sessionId, botNumber = '') {
  const sid = String(sessionId || 'bot_default');
  const cleanNum = String(botNumber || '').replace(/\D/g, '');
  await SettingModel.updateOne(
    { sessionId: sid },
    {
      $set: {
        sessionId: sid,
        linkedNumber: cleanNum,
        linkedAt: new Date()
      }
    },
    { upsert: true }
  );
}

export async function findSessionByNumber(phoneNumber) {
  const cleanNum = String(phoneNumber || '').replace(/\D/g, '');
  if (!cleanNum) return null;
  return await SettingModel.findOne({ linkedNumber: cleanNum }).sort({ linkedAt: -1 }).lean();
}

export async function loadSettings(defaults, sessionId) {
  const sid = String(sessionId || 'bot_default');
  const doc = await SettingModel.findOne({ sessionId: sid }).lean();
  const pass = doc?.webPassword || genPass();

  if (!doc) {
    await SettingModel.create({
      sessionId: sid,
      botName: defaults.botName || 'HESHAN OFC',
      prefix: defaults.prefix || '.',
      mode: defaults.mode || 'public',
      autoRead: Boolean(defaults.autoRead),
      statusSeen: true,
      statusReact: true,
      statusReactEmoji: '❄️,❤️,🔥,😍,✨',
      statusSave: true,
      webPassword: pass
    });
  } else if (!doc.webPassword) {
    await SettingModel.updateOne({ sessionId: sid }, { $set: { webPassword: pass } });
  }

  return {
    botName: doc?.botName || defaults.botName || 'HESHAN OFC',
    prefix: doc?.prefix || defaults.prefix || '.',
    mode: doc?.mode === 'private' ? 'private' : 'public',
    autoRead: typeof doc?.autoRead === 'boolean' ? doc.autoRead : Boolean(defaults.autoRead),
    statusSeen: typeof doc?.statusSeen === 'boolean' ? doc.statusSeen : true,
    statusReact: typeof doc?.statusReact === 'boolean' ? doc.statusReact : true,
    statusReactEmoji: doc?.statusReactEmoji || '❄️,❤️,🔥,😍,✨',
    statusSave: typeof doc?.statusSave === 'boolean' ? doc.statusSave : true
  };
}

export async function saveSettings(nextSettings, sessionId) {
  const sid = String(sessionId || 'bot_default');
  await SettingModel.updateOne(
    { sessionId: sid },
    {
      $set: {
        botName: nextSettings.botName,
        prefix: nextSettings.prefix,
        mode: nextSettings.mode,
        autoRead: Boolean(nextSettings.autoRead),
        statusSeen: Boolean(nextSettings.statusSeen),
        statusReact: Boolean(nextSettings.statusReact),
        statusReactEmoji: String(nextSettings.statusReactEmoji || '❄️').slice(0, 60),
        statusSave: Boolean(nextSettings.statusSave)
      }
    },
    { upsert: true }
  );
}

export async function getPassword(sessionId) {
  const sid = String(sessionId || 'bot_default');
  const doc = await SettingModel.findOne({ sessionId: sid }).lean();
  if (doc?.webPassword) return doc.webPassword;
  const pass = genPass();
  await SettingModel.updateOne(
    { sessionId: sid },
    { $set: { sessionId: sid, webPassword: pass } },
    { upsert: true }
  );
  return pass;
}

export async function regenPassword(sessionId) {
  const sid = String(sessionId || 'bot_default');
  const pass = genPass();
  await SettingModel.updateOne(
    { sessionId: sid },
    { $set: { sessionId: sid, webPassword: pass } },
    { upsert: true }
  );
  return pass;
}

export async function listSessions(defaultSessionId) {
  const docs = await SettingModel.find({}).sort({ updatedAt: -1 }).lean();
  const map = new Map();

  for (const d of docs) {
    if (!d?.sessionId) continue;
    map.set(d.sessionId, {
      sessionId: d.sessionId,
      botName: d.botName || 'HESHAN OFC',
      prefix: d.prefix || '.',
      mode: d.mode || 'public',
      linkedNumber: d.linkedNumber || '',
      linkedAt: d.linkedAt || null
    });
  }

  if (defaultSessionId && !map.has(defaultSessionId)) {
    map.set(defaultSessionId, {
      sessionId: defaultSessionId,
      botName: 'HESHAN OFC',
      prefix: '.',
      mode: 'public',
      linkedNumber: '',
      linkedAt: null
    });
  }

  return Array.from(map.values());
}

export async function ensureSessionRecord(sessionId, defaults = {}) {
  const sid = String(sessionId || '').trim();
  if (!sid) throw new Error('Session ID required');
  const existing = await SettingModel.findOne({ sessionId: sid }).lean();
  if (existing) {
    if (!existing.webPassword) {
      await SettingModel.updateOne({ sessionId: sid }, { $set: { webPassword: genPass() } });
    }
    return existing;
  }
  const pass = genPass();
  return await SettingModel.create({
    sessionId: sid,
    botName: defaults.botName || 'HESHAN OFC',
    prefix: defaults.prefix || '.',
    mode: defaults.mode || 'public',
    autoRead: Boolean(defaults.autoRead),
    statusSeen: true,
    statusReact: true,
    statusReactEmoji: '❄️,❤️,🔥,😍,✨',
    statusSave: true,
    webPassword: pass
  });
}

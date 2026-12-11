// ============ AUTH & SESSION (ESM, MongoDB Dynamic Plugin Settings) ============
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
    extra: { type: mongoose.Schema.Types.Mixed, default: {} }, // All plugin settings live here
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
const genPass = () => crypto.randomBytes(4).toString('hex').toUpperCase();

export async function useMongoAuthState(sessionId) {
  const sid = String(sessionId || 'bot_default').trim();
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

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const out = {};
          await Promise.all(
            (ids || []).map(async (id) => {
              const raw = await readData(`${type}-${id}`);
              out[id] =
                type === 'app-state-sync-key' && raw
                  ? proto.Message.AppStateSyncKeyData.fromObject(raw)
                  : raw || null;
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
              tasks.push(val ? writeData(k, val) : removeData(k));
            }
          }
          await Promise.all(tasks);
        }
      }
    },
    saveCreds: async () => writeData('creds', creds),
    clear: async () => {
      keyCache.clear();
      await AuthModel.deleteMany({ sessionId: sid });
      await SettingModel.updateOne(
        { sessionId: sid },
        {
          $set: {
            linkedNumber: '',
            linkedAt: null,
            webPassword: genPass()
          }
        }
      );
    }
  };
}

export async function markSessionLinked(sessionId, botNumber = '') {
  const sid = String(sessionId || 'bot_default').trim();
  const cleanNum = String(botNumber || '').replace(/\D/g, '');

  // Unlink same phone number from any stale older sessions
  if (cleanNum) {
    await SettingModel.updateMany(
      { linkedNumber: cleanNum, sessionId: { $ne: sid } },
      { $set: { linkedNumber: '', linkedAt: null } }
    );
  }

  const existing = await SettingModel.findOne({ sessionId: sid }).lean();
  const pass = existing?.webPassword || genPass();

  await SettingModel.updateOne(
    { sessionId: sid },
    {
      $set: {
        sessionId: sid,
        linkedNumber: cleanNum,
        linkedAt: new Date(),
        webPassword: pass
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

export async function loadSettings(defaults, sessionId, pluginDefaults = {}) {
  const sid = String(sessionId || 'bot_default').trim();
  const doc = await SettingModel.findOne({ sessionId: sid }).lean();
  const pass = doc?.webPassword || genPass();

  if (!doc) {
    await SettingModel.create({
      sessionId: sid,
      botName: defaults.botName || 'HESHAN OFC',
      prefix: defaults.prefix || '.',
      mode: defaults.mode || 'public',
      autoRead: Boolean(defaults.autoRead),
      extra: { ...pluginDefaults },
      webPassword: pass
    });
  } else if (!doc.webPassword) {
    await SettingModel.updateOne({ sessionId: sid }, { $set: { webPassword: pass } });
  }

  return {
    ...pluginDefaults,
    ...(doc?.extra || {}),
    botName: doc?.botName || defaults.botName || 'HESHAN OFC',
    prefix: doc?.prefix || defaults.prefix || '.',
    mode: doc?.mode === 'private' ? 'private' : 'public',
    autoRead: typeof doc?.autoRead === 'boolean' ? doc.autoRead : Boolean(defaults.autoRead)
  };
}

export async function saveSettings(nextSettings, sessionId) {
  const sid = String(sessionId || 'bot_default').trim();
  const { botName, prefix, mode, autoRead, ...extra } = nextSettings || {};
  await SettingModel.updateOne(
    { sessionId: sid },
    {
      $set: {
        botName: botName || 'HESHAN OFC',
        prefix: prefix || '.',
        mode: mode === 'private' ? 'private' : 'public',
        autoRead: Boolean(autoRead),
        extra
      }
    },
    { upsert: true }
  );
}

export async function getPassword(sessionId) {
  const sid = String(sessionId || 'bot_default').trim();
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
  const sid = String(sessionId || 'bot_default').trim();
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
  return await SettingModel.create({
    sessionId: sid,
    botName: defaults.botName || 'HESHAN OFC',
    prefix: defaults.prefix || '.',
    mode: defaults.mode || 'public',
    autoRead: Boolean(defaults.autoRead),
    extra: {},
    webPassword: genPass()
  });
}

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

  // Bounded in-memory cache: avoids a DB round-trip for hot signal keys
  const MAX_CACHE = 4000;
  const keyCache = new Map();
  const remember = (k, v) => {
    if (keyCache.size >= MAX_CACHE) {
      let n = MAX_CACHE / 2;
      for (const old of keyCache.keys()) {
        keyCache.delete(old);
        if (--n <= 0) break;
      }
    }
    keyCache.set(k, v);
  };

  const writeData = async (key, val) => {
    const k = String(key);
    remember(k, val);
    await AuthModel.updateOne(
      { sessionId: sid, key: k },
      { $set: { sessionId: sid, key: k, data: serialize(val) } },
      { upsert: true }
    );
  };

  return {
    state: {
      creds,
      keys: {
        // ONE query for all missing keys (was: one query per key)
        get: async (type, ids) => {
          const out = {};
          const missing = [];
          for (const id of ids || []) {
            const k = `${type}-${id}`;
            if (keyCache.has(k)) out[id] = keyCache.get(k);
            else missing.push(id);
          }
          if (missing.length) {
            const docs = await AuthModel.find({
              sessionId: sid,
              key: { $in: missing.map((id) => `${type}-${id}`) }
            }).lean();
            const found = new Map(docs.map((d) => [d.key, d.data]));
            for (const id of missing) {
              const k = `${type}-${id}`;
              const raw = found.has(k) ? deserialize(found.get(k)) : null;
              if (raw !== null) remember(k, raw);
              out[id] = raw;
            }
          }
          for (const id of ids || []) {
            if (type === 'app-state-sync-key' && out[id]) {
              out[id] = proto.Message.AppStateSyncKeyData.fromObject(out[id]);
            }
          }
          return out;
        },
        // ONE bulkWrite for every key change (was: one write per key)
        set: async (data) => {
          const ops = [];
          for (const category of Object.keys(data || {})) {
            const entries = data[category] || {};
            for (const id of Object.keys(entries)) {
              const val = entries[id];
              const k = `${category}-${id}`;
              if (val) {
                remember(k, val);
                ops.push({
                  updateOne: {
                    filter: { sessionId: sid, key: k },
                    update: { $set: { sessionId: sid, key: k, data: serialize(val) } },
                    upsert: true
                  }
                });
              } else {
                keyCache.delete(k);
                ops.push({ deleteOne: { filter: { sessionId: sid, key: k } } });
              }
            }
          }
          if (ops.length) await AuthModel.bulkWrite(ops, { ordered: false });
        }
      }
    },
    saveCreds: async () => writeData('creds', creds),
    clear: async () => {
      keyCache.clear();
      await AuthModel.deleteMany({ sessionId: sid });
      await SettingModel.updateOne(
        { sessionId: sid },
        { $set: { linkedNumber: '', linkedAt: null, webPassword: genPass() } }
      );
    }
  };
}

/** Remove every trace of a never-linked pairing session (memory/DB hygiene). */
export async function deleteSession(sessionId) {
  const sid = String(sessionId || '').trim();
  if (!sid) return;
  const rec = await SettingModel.findOne({ sessionId: sid }).lean();
  if (rec?.linkedNumber) return; // safety: never delete a linked session
  await Promise.all([AuthModel.deleteMany({ sessionId: sid }), SettingModel.deleteOne({ sessionId: sid })]);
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

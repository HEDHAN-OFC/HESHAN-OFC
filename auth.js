// ============ AUTH + SETTINGS (Multi-Instance MongoDB) ============
import crypto from 'crypto';
import mongoose from 'mongoose';
import { proto, initAuthCreds, BufferJSON } from 'baileys';

const Auth =
  mongoose.models.Auth ||
  mongoose.model(
    'Auth',
    new mongoose.Schema({ _id: String, data: String }, { versionKey: false })
  );

const Setting =
  mongoose.models.Setting ||
  mongoose.model(
    'Setting',
    new mongoose.Schema(
      { _id: String, value: mongoose.Schema.Types.Mixed },
      { versionKey: false }
    )
  );

const keyFor = (sessionId, name) => `${sessionId}::${name}`;

// ---------- WhatsApp session -> MongoDB ----------
async function useMongoAuthState(sessionId = 'bot_default') {
  const read = async (k) => {
    const d = await Auth.findById(keyFor(sessionId, k)).lean();
    return d ? JSON.parse(d.data, BufferJSON.reviver) : null;
  };

  const write = (k, v) =>
    Auth.updateOne(
      { _id: keyFor(sessionId, k) },
      { $set: { data: JSON.stringify(v, BufferJSON.replacer) } },
      { upsert: true }
    );

  const remove = (k) => Auth.deleteOne({ _id: keyFor(sessionId, k) });

  const creds = (await read('creds')) || initAuthCreds();

  // creds.update එක concurrent වෙලාවට order එක රැකගෙන save කිරීම
  let saveQueue = Promise.resolve();
  const saveCreds = () => {
    saveQueue = saveQueue.then(() => write('creds', creds)).catch(() => {});
    return saveQueue;
  };

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const out = {};
          await Promise.all(
            ids.map(async (i) => {
              let v = await read(`${type}-${i}`);
              if (type === 'app-state-sync-key' && v) {
                v = proto.Message.AppStateSyncKeyData.fromObject(v);
              }
              out[i] = v;
            })
          );
          return out;
        },
        set: async (data) => {
          const jobs = [];
          for (const cat in data) {
            for (const i in data[cat]) {
              const v = data[cat][i];
              jobs.push(v ? write(`${cat}-${i}`, v) : remove(`${cat}-${i}`));
            }
          }
          await Promise.all(jobs);
        }
      }
    },
    saveCreds,
    clear: async () => {
      await Auth.deleteMany({ _id: new RegExp(`^${escapeRegExp(sessionId)}::`) });
    }
  };
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ---------- Per-Session Settings ----------
async function loadSettings(defaults, sessionId = 'bot_default') {
  const d = await Setting.findById(keyFor(sessionId, 'settings')).lean();
  return { ...defaults, ...(d ? d.value : {}) };
}

const saveSettings = (v, sessionId = 'bot_default') =>
  Setting.updateOne(
    { _id: keyFor(sessionId, 'settings') },
    { $set: { value: v } },
    { upsert: true }
  );

// ---------- Per-Session Web Password ----------
const newPass = () => crypto.randomBytes(4).toString('hex');

async function getPassword(sessionId = 'bot_default') {
  const docId = keyFor(sessionId, 'password');
  const d = await Setting.findById(docId).lean();
  if (d?.value) return d.value;
  const p = newPass();
  await Setting.updateOne({ _id: docId }, { $set: { value: p } }, { upsert: true });
  return p;
}

async function regenPassword(sessionId = 'bot_default') {
  const docId = keyFor(sessionId, 'password');
  const p = newPass();
  await Setting.updateOne({ _id: docId }, { $set: { value: p } }, { upsert: true });
  return p;
}

export {
  useMongoAuthState,
  loadSettings,
  saveSettings,
  getPassword,
  regenPassword
};

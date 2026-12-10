// ============ AUTH + SETTINGS (MongoDB) ============
import crypto from 'crypto';
import mongoose from 'mongoose';
import { proto, initAuthCreds, BufferJSON } from 'baileys';

const Auth = mongoose.models.Auth ||
  mongoose.model('Auth', new mongoose.Schema({ _id: String, data: String }, { versionKey: false }));
const Setting = mongoose.models.Setting ||
  mongoose.model('Setting', new mongoose.Schema({ _id: String, value: mongoose.Schema.Types.Mixed }, { versionKey: false }));

// ---------- WhatsApp session -> MongoDB ----------
async function useMongoAuthState(sessionId = 'main') {
  const id = (k) => `${sessionId}:${k}`;
  const read = async (k) => {
    const d = await Auth.findById(id(k)).lean();
    return d ? JSON.parse(d.data, BufferJSON.reviver) : null;
  };
  const write = (k, v) =>
    Auth.updateOne({ _id: id(k) }, { $set: { data: JSON.stringify(v, BufferJSON.replacer) } }, { upsert: true });
  const remove = (k) => Auth.deleteOne({ _id: id(k) });

  const creds = (await read('creds')) || initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const out = {};
          await Promise.all(ids.map(async (i) => {
            let v = await read(`${type}-${i}`);
            if (type === 'app-state-sync-key' && v) v = proto.Message.AppStateSyncKeyData.fromObject(v);
            out[i] = v;
          }));
          return out;
        },
        set: async (data) => {
          const jobs = [];
          for (const cat in data)
            for (const i in data[cat]) {
              const v = data[cat][i];
              jobs.push(v ? write(`${cat}-${i}`, v) : remove(`${cat}-${i}`));
            }
          await Promise.all(jobs);
        }
      }
    },
    saveCreds: () => write('creds', creds),
    clear: () => Auth.deleteMany({ _id: new RegExp(`^${sessionId}:`) })
  };
}

// ---------- Settings ----------
async function loadSettings(defaults) {
  const d = await Setting.findById('settings').lean();
  return { ...defaults, ...(d ? d.value : {}) };
}
const saveSettings = (v) =>
  Setting.updateOne({ _id: 'settings' }, { $set: { value: v } }, { upsert: true });

// ---------- Web password ----------
const newPass = () => crypto.randomBytes(4).toString('hex'); // e.g. a3f91c0e

async function getPassword() {
  const d = await Setting.findById('password').lean();
  if (d) return d.value;
  const p = newPass();
  await Setting.updateOne({ _id: 'password' }, { $set: { value: p } }, { upsert: true });
  return p;
}
async function regenPassword() {
  const p = newPass();
  await Setting.updateOne({ _id: 'password' }, { $set: { value: p } }, { upsert: true });
  return p;
}

export { useMongoAuthState, loadSettings, saveSettings, getPassword, regenPassword };

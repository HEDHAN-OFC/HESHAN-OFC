// WhatsApp session එක MongoDB එකේ save කරන auth state
const { initAuthCreds, BufferJSON, proto } = require('@whiskeysockets/baileys');
const { mongoose } = require('./db');

module.exports = async function useMongoAuthState(sessionId) {
  if (!sessionId) throw new Error('sessionId is required for useMongoAuthState');
  if (mongoose.connection.readyState !== 1) {
    throw new Error('MongoDB is not connected');
  }

  const col = mongoose.connection.collection('wa_auth');
  const _id = (k) => `${sessionId}:${k}`;

  const write = (k, v) =>
    col.updateOne(
      { _id: _id(k) },
      { $set: { v: JSON.stringify(v, BufferJSON.replacer) } },
      { upsert: true }
    );

  const read = async (k) => {
    const d = await col.findOne({ _id: _id(k) });
    return d ? JSON.parse(d.v, BufferJSON.reviver) : null;
  };

  const del = (k) => col.deleteOne({ _id: _id(k) });

  const creds = (await read('creds')) || initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const data = {};
          await Promise.all(
            ids.map(async (id) => {
              let v = await read(`${type}-${id}`);
              if (type === 'app-state-sync-key' && v) {
                v = proto.Message.AppStateSyncKeyData.fromObject(v);
              }
              data[id] = v;
            })
          );
          return data;
        },
        set: async (data) => {
          const tasks = [];
          for (const cat in data) {
            for (const id in data[cat]) {
              const v = data[cat][id];
              tasks.push(v ? write(`${cat}-${id}`, v) : del(`${cat}-${id}`));
            }
          }
          await Promise.all(tasks);
        },
      },
    },
    saveCreds: () => write('creds', creds),
    clear: () =>
      col.deleteMany({
        _id: { $gte: `${sessionId}:`, $lt: `${sessionId}:\uffff` },
      }),
  };
};

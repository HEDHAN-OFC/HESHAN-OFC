// Anti Delete - මකපු මැසේජ් owner ට (හෝ chat එකටම) යවනවා
const U = require('./utils');

class Store {
  constructor(max = 400) { this.map = new Map(); this.max = max; }
  async save(m) {
    const id = m.key.id;
    const c = U.unwrapAll(m.message);
    if (!id || !c) return;
    const media = U.findMedia(c);
    let buf = null;
    if (media && Number(media.node.fileLength || 0) < 15 * 1024 * 1024) {
      try { buf = await U.download(media.node, media.type); } catch {}
    }
    this.map.set(id, { m, media, buf, body: U.getBody(c) });
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
  }
  get(id) { return this.map.get(id); }
}

async function onRevoke(entry, m) {
  const id = m.message.protocolMessage.key?.id;
  const s = id && entry.store.get(id);
  if (!s || s.m.key.fromMe) return;
  const chat = s.m.key.remoteJid;
  const sender = s.m.key.participant || chat;
  const head = `🗑️ *Deleted Message*\n👤 @${sender.split('@')[0]}\n💬 ${chat.endsWith('@g.us') ? 'Group' : 'Private'}`;
  const target = entry.settings.antideleteMode === 'chat' ? chat : entry.jid;
  const mentions = [sender];
  const sock = entry.sock;
  if (s.media && s.buf) {
    if (['audio', 'sticker'].includes(s.media.type)) await sock.sendMessage(target, { text: head, mentions });
    await sock.sendMessage(target, { ...U.toSend(s.media, s.buf, `${head}${s.body ? '\n\n' + s.body : ''}`), mentions });
  } else {
    await sock.sendMessage(target, { text: `${head}\n\n${s.body || '(unsupported message)'}`, mentions });
  }
}

module.exports = { Store, onRevoke };

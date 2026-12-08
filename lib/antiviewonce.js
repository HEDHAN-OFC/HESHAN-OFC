// Anti View Once - view once මීඩියා owner ට යවනවා
const U = require('./utils');

function extract(message) {
  const raw = U.unwrapEphemeral(message);
  const w = raw?.viewOnceMessage || raw?.viewOnceMessageV2 || raw?.viewOnceMessageV2Extension;
  const inner = w ? U.unwrapEphemeral(w.message) : raw;
  const media = U.findMedia(inner);
  if (!media) return null;
  return { media, viewOnce: !!(w || media.node.viewOnce) };
}

async function reveal(entry, message, to, head, mentions = [], force = false) {
  const x = extract(message);
  if (!x || (!x.viewOnce && !force)) return false;
  const buf = await U.download(x.media.node, x.media.type);
  if (['audio', 'sticker'].includes(x.media.type)) await entry.sock.sendMessage(to, { text: head, mentions });
  await entry.sock.sendMessage(to, { ...U.toSend(x.media, buf, head), mentions });
  return true;
}

async function auto(entry, m) {
  const chat = m.key.remoteJid;
  const sender = m.key.participant || chat;
  const head = `👁️ *View Once Revealed*\n👤 @${sender.split('@')[0]}\n💬 ${chat.endsWith('@g.us') ? 'Group' : 'Private'}`;
  return reveal(entry, m.message, entry.jid, head, [sender]);
}

module.exports = { reveal, auto };

// Status: auto seen / react / save / keyword save
const config = require('../config');
const U = require('./utils');
const sleep = U.sleep;

async function sendStatusTo(entry, m, c, who) {
  const media = U.findMedia(c);
  const head = `📥 *Status Saved*\n👤 @${who.split('@')[0]}`;
  if (media) {
    const buf = await U.download(media.node, media.type);
    if (['audio', 'sticker'].includes(media.type)) await entry.sock.sendMessage(entry.jid, { text: head, mentions: [who] });
    await entry.sock.sendMessage(entry.jid, { ...U.toSend(media, buf, `${head}\n${U.getBody(c)}`), mentions: [who] });
  } else {
    await entry.sock.sendMessage(entry.jid, { text: `${head}\n\n${U.getBody(c)}`, mentions: [who] });
  }
}

// අනිත් අයගේ status එකක් එද්දී
async function onStatus(entry, m) {
  const s = entry.settings, sock = entry.sock;
  const author = m.key.participant;
  if (!author || m.key.fromMe) return;
  try {
    if (s.statusSeen) await sock.readMessages([m.key]);
    if (s.statusReact && s.statusEmojis?.length) {
      await sleep(1000 + Math.random() * 2000);
      const emoji = s.statusEmojis[Math.floor(Math.random() * s.statusEmojis.length)];
      await sock.sendMessage('status@broadcast', { react: { text: emoji, key: m.key } },
        { statusJidList: [author, entry.jid] });
    }
    if (s.statusSave) {
      const c = U.unwrapAll(m.message);
      if (c && !c.protocolMessage) await sendStatusTo(entry, m, c, author);
    }
  } catch (e) { console.log('status err', e.message); }
}

// Owner status එකකට "oni / denna / danna..." කියලා reply කළොත් save කරනවා
async function saveFromReply(entry, m, c, body) {
  const ctx = U.getContext(c);
  if (!ctx?.quotedMessage || ctx.remoteJid !== 'status@broadcast' || !body) return false;
  const words = entry.settings.statusSaveKeywords?.length ? entry.settings.statusSaveKeywords : config.STATUS_SAVE_KEYWORDS;
  const t = body.toLowerCase().trim();
  if (t.length > 40 || !words.some((w) => t.includes(w.toLowerCase()))) return false;
  const q = U.unwrapAll(ctx.quotedMessage);
  if (!q) return false;
  await sendStatusTo(entry, m, q, ctx.participant || m.key.remoteJid);
  return true;
}

module.exports = { onStatus, saveFromReply };

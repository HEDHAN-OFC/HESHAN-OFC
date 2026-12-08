const crypto = require('crypto');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');

const MEDIA = { imageMessage: 'image', videoMessage: 'video', audioMessage: 'audio', stickerMessage: 'sticker', documentMessage: 'document' };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function unwrapEphemeral(msg) {
  while (msg) {
    const n = msg.ephemeralMessage?.message || msg.documentWithCaptionMessage?.message;
    if (!n) break;
    msg = n;
  }
  return msg;
}
function unwrapAll(msg) {
  msg = unwrapEphemeral(msg);
  const v = msg?.viewOnceMessage || msg?.viewOnceMessageV2 || msg?.viewOnceMessageV2Extension;
  return v ? unwrapEphemeral(v.message) : msg;
}
function findMedia(c) {
  if (!c) return null;
  for (const k in MEDIA) if (c[k]) return { key: k, type: MEDIA[k], node: c[k] };
  return null;
}
function getBody(c) {
  if (!c) return '';
  return c.conversation || c.extendedTextMessage?.text || c.imageMessage?.caption ||
    c.videoMessage?.caption || c.documentMessage?.caption || '';
}
function getContext(c) {
  if (!c) return null;
  for (const k in c) if (c[k] && typeof c[k] === 'object' && c[k].contextInfo) return c[k].contextInfo;
  return null;
}
async function download(node, type) {
  const stream = await downloadContentFromMessage(node, type);
  const chunks = [];
  for await (const ch of stream) chunks.push(ch);
  return Buffer.concat(chunks);
}
function toSend(media, buf, caption) {
  const n = media.node;
  switch (media.type) {
    case 'image': return { image: buf, caption };
    case 'video': return { video: buf, caption };
    case 'audio': return { audio: buf, mimetype: n.mimetype || 'audio/mpeg', ptt: !!n.ptt };
    case 'sticker': return { sticker: buf };
    default: return { document: buf, mimetype: n.mimetype, fileName: n.fileName || 'file', caption };
  }
}
const genPassword = () => crypto.randomBytes(5).toString('hex').toUpperCase(); // 10 chars
const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex');
function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
const fetchJson = async (url) => (await fetch(url)).json();

module.exports = { sleep, unwrapEphemeral, unwrapAll, findMedia, getBody, getContext, download, toSend, genPassword, hashPw, safeEqual, fetchJson };

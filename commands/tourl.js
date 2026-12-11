import axios from 'axios';
import FormData from 'form-data';
import { downloadContentFromMessage } from 'baileys';

const FOOTER = '> *ᴩᴏᴡᴇᴇʀᴇᴅ ʙʏ ʜᴇꜱʜᴀɴ ᴏꜰᴄ*';

function getLiveSock(inst, fallbackSock) {
  return inst?.sock || fallbackSock;
}

function unwrapAll(raw) {
  let msg = raw;
  for (let i = 0; i < 6; i++) {
    if (!msg || typeof msg !== 'object') break;
    if (msg.deviceSentMessage?.message) msg = msg.deviceSentMessage.message;
    else if (msg.ephemeralMessage?.message) msg = msg.ephemeralMessage.message;
    else if (msg.viewOnceMessage?.message) msg = msg.viewOnceMessage.message;
    else if (msg.viewOnceMessageV2?.message) msg = msg.viewOnceMessageV2.message;
    else if (msg.viewOnceMessageV2Extension?.message) msg = msg.viewOnceMessageV2Extension.message;
    else if (msg.documentWithCaptionMessage?.message) msg = msg.documentWithCaptionMessage.message;
    else break;
  }
  return msg;
}

function detectMedia(raw) {
  const msg = unwrapAll(raw);
  if (!msg || typeof msg !== 'object') return null;

  if (msg.imageMessage) {
    return { node: msg.imageMessage, type: 'image', ext: 'jpg', label: 'Image' };
  }
  if (msg.videoMessage) {
    return { node: msg.videoMessage, type: 'video', ext: 'mp4', label: 'Video' };
  }
  if (msg.audioMessage) {
    const isOgg = String(msg.audioMessage.mimetype || '').includes('ogg');
    return {
      node: msg.audioMessage,
      type: 'audio',
      ext: isOgg ? 'ogg' : 'mp3',
      label: msg.audioMessage.ptt ? 'Voice Note' : 'Audio'
    };
  }
  if (msg.stickerMessage) {
    return { node: msg.stickerMessage, type: 'sticker', ext: 'webp', label: 'Sticker' };
  }
  if (msg.documentMessage) {
    const origName = String(msg.documentMessage.fileName || '');
    const extMatch = origName.match(/\.([a-zA-Z0-9]{1,8})$/);
    const ext = extMatch ? extMatch[1].toLowerCase() : 'bin';
    return {
      node: msg.documentMessage,
      type: 'document',
      ext,
      fileName: origName || `file.${ext}`,
      label: 'Document'
    };
  }
  return null;
}

async function streamToBuffer(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 2)} ${units[i]}`;
}

async function uploadToCatbox(buffer, fileName) {
  const form = new FormData();
  form.append('reqtype', 'fileupload');
  form.append('userhash', '');
  form.append('fileToUpload', buffer, { filename: fileName });

  const { data } = await axios.post('https://catbox.moe/user/api.php', form, {
    headers: {
      ...form.getHeaders(),
      'User-Agent': 'Mozilla/5.0'
    },
    timeout: 45000,
    maxContentLength: Infinity,
    maxBodyLength: Infinity
  });

  const url = String(data || '').trim();
  if (!/^https:\/\/files\.catbox\.moe\/.+/i.test(url)) {
    throw new Error('Invalid Catbox response');
  }
  return { url, host: 'Catbox.moe (Permanent)' };
}

async function uploadToLitterbox(buffer, fileName) {
  const form = new FormData();
  form.append('reqtype', 'fileupload');
  form.append('time', '72h');
  form.append('fileToUpload', buffer, { filename: fileName });

  const { data } = await axios.post('https://litterbox.catbox.moe/resources/internals/api.php', form, {
    headers: {
      ...form.getHeaders(),
      'User-Agent': 'Mozilla/5.0'
    },
    timeout: 45000,
    maxContentLength: Infinity,
    maxBodyLength: Infinity
  });

  const url = String(data || '').trim();
  if (!/^https:\/\/litter\.catbox\.moe\/.+/i.test(url)) {
    throw new Error('Invalid Litterbox response');
  }
  return { url, host: 'Litterbox (72 Hours)' };
}

async function uploadToTmpFiles(buffer, fileName) {
  const form = new FormData();
  form.append('file', buffer, { filename: fileName });

  const { data } = await axios.post('https://tmpfiles.org/api/v1/upload', form, {
    headers: {
      ...form.getHeaders(),
      'User-Agent': 'Mozilla/5.0'
    },
    timeout: 45000,
    maxContentLength: Infinity,
    maxBodyLength: Infinity
  });

  const rawUrl = String(data?.data?.url || '').trim();
  if (!rawUrl.startsWith('http')) {
    throw new Error('Invalid TmpFiles response');
  }
  // Convert page URL to direct download URL
  const directUrl = rawUrl.replace(/^https?:\/\/tmpfiles\.org\//i, 'https://tmpfiles.org/dl/');
  return { url: directUrl, host: 'TmpFiles Direct' };
}

async function uploadMediaBuffer(buffer, fileName) {
  const uploaders = [uploadToCatbox, uploadToLitterbox, uploadToTmpFiles];
  let lastErr = 'Upload failed on all hosts';

  for (const fn of uploaders) {
    try {
      return await fn(buffer, fileName);
    } catch (e) {
      lastErr = e?.message || 'Host error';
    }
  }
  throw new Error(lastErr);
}

export default {
  name: 'tourl',
  alias: ['url', 'upload', 'catbox', 'link'],
  desc: 'Convert any Image, Video, Audio, Sticker, or Document into a direct URL',

  run: async (sock, msg, ctx) => {
    const liveSock = getLiveSock(ctx.inst, sock);

    try {
      const unwrapped = unwrapAll(msg.message);
      const quotedRaw =
        unwrapped?.extendedTextMessage?.contextInfo?.quotedMessage ||
        unwrapped?.imageMessage?.contextInfo?.quotedMessage ||
        unwrapped?.videoMessage?.contextInfo?.quotedMessage ||
        unwrapped?.documentMessage?.contextInfo?.quotedMessage ||
        null;

      // Detect media either on the message itself (caption) or on the quoted message
      const media = detectMedia(unwrapped) || detectMedia(quotedRaw);

      if (!media) {
        return await liveSock.sendMessage(
          ctx.from,
          {
            text:
              `🔗 *MEDIA TO URL CONVERTER*\n` +
              `──────────────────\n` +
              `Reply to any *Image, Video, Audio, Sticker, or Document* with *${ctx.prefix}url* or *${ctx.prefix}tourl*\n\n` +
              `${FOOTER}`
          },
          { quoted: msg }
        );
      }

      await liveSock.sendMessage(ctx.from, { react: { text: '⬆️', key: msg.key } }).catch(() => {});

      const stream = await downloadContentFromMessage(media.node, media.type);
      const buffer = await streamToBuffer(stream);

      if (!buffer || buffer.length === 0) {
        throw new Error('Unable to download media from WhatsApp');
      }

      const fileName =
        media.fileName ||
        `heshan_ofc_${Date.now()}.${media.ext}`;

      const { url, host } = await uploadMediaBuffer(buffer, fileName);

      const card =
        `🔗 *DIRECT URL GENERATED*\n` +
        `──────────────────\n` +
        `📂 *Type:* ${media.label}\n` +
        `📦 *Size:* ${formatBytes(buffer.length)}\n` +
        `☁️ *Host:* ${host}\n` +
        `──────────────────\n` +
        `🌐 *Link:*\n${url}\n\n` +
        `${FOOTER}`;

      await liveSock.sendMessage(ctx.from, { text: card }, { quoted: msg });
      await liveSock.sendMessage(ctx.from, { react: { text: '✅', key: msg.key } }).catch(() => {});
    } catch (err) {
      console.error('[tourl]', err?.message || err);
      await liveSock.sendMessage(ctx.from, { react: { text: '❌', key: msg.key } }).catch(() => {});
      await liveSock
        .sendMessage(
          ctx.from,
          {
            text:
              `❌ *Upload Failed*\n` +
              `${err?.message || 'Could not generate URL.'}\n\n` +
              `${FOOTER}`
          },
          { quoted: msg }
        )
        .catch(() => {});
    }
  }
};

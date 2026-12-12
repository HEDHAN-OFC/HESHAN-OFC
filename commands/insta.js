import axios from 'axios';

const API_KEY = process.env.CHAMA_API_KEY || 'chama_api_9c55e3c6d014abbdf65054f9046a920b';
const FOOTER = '> *ᴩᴏᴡᴇᴇʀᴇᴅ ʙʏ ʜᴇꜱʜᴀɴ ᴏꜰᴄ*';

function getLiveSock(inst, fallbackSock) {
  return inst?.sock || fallbackSock;
}

function extractMediaItems(payload) {
  const root = payload?.result || payload?.data || payload || {};
  const items = [];

  // Array responses (carousel / media list)
  const arr =
    (Array.isArray(root) ? root : null) ||
    (Array.isArray(root?.media) ? root.media : null) ||
    (Array.isArray(root?.results) ? root.results : null) ||
    (Array.isArray(root?.downloads) ? root.downloads : null) ||
    (Array.isArray(root?.urls) ? root.urls : null) ||
    [];

  for (const entry of arr) {
    if (typeof entry === 'string' && /^https?:\/\//i.test(entry)) {
      const isVid = /\.mp4|video/i.test(entry);
      items.push({ url: entry, type: isVid ? 'video' : 'image' });
    } else if (entry && typeof entry === 'object') {
      const u = entry.url || entry.download_url || entry.video_url || entry.image_url || entry.link;
      if (typeof u === 'string' && /^https?:\/\//i.test(u)) {
        const hint = String(entry.type || entry.media_type || '').toLowerCase();
        const isVid = hint.includes('video') || /\.mp4/i.test(u);
        items.push({ url: u, type: isVid ? 'video' : 'image' });
      }
    }
  }

  // Single object response
  if (!items.length) {
    const singleUrl = [
      root?.video_url,
      root?.video,
      root?.download_url,
      root?.url,
      root?.image_url,
      root?.image,
      root?.link
    ].find((u) => typeof u === 'string' && /^https?:\/\//i.test(u));

    if (singleUrl) {
      const hint = String(root?.type || root?.media_type || '').toLowerCase();
      const isVid = Boolean(root?.video_url || root?.video) || hint.includes('video') || /\.mp4/i.test(singleUrl);
      items.push({ url: singleUrl, type: isVid ? 'video' : 'image' });
    }
  }

  const caption = String(root?.caption || root?.title || '').trim();
  const author = String(root?.username || root?.author || root?.owner?.username || '').trim();
  return { items, caption, author };
}

async function fetchInstaMedia(igUrl) {
  const ep = `https://api.chamindu.site/api/v1/media/instagram?url=${encodeURIComponent(igUrl)}&api_key=${API_KEY}`;
  const { data } = await axios.get(ep, {
    timeout: 25000,
    headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }
  });

  const parsed = extractMediaItems(data);
  if (!parsed.items.length) {
    throw new Error(data?.message || data?.error || 'Could not fetch Instagram media');
  }
  return parsed;
}

export default {
  name: 'insta',
  alias: ['ig', 'instagram', 'igdl', 'reel'],
  desc: 'Download Instagram Reels, Videos, and Photos',

  run: async (sock, msg, ctx) => {
    const liveSock = getLiveSock(ctx.inst, sock);
    const urlMatch = ctx.text.trim().match(/https?:\/\/(?:www\.)?instagram\.com\/[^\s]+/i);

    if (!urlMatch) {
      return liveSock.sendMessage(
        ctx.from,
        {
          text:
            `📸 *${ctx.settings.botName} INSTAGRAM DOWNLOADER*\n\n` +
            `Usage: *${ctx.prefix}ig <Instagram reel / post link>*\n\n` +
            `${FOOTER}`
        },
        { quoted: msg }
      );
    }

    await liveSock.sendMessage(ctx.from, { react: { text: '⏳', key: msg.key } }).catch(() => {});

    try {
      const { items, caption, author } = await fetchInstaMedia(urlMatch[0]);
      const activeSock = getLiveSock(ctx.inst, liveSock);
      const maxItems = items.slice(0, 6);

      for (let i = 0; i < maxItems.length; i++) {
        const media = maxItems[i];
        const cap =
          i === 0
            ? `📸 *INSTAGRAM DOWNLOADER*\n` +
              (author ? `👤 *Creator:* @${author}\n` : '') +
              (caption ? `📝 ${caption.slice(0, 150)}\n` : '') +
              `\n${FOOTER}`
            : `📸 _Part ${i + 1}/${maxItems.length}_\n\n${FOOTER}`;

        if (media.type === 'video') {
          await activeSock.sendMessage(
            ctx.from,
            { video: { url: media.url }, mimetype: 'video/mp4', caption: cap },
            { quoted: msg }
          );
        } else {
          await activeSock.sendMessage(
            ctx.from,
            { image: { url: media.url }, caption: cap },
            { quoted: msg }
          );
        }
      }

      await activeSock.sendMessage(ctx.from, { react: { text: '✅', key: msg.key } }).catch(() => {});
    } catch (err) {
      console.error('[insta]', err?.message || err);
      const activeSock = getLiveSock(ctx.inst, liveSock);
      await activeSock.sendMessage(ctx.from, { react: { text: '❌', key: msg.key } }).catch(() => {});
      await activeSock
        .sendMessage(ctx.from, { text: `❌ *Instagram Error:* ${err?.message || 'Error'}\n\n${FOOTER}` }, { quoted: msg })
        .catch(() => {});
    }
  }
};

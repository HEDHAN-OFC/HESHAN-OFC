const API_KEY = 'chama_api_9c55e3c6d014abbdf65054f9046a920b';
const API_ORIGIN = 'https://api.chamindu.site';
const API_BASE = `${API_ORIGIN}/api/v1/media`;
const SESSION_TTL_MS = 15 * 60 * 1000;
const MAX_SESSIONS = 100;

function getSongSessions(inst) {
  if (!inst._songSessions) inst._songSessions = new Map();
  return inst._songSessions;
}

function unwrapAll(raw) {
  let msg = raw;
  for (let i = 0; i < 6; i++) {
    if (!msg || typeof msg !== 'object') break;
    if (msg.deviceSentMessage?.message) msg = msg.deviceSentMessage.message;
    else if (msg.ephemeralMessage?.message) msg = msg.ephemeralMessage.message;
    else break;
  }
  return msg;
}

function extractVideoId(input) {
  const m = String(input || '').match(
    /(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/
  );
  return m ? m[1] : null;
}

function sanitizeFilename(name) {
  return (
    String(name || 'audio')
      .replace(/[\\/:*?"<>|]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60) || 'audio'
  );
}

async function searchYouTube(query) {
  const res = await fetch(
    `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`,
    {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9'
      }
    }
  );
  if (!res.ok) return null;

  const html = await res.text();
  const match =
    html.match(/var ytInitialData = (\{.+?\});<\/script>/s) ||
    html.match(/ytInitialData\s*=\s*(\{.+?\});/s);
  if (!match) return null;

  const data = JSON.parse(match[1]);
  const sections =
    data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents ||
    [];

  for (const sec of sections) {
    const items = sec?.itemSectionRenderer?.contents || [];
    for (const item of items) {
      const v = item?.videoRenderer;
      if (!v?.videoId) continue;
      return {
        videoId: v.videoId,
        url: `https://www.youtube.com/watch?v=${v.videoId}`,
        title: v.title?.runs?.[0]?.text || v.title?.simpleText || 'Unknown Title',
        author: v.ownerText?.runs?.[0]?.text || 'YouTube',
        duration: v.lengthText?.simpleText || 'N/A',
        thumbnail: `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`
      };
    }
  }
  return null;
}

async function fetchJson(url) {
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' }
    });
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  } catch {
    return null;
  }
}

function normalizeUrl(val) {
  const s = String(val || '').trim();
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith('/')) return `${API_ORIGIN}${s}`;
  return null;
}

function findMediaUrl(obj) {
  const audioHits = [];
  const videoHits = [];
  const otherHits = [];
  const seen = new Set();

  function walk(node, keyHint = '') {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);

    if (Array.isArray(node)) {
      for (const item of node) walk(item, keyHint);
      return;
    }

    const typeHint = `${keyHint} ${node.type || ''} ${node.mimeType || ''} ${node.format || ''} ${node.ext || ''} ${node.quality || ''}`.toLowerCase();

    for (const [k, v] of Object.entries(node)) {
      const kl = k.toLowerCase();
      if (typeof v === 'string') {
        const fullUrl = normalizeUrl(v);
        if (!fullUrl) continue;
        const vl = fullUrl.toLowerCase();

        // Skip images, thumbnails, and raw YouTube watch/channel URLs
        if (
          vl.includes('ytimg.com') ||
          vl.includes('youtube.com/watch') ||
          vl.includes('youtube.com/@') ||
          vl.includes('youtube.com/channel') ||
          vl.includes('youtu.be/') ||
          /\.(jpg|jpeg|png|webp|gif|svg)(\?|$)/i.test(vl) ||
          kl.includes('thumb') ||
          kl.includes('image') ||
          kl.includes('avatar') ||
          kl.includes('channel')
        ) {
          continue;
        }

        if (
          kl.includes('mp3') ||
          kl.includes('audio') ||
          typeHint.includes('audio') ||
          typeHint.includes('mp3') ||
          typeHint.includes('m4a') ||
          vl.includes('.mp3') ||
          vl.includes('.m4a') ||
          vl.includes('mime=audio')
        ) {
          audioHits.push(fullUrl);
        } else if (
          kl.includes('mp4') ||
          kl.includes('video') ||
          vl.includes('.mp4') ||
          vl.includes('googlevideo.com')
        ) {
          videoHits.push(fullUrl);
        } else if (
          kl.includes('download') ||
          kl.includes('url') ||
          kl.includes('link') ||
          kl.includes('dl') ||
          kl.includes('stream') ||
          kl.includes('file') ||
          kl.includes('src')
        ) {
          otherHits.push(fullUrl);
        }
      } else if (v && typeof v === 'object') {
        walk(v, `${keyHint} ${kl}`);
      }
    }
  }

  walk(obj);
  return audioHits[0] || otherHits[0] || videoHits[0] || null;
}

async function fetchApiInfo(ytUrl) {
  const qs = `url=${encodeURIComponent(ytUrl)}&api_key=${encodeURIComponent(API_KEY)}`;
  const info = await fetchJson(`${API_BASE}/ytmp4/info?${qs}`);
  const d = info?.data || info?.result || info || {};
  return {
    raw: info,
    title: d.title || d.videoDetails?.title || null,
    author: d.author?.name || d.author || d.channel || d.uploader || null,
    duration: d.duration?.timestamp || d.duration || d.lengthSeconds || null,
    thumbnail: d.thumbnail || d.thumb || d.image || null,
    directUrl: findMediaUrl(info)
  };
}

async function resolveAudioDownloadUrl(ytUrl, cachedDirectUrl) {
  const qs = `url=${encodeURIComponent(ytUrl)}&api_key=${encodeURIComponent(API_KEY)}`;
  const endpoints = [
    `${API_BASE}/ytmp3/download?${qs}`,
    `${API_BASE}/ytmp3/info?${qs}`,
    `${API_BASE}/ytmp3?${qs}`,
    `${API_BASE}/ytmp4/download?${qs}&quality=mp3`,
    `${API_BASE}/ytmp4/download?${qs}`
  ];

  let lastJson = null;
  for (const ep of endpoints) {
    const json = await fetchJson(ep);
    if (json) lastJson = json;
    const hit = findMediaUrl(json);
    if (hit) return hit;
  }

  if (cachedDirectUrl) return cachedDirectUrl;

  const fallback = await fetchJson(`${API_BASE}/ytmp4/info?${qs}`);
  const hit = findMediaUrl(fallback);
  if (!hit) {
    console.log('[song] API debug (ytmp4/info):', JSON.stringify(fallback || lastJson).slice(0, 500));
  }
  return hit;
}

async function downloadBuffer(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0' }
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  const arr = await res.arrayBuffer();
  const buf = Buffer.from(arr);
  if (!buf.length) throw new Error('Empty audio file');
  return { buf, contentType: ct };
}

export default {
  name: 'song',
  alias: ['play', 'music', 'mp3', 'ytmp3'],
  desc: 'Search and download YouTube songs as Audio, Document, or Voice Note',

  onRawMessage: async (sock, m, inst) => {
    try {
      if (!m?.message || m.key?.remoteJid === 'status@broadcast') return;

      const inner = unwrapAll(m.message);
      const txt = (inner?.conversation || inner?.extendedTextMessage?.text || '').trim();
      if (txt !== '1' && txt !== '2' && txt !== '3') return;

      const stanzaId = inner?.extendedTextMessage?.contextInfo?.stanzaId;
      if (!stanzaId) return;

      const sessions = getSongSessions(inst);
      const session = sessions.get(stanzaId);
      if (!session) return;

      if (Date.now() - session.createdAt > SESSION_TTL_MS) {
        sessions.delete(stanzaId);
        return;
      }

      const from = m.key.remoteJid;
      await sock.sendMessage(from, { react: { text: '⬇️', key: m.key } }).catch(() => {});

      const dlUrl = await resolveAudioDownloadUrl(session.url, session.directUrl);
      if (!dlUrl) {
        await sock.sendMessage(from, { react: { text: '❌', key: m.key } }).catch(() => {});
        return await sock.sendMessage(
          from,
          { text: '❌ *Download Failed*\nUnable to fetch the audio stream. Please try again.' },
          { quoted: m }
        );
      }

      const { buf, contentType } = await downloadBuffer(dlUrl);
      const safeName = sanitizeFilename(session.title);
      const mime =
        contentType.includes('mp4') || contentType.includes('m4a')
          ? 'audio/mp4'
          : 'audio/mpeg';

      if (txt === '1') {
        await sock.sendMessage(from, { audio: buf, mimetype: mime, ptt: false }, { quoted: m });
      } else if (txt === '2') {
        await sock.sendMessage(
          from,
          {
            document: buf,
            mimetype: mime,
            fileName: `${safeName}.mp3`,
            caption: `🎵 *${session.title}*\n👤 ${session.author}`
          },
          { quoted: m }
        );
      } else if (txt === '3') {
        await sock.sendMessage(from, { audio: buf, mimetype: mime, ptt: true }, { quoted: m });
      }

      await sock.sendMessage(from, { react: { text: '✅', key: m.key } }).catch(() => {});
    } catch (e) {
      console.error(`[${inst.sessionId}] song reply error:`, e?.message || e);
      await sock.sendMessage(m.key.remoteJid, { react: { text: '❌', key: m.key } }).catch(() => {});
      await sock
        .sendMessage(
          m.key.remoteJid,
          { text: `❌ *Download Error*\n${e?.message || 'Something went wrong.'}` },
          { quoted: m }
        )
        .catch(() => {});
    }
  },

  run: async (sock, m, ctx) => {
    const query = ctx.text.trim();
    if (!query) {
      return ctx.reply(
        `🎵 *SONG DOWNLOADER*\n` +
        `──────────────────\n` +
        `Please provide a song name or YouTube link.\n\n` +
        `*Example:*\n` +
        `• ${ctx.prefix}song Faded Alan Walker\n` +
        `• ${ctx.prefix}song https://youtu.be/dQw4w9WgXcQ`
      );
    }

    await sock.sendMessage(ctx.from, { react: { text: '🔍', key: m.key } }).catch(() => {});

    try {
      const videoId = extractVideoId(query);
      let ytData = null;

      if (videoId) {
        ytData = {
          videoId,
          url: `https://www.youtube.com/watch?v=${videoId}`,
          title: 'YouTube Audio',
          author: 'YouTube',
          duration: 'N/A',
          thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`
        };
      } else {
        ytData = await searchYouTube(query);
        if (!ytData) {
          await sock.sendMessage(ctx.from, { react: { text: '❌', key: m.key } }).catch(() => {});
          return ctx.reply('❌ *No Results Found*\nTry searching with a different song name.');
        }
      }

      const apiInfo = await fetchApiInfo(ytData.url).catch(() => null);
      const title = apiInfo?.title || ytData.title;
      const author = apiInfo?.author || ytData.author;
      const duration = apiInfo?.duration || ytData.duration;
      const thumbnail = apiInfo?.thumbnail || ytData.thumbnail;

      const caption =
        `🎵 *SONG DOWNLOADER*\n` +
        `──────────────────\n` +
        `📌 *Title:* ${title}\n` +
        `👤 *Artist:* ${author}\n` +
        `⏱️ *Duration:* ${duration}\n` +
        `──────────────────\n` +
        `*Reply with a number:*\n\n` +
        `1️⃣ ➥ Audio\n` +
        `2️⃣ ➥ Document\n` +
        `3️⃣ ➥ Voice Note\n` +
        `──────────────────\n` +
        `_Reply directly to this message_`;

      let sent = null;
      if (thumbnail) {
        sent = await sock
          .sendMessage(ctx.from, { image: { url: thumbnail }, caption }, { quoted: m })
          .catch(() => null);
      }
      if (!sent) {
        sent = await sock.sendMessage(ctx.from, { text: caption }, { quoted: m });
      }

      if (sent?.key?.id) {
        const sessions = getSongSessions(ctx.inst);
        sessions.set(sent.key.id, {
          url: ytData.url,
          title,
          author,
          duration,
          thumbnail,
          directUrl: apiInfo?.directUrl || null,
          createdAt: Date.now()
        });
        if (sessions.size > MAX_SESSIONS) {
          sessions.delete(sessions.keys().next().value);
        }
      }

      await sock.sendMessage(ctx.from, { react: { text: '🎵', key: m.key } }).catch(() => {});
    } catch (e) {
      await sock.sendMessage(ctx.from, { react: { text: '❌', key: m.key } }).catch(() => {});
      await ctx.reply(`❌ *Search Error*\n${e?.message || 'Unable to process your request.'}`);
    }
  }
};

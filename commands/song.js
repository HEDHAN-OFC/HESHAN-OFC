const API_KEY = 'chama_api_9c55e3c6d014abbdf65054f9046a920b';
const API_ORIGIN = 'https://api.chamindu.site';
const YT_MP3_API = `${API_ORIGIN}/api/v1/youtube/mp3`;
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

async function fetchWithTimeout(url, opts = {}, ms = 25000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function searchYouTube(query) {
  const res = await fetchWithTimeout(
    `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`,
    {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9'
      }
    },
    15000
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

async function fetchOEmbed(ytUrl) {
  try {
    const res = await fetchWithTimeout(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(ytUrl)}&format=json`,
      {},
      10000
    );
    if (!res.ok) return null;
    return await res.json();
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

function findDownloadUrl(obj) {
  if (!obj || typeof obj !== 'object') return null;

  const directCandidates = [
    obj.download,
    obj.downloadUrl,
    obj.download_url,
    obj.dl_url,
    obj.url,
    obj.link,
    obj.data?.download,
    obj.data?.downloadUrl,
    obj.data?.download_url,
    obj.data?.dl_url,
    obj.data?.url,
    obj.data?.link,
    obj.result?.download,
    obj.result?.downloadUrl,
    obj.result?.download_url,
    obj.result?.dl_url,
    obj.result?.url,
    obj.result?.link
  ];

  for (const c of directCandidates) {
    const u = normalizeUrl(c);
    if (u && !/youtube\.com\/watch|youtu\.be\/|ytimg\.com|\.(jpg|jpeg|png|webp)(\?|$)/i.test(u)) {
      return u;
    }
  }

  const seen = new Set();
  let found = null;

  function walk(node) {
    if (!node || typeof node !== 'object' || seen.has(node) || found) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      const kl = k.toLowerCase();
      if (typeof v === 'string') {
        const u = normalizeUrl(v);
        if (!u) continue;
        if (
          /ytimg\.com|youtube\.com\/watch|youtu\.be\/|\.(jpg|jpeg|png|webp|gif|svg)(\?|$)/i.test(u) ||
          kl.includes('thumb') ||
          kl.includes('image') ||
          kl.includes('avatar')
        ) {
          continue;
        }
        if (
          kl.includes('download') ||
          kl.includes('mp3') ||
          kl.includes('audio') ||
          kl.includes('dl') ||
          kl.includes('url') ||
          kl.includes('link')
        ) {
          found = u;
          return;
        }
      } else if (v && typeof v === 'object') {
        walk(v);
      }
    }
  }

  walk(obj);
  return found;
}

async function fetchMp3Audio(ytUrl) {
  // 128kbps first for fast response, 320kbps fallback
  const qualities = ['128kbps', '320kbps'];
  let lastErr = 'API timed out or failed';

  for (const q of qualities) {
    const endpoint = `${YT_MP3_API}?url=${encodeURIComponent(ytUrl)}&quality=${encodeURIComponent(q)}&api_key=${encodeURIComponent(API_KEY)}`;
    try {
      const res = await fetchWithTimeout(
        endpoint,
        { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json, audio/*, */*' } },
        25000
      );
      const ct = (res.headers.get('content-type') || '').toLowerCase();

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        let errMsg = `API HTTP ${res.status}`;
        try {
          const j = JSON.parse(errText);
          errMsg = j?.error || j?.message || j?.msg || errMsg;
        } catch {}
        lastErr = errMsg;
        continue;
      }

      // Case 1: API returns raw audio stream directly
      if (ct.includes('audio/') || ct.includes('application/octet-stream')) {
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length) return { media: buf, mime: ct.includes('mp4') ? 'audio/mp4' : 'audio/mpeg' };
        lastErr = 'Empty audio stream';
        continue;
      }

      // Case 2: API returns JSON with download URL -> pass URL directly (fast) or buffer
      const json = await res.json().catch(() => null);
      const dlUrl = findDownloadUrl(json);
      if (!dlUrl) {
        lastErr = json?.error || json?.message || 'Download link not found';
        console.log('[song] API response:', JSON.stringify(json).slice(0, 400));
        continue;
      }

      const dlRes = await fetchWithTimeout(dlUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } }, 30000);
      if (!dlRes.ok) {
        lastErr = `Download HTTP ${dlRes.status}`;
        continue;
      }
      const dlCt = (dlRes.headers.get('content-type') || '').toLowerCase();
      const buf = Buffer.from(await dlRes.arrayBuffer());
      if (!buf.length) {
        lastErr = 'Empty audio file';
        continue;
      }

      return {
        media: buf,
        mime: dlCt.includes('mp4') || dlCt.includes('m4a') ? 'audio/mp4' : 'audio/mpeg'
      };
    } catch (err) {
      lastErr = err?.name === 'AbortError' ? 'API request timed out (server slow)' : (err?.message || 'Fetch error');
    }
  }

  throw new Error(lastErr);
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

      const { media, mime } = await fetchMp3Audio(session.url);
      const safeName = sanitizeFilename(session.title);

      if (txt === '1') {
        await sock.sendMessage(from, { audio: media, mimetype: mime, ptt: false }, { quoted: m });
      } else if (txt === '2') {
        await sock.sendMessage(
          from,
          {
            document: media,
            mimetype: mime,
            fileName: `${safeName}.mp3`,
            caption: `🎵 *${session.title}*\n👤 ${session.author}`
          },
          { quoted: m }
        );
      } else if (txt === '3') {
        await sock.sendMessage(from, { audio: media, mimetype: mime, ptt: true }, { quoted: m });
      }

      await sock.sendMessage(from, { react: { text: '✅', key: m.key } }).catch(() => {});
    } catch (e) {
      console.error(`[${inst.sessionId}] song reply error:`, e?.message || e);
      await sock.sendMessage(m.key.remoteJid, { react: { text: '❌', key: m.key } }).catch(() => {});
      await sock
        .sendMessage(
          m.key.remoteJid,
          { text: `❌ *Download Failed*\n${e?.message || 'Unable to fetch the audio stream.'}` },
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
        const ytUrl = `https://www.youtube.com/watch?v=${videoId}`;
        const meta = await fetchOEmbed(ytUrl);
        ytData = {
          videoId,
          url: ytUrl,
          title: meta?.title || 'YouTube Audio',
          author: meta?.author_name || 'YouTube',
          duration: 'N/A',
          thumbnail: meta?.thumbnail_url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`
        };
      } else {
        ytData = await searchYouTube(query);
        if (!ytData) {
          await sock.sendMessage(ctx.from, { react: { text: '❌', key: m.key } }).catch(() => {});
          return ctx.reply('❌ *No Results Found*\nTry searching with a different song name.');
        }
      }

      const caption =
        `🎵 *SONG DOWNLOADER*\n` +
        `──────────────────\n` +
        `📌 *Title:* ${ytData.title}\n` +
        `👤 *Artist:* ${ytData.author}\n` +
        `⏱️ *Duration:* ${ytData.duration}\n` +
        `──────────────────\n` +
        `*Reply with a number:*\n\n` +
        `1️⃣ ➥ Audio\n` +
        `2️⃣ ➥ Document\n` +
        `3️⃣ ➥ Voice Note\n` +
        `──────────────────\n` +
        `_Reply directly to this message_`;

      let sent = null;
      if (ytData.thumbnail) {
        sent = await sock
          .sendMessage(ctx.from, { image: { url: ytData.thumbnail }, caption }, { quoted: m })
          .catch(() => null);
      }
      if (!sent) {
        sent = await sock.sendMessage(ctx.from, { text: caption }, { quoted: m });
      }

      if (sent?.key?.id) {
        const sessions = getSongSessions(ctx.inst);
        sessions.set(sent.key.id, {
          url: ytData.url,
          title: ytData.title,
          author: ytData.author,
          duration: ytData.duration,
          thumbnail: ytData.thumbnail,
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

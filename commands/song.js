const API_KEY = 'chama_api_9c55e3c6d014abbdf65054f9046a920b';
const API_ORIGIN = 'https://api.chamindu.site';
const SESSION_TTL_MS = 15 * 60 * 1000;
const MAX_SESSIONS = 100;

const GLOBAL_SESSIONS = new Map();

function getSongSessions(inst) {
  if (!inst) return GLOBAL_SESSIONS;
  if (!inst._songSessions) inst._songSessions = new Map();
  return inst._songSessions;
}

function unwrapAll(raw) {
  let msg = raw;
  for (let i = 0; i < 6; i++) {
    if (!msg || typeof msg !== 'object') break;
    if (msg.deviceSentMessage?.message) msg = msg.deviceSentMessage.message;
    else if (msg.ephemeralMessage?.message) msg = msg.ephemeralMessage.message;
    else if (msg.viewOnceMessage?.message) msg = msg.viewOnceMessage.message;
    else if (msg.viewOnceMessageV2?.message) msg = msg.viewOnceMessageV2.message;
    else break;
  }
  return msg;
}

function extractVideoId(input) {
  const m = String(input || '').match(
    /(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/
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

async function fetchWithTimeout(url, opts = {}, ms = 30000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function extractYtInitialData(html) {
  const idx = html.indexOf('ytInitialData');
  if (idx === -1) return null;
  const start = html.indexOf('{', idx);
  if (start === -1) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
    } else {
      if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) {
          try { return JSON.parse(html.slice(start, i + 1)); } catch { return null; }
        }
      }
    }
  }
  return null;
}

async function searchYouTube(query) {
  try {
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
    const data = extractYtInitialData(html);
    if (!data) return null;

    const sections =
      data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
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
  } catch (e) {
    console.log('[song] search error:', e.message);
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

async function fetchMp3Audio(ytUrl) {
  const encodedUrl = encodeURIComponent(ytUrl);
  const encodedKey = encodeURIComponent(API_KEY);

  const endpoints = [
    `${API_ORIGIN}/api/v1/youtube/mp3?url=${encodedUrl}&quality=320kbps&api_key=${encodedKey}`,
    `${API_ORIGIN}/api/v1/youtube/mp3?url=${encodedUrl}&quality=128kbps&api_key=${encodedKey}`,
    `${API_ORIGIN}/api/v1/youtube/savetube/mp3?url=${encodedUrl}&api_key=${encodedKey}`
  ];

  let lastErr = 'Unable to fetch audio stream';

  for (const endpoint of endpoints) {
    try {
      const res = await fetchWithTimeout(
        endpoint,
        { headers: { Accept: 'application/json' } },
        30000
      );

      const rawText = await res.text().catch(() => '');
      let json = null;
      try {
        json = JSON.parse(rawText);
      } catch {}

      if (!res.ok) {
        const detail = json?.error || json?.message || json?.msg || rawText.slice(0, 150);
        lastErr = `API HTTP ${res.status}${detail ? ` — ${detail}` : ''}`;
        console.log('[song] API error:', lastErr);
        continue;
      }

      const dlUrl =
        json?.data?.download_url ||
        json?.data?.downloadUrl ||
        json?.data?.download ||
        json?.download_url ||
        json?.result?.download_url ||
        json?.url;

      if (!dlUrl) {
        lastErr = json?.error || json?.message || 'Download link not found';
        continue;
      }

      const dlRes = await fetchWithTimeout(
        dlUrl,
        { headers: { 'User-Agent': 'Mozilla/5.0' } },
        45000
      );

      if (!dlRes.ok) {
        lastErr = `CDN HTTP ${dlRes.status}`;
        continue;
      }

      const ct = (dlRes.headers.get('content-type') || '').toLowerCase();
      const buf = Buffer.from(await dlRes.arrayBuffer());
      if (!buf.length) {
        lastErr = 'Empty audio file';
        continue;
      }

      const isM4a =
        ct.includes('mp4') ||
        ct.includes('m4a') ||
        dlUrl.toLowerCase().includes('mime=audio%2fmp4') ||
        dlUrl.toLowerCase().includes('.m4a');

      return {
        buffer: buf,
        mime: isM4a ? 'audio/mp4' : 'audio/mpeg',
        ext: isM4a ? 'm4a' : 'mp3',
        title: json?.data?.title || null
      };
    } catch (e) {
      lastErr = e?.name === 'AbortError' ? 'API request timed out' : (e?.message || 'Fetch error');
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
      const session = sessions.get(stanzaId) || GLOBAL_SESSIONS.get(stanzaId);
      if (!session) return;

      if (Date.now() - session.createdAt > SESSION_TTL_MS) {
        sessions.delete(stanzaId);
        GLOBAL_SESSIONS.delete(stanzaId);
        return;
      }

      const from = m.key.remoteJid;
      await sock.sendMessage(from, { react: { text: '⬇️', key: m.key } }).catch(() => {});

      const { buffer, mime, ext, title } = await fetchMp3Audio(session.url);
      const finalTitle = title || session.title;
      const safeName = sanitizeFilename(finalTitle);

      if (txt === '1') {
        await sock.sendMessage(
          from,
          { audio: buffer, mimetype: mime, ptt: false },
          { quoted: m }
        );
      } else if (txt === '2') {
        await sock.sendMessage(
          from,
          {
            document: buffer,
            mimetype: mime,
            fileName: `${safeName}.${ext}`,
            caption: `🎵 *${finalTitle}*\n👤 ${session.author}`
          },
          { quoted: m }
        );
      } else if (txt === '3') {
        await sock.sendMessage(
          from,
          { audio: buffer, mimetype: mime, ptt: true },
          { quoted: m }
        );
      }

      await sock.sendMessage(from, { react: { text: '✅', key: m.key } }).catch(() => {});
    } catch (e) {
      console.error(`[${inst?.sessionId}] song reply error:`, e?.message || e);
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
        const data = {
          url: ytData.url,
          title: ytData.title,
          author: ytData.author,
          duration: ytData.duration,
          thumbnail: ytData.thumbnail,
          createdAt: Date.now()
        };
        sessions.set(sent.key.id, data);
        GLOBAL_SESSIONS.set(sent.key.id, data);
        if (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
      }

      await sock.sendMessage(ctx.from, { react: { text: '🎵', key: m.key } }).catch(() => {});
    } catch (e) {
      console.log('[song] run error:', e);
      await sock.sendMessage(ctx.from, { react: { text: '❌', key: m.key } }).catch(() => {});
      await ctx.reply(`❌ *Search Error*\n${e?.message || 'Unable to process your request.'}`);
    }
  }
};

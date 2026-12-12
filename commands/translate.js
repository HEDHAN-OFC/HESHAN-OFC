import axios from 'axios';

const FOOTER = '> *ᴩᴏᴡᴇᴇʀᴇᴅ ʙʏ ʜᴇꜱʜᴀɴ ᴏꜰᴄ*';

export default {
  name: 'tr',
  alias: ['translate', 'trans', 'sinhala'],
  desc: 'Translate text or a replied message into any language',

  run: async (sock, msg, ctx) => {
    const liveSock = ctx.inst?.sock || sock;
    const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
    const quotedText = quoted?.conversation || quoted?.extendedTextMessage?.text || '';

    let targetLang = 'si';
    let text = ctx.text.trim();

    if (/^[a-z]{2}(?:-[A-Z]{2})?(?:\s+|$)/i.test(text)) {
      const parts = text.split(/\s+/);
      targetLang = parts[0].toLowerCase();
      text = parts.slice(1).join(' ').trim();
    }

    if (!text) text = quotedText.trim();

    if (!text) {
      return liveSock.sendMessage(
        ctx.from,
        {
          text:
            `🌐 *TRANSLATOR*\n\n` +
            `Usage:\n` +
            `• *${ctx.prefix}tr si Hello how are you*\n` +
            `• *${ctx.prefix}tr en කොහොමද ඔයාට*\n` +
            `• Or reply to any message with *${ctx.prefix}tr si*\n\n` +
            `${FOOTER}`
        },
        { quoted: msg }
      );
    }

    await liveSock.sendMessage(ctx.from, { react: { text: '🌐', key: msg.key } }).catch(() => {});

    try {
      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(text.slice(0, 1500))}`;
      const { data } = await axios.get(url, { timeout: 12000 });
      const translated = Array.isArray(data?.[0]) ? data[0].map((x) => x?.[0] || '').join('') : '';

      if (!translated) throw new Error('Translation unavailable');

      await liveSock.sendMessage(
        ctx.from,
        {
          text:
            `🌐 *TRANSLATION (${targetLang.toUpperCase()})*\n` +
            `──────────────────\n` +
            `${translated}\n` +
            `──────────────────\n` +
            `${FOOTER}`
        },
        { quoted: msg }
      );
      await liveSock.sendMessage(ctx.from, { react: { text: '✅', key: msg.key } }).catch(() => {});
    } catch (e) {
      await liveSock.sendMessage(ctx.from, { text: `❌ Translate Error: ${e?.message || 'Failed'}\n\n${FOOTER}` }, { quoted: msg });
    }
  }
};

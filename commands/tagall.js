const FOOTER = '> *ᴩᴏᴡᴇᴇʀᴇᴅ ʙʏ ʜᴇꜱʜᴀɴ ᴏꜰᴄ*';

export default {
  name: 'tagall',
  alias: ['hidetag', 'everyone', 'mentionall'],
  desc: 'Tag all members in a group with a message',

  run: async (sock, msg, ctx) => {
    const liveSock = ctx.inst?.sock || sock;

    if (!ctx.from.endsWith('@g.us')) {
      return liveSock.sendMessage(
        ctx.from,
        { text: `⚠️ This command can only be used inside a WhatsApp Group.\n\n${FOOTER}` },
        { quoted: msg }
      );
    }

    try {
      const meta = await liveSock.groupMetadata(ctx.from);
      const participants = meta?.participants || [];
      const mentions = participants.map((p) => p.id).filter(Boolean);

      const quotedText =
        msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.conversation ||
        msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.extendedTextMessage?.text ||
        '';

      const body = ctx.text.trim() || quotedText || `📢 *Attention Everyone!* (${mentions.length} members)`;

      await liveSock.sendMessage(
        ctx.from,
        {
          text: `${body}\n\n${FOOTER}`,
          mentions
        },
        { quoted: msg }
      );
    } catch (e) {
      await liveSock.sendMessage(ctx.from, { text: `❌ TagAll Error: ${e?.message || 'Failed'}\n\n${FOOTER}` }, { quoted: msg });
    }
  }
};

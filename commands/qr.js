import QRCode from 'qrcode';

const FOOTER = '> *ᴩᴏᴡᴇᴇʀᴇᴅ ʙʏ ʜᴇꜱʜᴀɴ ᴏꜰᴄ*';

export default {
  name: 'qr',
  alias: ['qrcode', 'makeqr'],
  desc: 'Generate a QR code image from any text or link',

  run: async (sock, msg, ctx) => {
    const liveSock = ctx.inst?.sock || sock;
    const text = ctx.text.trim();

    if (!text) {
      return liveSock.sendMessage(
        ctx.from,
        { text: `📱 *QR CODE GENERATOR*\n\nUsage: *${ctx.prefix}qr <text or link>*\n\n${FOOTER}` },
        { quoted: msg }
      );
    }

    await liveSock.sendMessage(ctx.from, { react: { text: '📲', key: msg.key } }).catch(() => {});

    try {
      const buf = await QRCode.toBuffer(text.slice(0, 1000), {
        width: 512,
        margin: 2,
        color: { dark: '#000000', light: '#ffffff' }
      });

      await liveSock.sendMessage(
        ctx.from,
        {
          image: buf,
          caption: `📲 *QR Code Generated*\n📝 _${text.slice(0, 100)}_\n\n${FOOTER}`
        },
        { quoted: msg }
      );
      await liveSock.sendMessage(ctx.from, { react: { text: '✅', key: msg.key } }).catch(() => {});
    } catch (e) {
      await liveSock.sendMessage(ctx.from, { text: `❌ QR Error: ${e?.message || 'Failed'}\n\n${FOOTER}` }, { quoted: msg });
    }
  }
};

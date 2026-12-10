import { downloadMediaMessage } from 'baileys';
import sharp from 'sharp';

export default {
  name: 'sticker',
  alias: ['s'],
  desc: 'Image එකකට reply කරලා sticker හදන්න',
  run: async (sock, m, ctx) => {
    const q = m.message?.extendedTextMessage?.contextInfo?.quotedMessage;
    const target = q?.imageMessage ? { key: m.key, message: q } : m.message?.imageMessage ? m : null;
    if (!target) return ctx.reply(`📷 Image එකකට reply කරලා ${ctx.prefix}sticker කියන්න`);
    const buf = await downloadMediaMessage(target, 'buffer', {}, { reuploadRequest: sock.updateMediaMessage });
    const webp = await sharp(buf)
      .resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .webp({ quality: 80 }).toBuffer();
    await sock.sendMessage(ctx.from, { sticker: webp }, { quoted: m });
  }
};

import { downloadContentFromMessage } from 'baileys';

const SET_CMDS = new Set(['setdp', 'setpp', 'changedp']);

async function streamToBuffer(stream) {
  const chunks = [];
  for await (const c of stream) chunks.push(c);
  return Buffer.concat(chunks);
}

function unwrap(raw) {
  let msg = raw;
  for (let i = 0; i < 4; i++) {
    if (msg?.deviceSentMessage?.message) msg = msg.deviceSentMessage.message;
    else if (msg?.ephemeralMessage?.message) msg = msg.ephemeralMessage.message;
    else if (msg?.viewOnceMessage?.message) msg = msg.viewOnceMessage.message;
    else if (msg?.viewOnceMessageV2?.message) msg = msg.viewOnceMessageV2.message;
    else break;
  }
  return msg;
}

function getInvokedCmd(m, prefix) {
  const msg = unwrap(m.message);
  const text = (
    msg?.conversation ||
    msg?.extendedTextMessage?.text ||
    msg?.imageMessage?.caption ||
    msg?.videoMessage?.caption ||
    ''
  ).trim();
  const body = text.startsWith(prefix) ? text.slice(prefix.length).trim() : text;
  return String(body.split(/\s+/)[0] || '').toLowerCase();
}

export default {
  name: 'getdp',
  alias: ['dp', 'pp', 'getpp', 'setdp', 'setpp', 'changedp'],
  desc: 'WhatsApp DP එක ගන්න (.getdp) සහ Bot DP එක වෙනස් කරන්න (.setdp)',

  run: async (sock, m, ctx) => {
    const invoked = getInvokedCmd(m, ctx.prefix || '.');
    const msg = unwrap(m.message);

    // ================= 1) SET DP (.setdp) =================
    if (SET_CMDS.has(invoked)) {
      if (!ctx.isOwner) {
        return ctx.reply('❌ Owner ට විතරයි Bot DP එක වෙනස් කරන්න පුළුවන්.');
      }

      try {
        const quoted = unwrap(
          msg?.extendedTextMessage?.contextInfo?.quotedMessage ||
          msg?.imageMessage?.contextInfo?.quotedMessage
        );

        const imgMsg = msg?.imageMessage || quoted?.imageMessage;
        if (!imgMsg) {
          return ctx.reply(`⚠️ Photo එකකට reply කරලා *${ctx.prefix}setdp* ගහන්න (නැත්නම් photo එකේ caption එකට දාන්න).`);
        }

        await sock.sendMessage(ctx.from, { react: { text: '⏳', key: m.key } }).catch(() => {});

        const stream = await downloadContentFromMessage(imgMsg, 'image');
        const buf = await streamToBuffer(stream);

        const botNum = sock?.user?.id ? sock.user.id.split('@')[0].split(':')[0] : '';
        if (!botNum) throw new Error('Bot JID not found');

        await sock.updateProfilePicture(`${botNum}@s.whatsapp.net`, buf);

        await sock.sendMessage(ctx.from, { react: { text: '✅', key: m.key } }).catch(() => {});
        return ctx.reply('✅ Bot Profile Picture (DP) එක සාර්ථකව වෙනස් කළා!');
      } catch (e) {
        await sock.sendMessage(ctx.from, { react: { text: '❌', key: m.key } }).catch(() => {});
        return ctx.reply(`❌ DP වෙනස් කරන්න බැරි වුණා: ${e?.message || 'Error'}`);
      }
    }

    // ================= 2) GET DP (.getdp) =================
    try {
      const ctxInfo =
        msg?.extendedTextMessage?.contextInfo ||
        msg?.imageMessage?.contextInfo ||
        msg?.videoMessage?.contextInfo;

      let targetJid = ctx.from;
      const rawArg = ctx.args.join('').replace(/\D/g, '');

      if (rawArg.length >= 9) {
        const num = rawArg.startsWith('0') && rawArg.length === 10
          ? `94${rawArg.slice(1)}`
          : rawArg;
        targetJid = `${num}@s.whatsapp.net`;
      } else if (ctxInfo?.mentionedJid?.length) {
        targetJid = ctxInfo.mentionedJid[0];
      } else if (ctxInfo?.participant) {
        targetJid = ctxInfo.participant;
      }

      await sock.sendMessage(ctx.from, { react: { text: '⏳', key: m.key } }).catch(() => {});

      let ppUrl = null;
      try {
        ppUrl = await sock.profilePictureUrl(targetJid, 'image');
      } catch {
        ppUrl = await sock.profilePictureUrl(targetJid, 'preview').catch(() => null);
      }

      if (!ppUrl) {
        await sock.sendMessage(ctx.from, { react: { text: '❌', key: m.key } }).catch(() => {});
        return ctx.reply('❌ DP එක ගන්න බැහැ (DP එකක් නැහැ හෝ Privacy දාලා තියෙන්නේ).');
      }

      const label = targetJid.endsWith('@g.us')
        ? 'Group Profile Picture'
        : `+${targetJid.split('@')[0].split(':')[0]}`;

      await sock.sendMessage(
        ctx.from,
        {
          image: { url: ppUrl },
          caption: `🖼️ *DP Fetched*\n👤 ${label}`
        },
        { quoted: m }
      );

      await sock.sendMessage(ctx.from, { react: { text: '✅', key: m.key } }).catch(() => {});
    } catch (e) {
      await sock.sendMessage(ctx.from, { react: { text: '❌', key: m.key } }).catch(() => {});
      await ctx.reply(`❌ DP ගන්න බැරි වුණා: ${e?.message || 'Error'}`);
    }
  }
};

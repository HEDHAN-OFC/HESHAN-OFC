const FOOTER = '> *ᴩᴏᴡᴇᴇʀᴇᴅ ʙʏ ʜᴇꜱʜᴀɴ ᴏꜰᴄ*';

function getLiveSock(inst, fallbackSock) {
  return inst?.sock || fallbackSock;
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

function normalizePhone(raw) {
  let num = String(raw || '').replace(/\D/g, '');
  if (!num) return '';
  if (num.startsWith('0') && num.length === 10) {
    num = `94${num.slice(1)}`;
  }
  return num.length >= 9 && num.length <= 15 ? num : '';
}

async function resolveJidAndLid(sock, rawIdentifier) {
  const clean = String(rawIdentifier || '').trim();
  if (!clean) return { jid: 'N/A', lid: 'N/A', number: 'N/A' };

  if (clean.endsWith('@g.us')) {
    return { jid: clean, lid: 'N/A (Group Chat)', number: clean.split('@')[0] };
  }

  let jid = 'N/A';
  let lid = 'N/A';
  let number = 'N/A';

  if (clean.endsWith('@lid')) {
    lid = `${clean.split('@')[0].split(':')[0]}@lid`;
  } else if (clean.endsWith('@s.whatsapp.net')) {
    number = clean.split('@')[0].split(':')[0].replace(/\D/g, '');
    jid = `${number}@s.whatsapp.net`;
  } else {
    const num = normalizePhone(clean);
    if (num) {
      number = num;
      jid = `${num}@s.whatsapp.net`;
    }
  }

  // Try resolving both JID and LID via Baileys onWhatsApp / signalRepository
  try {
    if (number !== 'N/A' && typeof sock?.onWhatsApp === 'function') {
      const [res] = await sock.onWhatsApp(number);
      if (res?.jid) jid = res.jid;
      if (res?.lid) lid = res.lid;
    }
  } catch {}

  try {
    const lidMapping = sock?.signalRepository?.lidMapping;
    if (lidMapping) {
      if (jid !== 'N/A' && lid === 'N/A' && typeof lidMapping.getLIDForPN === 'function') {
        const foundLid = await lidMapping.getLIDForPN(jid);
        if (foundLid) lid = foundLid.includes('@') ? foundLid : `${foundLid}@lid`;
      } else if (lid !== 'N/A' && jid === 'N/A' && typeof lidMapping.getPNForLID === 'function') {
        const foundPn = await lidMapping.getPNForLID(lid);
        if (foundPn) {
          jid = foundPn.includes('@') ? foundPn : `${foundPn}@s.whatsapp.net`;
          number = jid.split('@')[0].split(':')[0];
        }
      }
    }
  } catch {}

  return { jid, lid, number };
}

export default {
  name: 'jid',
  alias: ['lid', 'id', 'getjid', 'getlid'],
  desc: 'Get WhatsApp JID and LID for a chat, replied user, mention, or phone number',

  run: async (sock, msg, ctx) => {
    const liveSock = getLiveSock(ctx.inst, sock);
    const unwrapped = unwrap(msg.message);
    const ctxInfo =
      unwrapped?.extendedTextMessage?.contextInfo ||
      unwrapped?.imageMessage?.contextInfo ||
      unwrapped?.videoMessage?.contextInfo;

    const rawArg = ctx.args.join('').trim();
    const mentioned = ctxInfo?.mentionedJid?.[0];
    const quotedSender = ctxInfo?.participant;

    await liveSock.sendMessage(ctx.from, { react: { text: '🆔', key: msg.key } }).catch(() => {});

    let targetInput = ctx.from;
    let targetTitle = ctx.from.endsWith('@g.us') ? 'Current Group' : 'Current Chat';

    if (rawArg) {
      if (rawArg.includes('@')) {
        targetInput = rawArg;
      } else {
        const phone = normalizePhone(rawArg);
        if (phone) targetInput = `${phone}@s.whatsapp.net`;
      }
      targetTitle = 'Target User';
    } else if (mentioned) {
      targetInput = mentioned;
      targetTitle = 'Mentioned User';
    } else if (quotedSender) {
      targetInput = quotedSender;
      targetTitle = 'Replied User';
    }

    const target = await resolveJidAndLid(liveSock, targetInput);
    const senderRaw = msg.key.participantAlt || msg.key.participant || msg.key.remoteJidAlt || ctx.from;
    const senderInfo = await resolveJidAndLid(liveSock, senderRaw);

    const botJidRaw = liveSock?.user?.id
      ? `${String(liveSock.user.id).split('@')[0].split(':')[0]}@s.whatsapp.net`
      : '';
    const botLidRaw = liveSock?.user?.lid
      ? `${String(liveSock.user.lid).split('@')[0].split(':')[0]}@lid`
      : '';
    const botInfo = await resolveJidAndLid(liveSock, botJidRaw || botLidRaw);
    if (botLidRaw && botInfo.lid === 'N/A') botInfo.lid = botLidRaw;

    const lines = [
      `🆔 *WHATSAPP JID & LID INFO*`,
      `──────────────────`,
      `📌 *${targetTitle}*`,
      `• *JID :* \`${target.jid}\``,
      `• *LID :* \`${target.lid}\``
    ];

    if (target.number !== 'N/A' && !target.jid.endsWith('@g.us')) {
      lines.push(`• *Num :* +${target.number}`);
    }

    if (target.jid !== senderInfo.jid) {
      lines.push(
        ``,
        `👤 *Your Info*`,
        `• *JID :* \`${senderInfo.jid}\``,
        `• *LID :* \`${senderInfo.lid}\``
      );
    }

    lines.push(
      ``,
      `🤖 *Bot Info*`,
      `• *JID :* \`${botInfo.jid}\``,
      `• *LID :* \`${botInfo.lid}\``,
      `──────────────────`,
      `${FOOTER}`
    );

    await liveSock.sendMessage(
      ctx.from,
      { text: lines.join('\n') },
      { quoted: msg }
    );
  }
};

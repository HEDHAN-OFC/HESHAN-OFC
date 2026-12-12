import sharp from 'sharp';
import { delay } from 'baileys';

const FOOTER = '> *ᴩᴏᴡᴇᴇʀᴇᴅ ʙʏ ʜᴇꜱʜᴀɴ ᴏꜰᴄ*';

// Live message-editing emoji animations
const emojiAnimations = {
  lol: ['😀', '😃', '😄', '😁', '😆', '😅', '🤣', '😂'],
  sad: ['🥺', '🥹', '😢', '😥', '😓', '😞', '😭'],
  cry: ['🥹', '😢', '😭', '🌊😭', '💔😭'],
  happy: ['🙂', '😊', '🤭', '🤗', '🤪', '😜', '😁', '🥳'],
  hate: ['😏', '👎', '😒', '😠', '😤', '😡', '🤬'],
  angry: ['😐', '😑', '😒', '😠', '😡', '🤬', '💥🤬'],
  night: ['🌑', '🌒', '🌓', '🌔', '🌕', '🌖', '🌗', '🌘', '🌑', '🌚✨'],
  nigth: ['🌑', '🌒', '🌓', '🌔', '🌕', '🌖', '🌗', '🌘', '🌑', '🌚✨'],
  moon: ['🌑', '🌒', '🌓', '🌔', '🌕', '🌝✨ *Good Night Sweetheart...* 🌙💤'],
  warning: ['⚫', '🟤', '🟣', '🟢', '🟡', '🟠', '🔴', '📛', '⚠️ *DANGER!* ⚠️'],
  heart: ['❤️', '🩷', '🧡', '💛', '💚', '💙', '🩵', '💜', '🤎', '🖤', '💖✨'],
  kiss: ['😘', '😗', '😙', '😚', '💋', '💋❤️ *Mwahhh...!* 😘💖'],
  hug: ['🥺👉👈', '🚶‍♂️   🚶‍♀️', '🚶‍♂️ 🚶‍♀️', '🫂💖 *Warmest Hug For You!* 🧸✨'],
  rose: ['🌱', '🌿', '🌷', '🌹', '💐', '🌹✨ *A Special Rose For You!* 💖'],
  fire: ['🕯️', '🔥', '🔥🔥', '🔥🔥🔥', '💥🔥 *LIT!* 🔥💥'],
  party: ['🎈', '🎊', '🎉', '🥳', '🍾🥂', '🎉🥳 *CELEBRATION TIME!* 🎊✨'],
  cool: ['🙂', '😏', '😎', '🕶️✨', '🔥😎 *TOO COOL!* 😎🔥'],
  hack: [
    '💻 *Connecting to heart server...*',
    '📡 *Bypassing firewall [40%]...*',
    '🔓 *Accessing secret feelings [85%]...*',
    '💖 *100% Hacked! Result: I Love You Forever!* 💍✨'
  ],
  love: [
    '🤍',
    '🤍 ➔ 💖',
    '💖 ➔ 💕',
    '💕 ➔ 💓',
    '💓 ➔ 💗',
    '💗 ➔ 💘',
    '💘 ➔ 💝',
    '💝 ➔ 💍✨',
    '🥺👉👈 *I Love You So Much My Love...* 🌸❤️'
  ]
};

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

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// Generates a custom romantic Love Card PNG with the target name & glowing heart logo
async function generateLoveCardImage(targetName, score) {
  const safeTitle = escapeXml(targetName.slice(0, 22).toUpperCase());
  const svg = `
  <svg width="900" height="520" viewBox="0 0 900 520" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#090408"/>
        <stop offset="50%" stop-color="#1f0713"/>
        <stop offset="100%" stop-color="#0b050a"/>
      </linearGradient>
      <radialGradient id="glow" cx="50%" cy="42%" r="45%">
        <stop offset="0%" stop-color="#fb7185" stop-opacity="0.38"/>
        <stop offset="60%" stop-color="#e11d48" stop-opacity="0.12"/>
        <stop offset="100%" stop-color="#000000" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="heartGrad" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#ff4d6d"/>
        <stop offset="50%" stop-color="#e11d48"/>
        <stop offset="100%" stop-color="#9f1239"/>
      </linearGradient>
      <linearGradient id="goldBorder" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#fda4af" stop-opacity="0.2"/>
        <stop offset="50%" stop-color="#fb7185" stop-opacity="0.85"/>
        <stop offset="100%" stop-color="#fda4af" stop-opacity="0.2"/>
      </linearGradient>
    </defs>

    <!-- Background -->
    <rect width="900" height="520" rx="28" fill="url(#bg)"/>
    <rect width="900" height="520" rx="28" fill="url(#glow)"/>

    <!-- Outer Decorative Frame -->
    <rect x="20" y="20" width="860" height="480" rx="22" fill="none" stroke="url(#goldBorder)" stroke-width="2"/>
    <rect x="32" y="32" width="836" height="456" rx="16" fill="none" stroke="#ffffff" stroke-opacity="0.06" stroke-width="1"/>

    <!-- Subtle Floating Sparkles -->
    <circle cx="140" cy="110" r="3" fill="#fda4af" opacity="0.6"/>
    <circle cx="760" cy="125" r="4" fill="#fb7185" opacity="0.5"/>
    <circle cx="185" cy="390" r="2.5" fill="#fecdd3" opacity="0.5"/>
    <circle cx="720" cy="380" r="3.5" fill="#fda4af" opacity="0.6"/>
    <circle cx="290" cy="95" r="2" fill="#ffffff" opacity="0.4"/>
    <circle cx="620" cy="95" r="2" fill="#ffffff" opacity="0.4"/>

    <!-- Top Subtitle -->
    <text x="450" y="78" text-anchor="middle" fill="#fda4af" font-family="sans-serif" font-size="16" font-weight="700" letter-spacing="6">
      MY HEART BELONGS TO YOU
    </text>

    <!-- Center Glowing Love Logo (Double Heart Emblem) -->
    <g transform="translate(450, 178)">
      <circle cx="0" cy="0" r="68" fill="#e11d48" fill-opacity="0.14" stroke="#fb7185" stroke-opacity="0.35" stroke-width="1.5"/>
      <path d="M0 36 C-42 8 -58 -16 -38 -36 C-24 -50 -6 -42 0 -26 C6 -42 24 -50 38 -36 C58 -16 42 8 0 36 Z" fill="url(#heartGrad)"/>
      <path d="M0 24 C-26 6 -36 -10 -24 -22 C-15 -31 -4 -26 0 -16 C4 -26 15 -31 24 -22 C36 -10 26 6 0 24 Z" fill="#ffe4e6" fill-opacity="0.25"/>
    </g>

    <!-- Target Name -->
    <text x="450" y="312" text-anchor="middle" fill="#ffffff" font-family="sans-serif" font-size="48" font-weight="800" letter-spacing="3">
      ${safeTitle}
    </text>

    <!-- Divider Line -->
    <line x1="250" y1="338" x2="650" y2="338" stroke="url(#goldBorder)" stroke-width="2"/>

    <!-- Love Match Pill -->
    <rect x="315" y="362" width="270" height="44" rx="22" fill="#e11d48" fill-opacity="0.22" stroke="#fb7185" stroke-width="1.5"/>
    <text x="450" y="390" text-anchor="middle" fill="#fecdd3" font-family="sans-serif" font-size="18" font-weight="700" letter-spacing="1.5">
      SOULMATE MATCH : ${score}%
    </text>

    <!-- Footer Signature -->
    <text x="450" y="458" text-anchor="middle" fill="#9ca3af" font-family="sans-serif" font-size="14" font-weight="600" letter-spacing="3">
      FOREVER &amp; ALWAYS • HESHAN OFC
    </text>
  </svg>`;

  return await sharp(Buffer.from(svg)).png().toBuffer();
}

export default {
  name: 'love',
  alias: [
    'adare',
    'lol',
    'sad',
    'cry',
    'happy',
    'hate',
    'angry',
    'night',
    'nigth',
    'moon',
    'warning',
    'heart',
    'kiss',
    'hug',
    'rose',
    'fire',
    'party',
    'cool',
    'hack'
  ],
  desc: 'Romantic custom Love Card with name/mention & live emoji editing animations',

  run: async (sock, msg, ctx) => {
    const liveSock = getLiveSock(ctx.inst, sock);
    const unwrapped = unwrap(msg.message);

    const rawText = (
      unwrapped?.conversation ||
      unwrapped?.extendedTextMessage?.text ||
      unwrapped?.imageMessage?.caption ||
      unwrapped?.videoMessage?.caption ||
      ''
    ).trim();

    const prefix = ctx.prefix || '.';
    const body = rawText.startsWith(prefix) ? rawText.slice(prefix.length).trim() : rawText;
    const cmd = String(body.split(/\s+/)[0] || 'love').toLowerCase();

    const ctxInfo =
      unwrapped?.extendedTextMessage?.contextInfo ||
      unwrapped?.imageMessage?.contextInfo ||
      unwrapped?.videoMessage?.contextInfo;

    const mentionedJid = ctxInfo?.mentionedJid?.[0] || null;
    const quotedSender = ctxInfo?.participant || null;
    const targetJid = mentionedJid || quotedSender || null;

    // Clean typed name (remove @number tag if user mentioned someone)
    let inputName = ctx.args.join(' ').replace(/@\d+/g, '').trim();

    // ── 1) .love / .adare with Name, @Mention, or Reply ──
    if ((cmd === 'love' || cmd === 'adare') && (inputName || targetJid)) {
      await liveSock.sendMessage(ctx.from, { react: { text: '💖', key: msg.key } }).catch(() => {});

      const targetNum = targetJid ? targetJid.split('@')[0].split(':')[0] : '';
      const displayName = inputName || (targetNum ? `+${targetNum}` : 'My Love');
      const mentionTag = targetJid ? `@${targetNum}` : `*${displayName}*`;
      const mentions = targetJid ? [targetJid] : [];

      const nameQuotes = [
        `මගේ මුළු ලෝකෙම ලස්සන වුණේ ඔයා මගේ ජීවිතේට ආපු දවසේ ඉඳන් ${mentionTag}... ඔයා තමයි මට ලැබුණු වටිනාම වස්තුව! 🥺💍`,
        `කෝටි ගාණක් මිනිස්සු ඉන්න මේ ලෝකේ මගේ ඇස් දෙක හැමදාම හොයන්නේ ඔයාව විතරයි මගේ ${mentionTag}... ගොඩාක් ආදරෙයි පැටියෝ! 🌸💖`,
        `ඔයාගේ එක හිනාවකින් මගේ දවසම සතුටින් පිරෙනවා ${mentionTag}... මගේ හුස්ම තියෙනකල්ම මම ඔයාව රැකගන්නවා මැණික. 🧸🤍`,
        `හැමදාම රෑට හඳ දිහා බලද්දි මට මතක් වෙන්නේ ඔයාගේ ආදරණීය මූණ ${mentionTag}... You are my today and all of my tomorrows! 🧚‍♀️✨`,
        `වචන වලට පෙරළන්න බැරි තරම් ලොකු ආදරයක් මගේ හිතේ ඔයා වෙනුවෙන් තියෙනවා ${mentionTag}... හැම භවයකදීම මට ඔයාවම ඕන! 🔒❤️`
      ];

      const selectedQuote = nameQuotes[Math.floor(Math.random() * nameQuotes.length)];
      const compatibilityScore = Math.floor(Math.random() * 5) + 96; // 96% - 100%

      const loveCardCaption =
        `🌸 ｡ﾟ•┈୨ *MY HEART BELONGS TO YOU* ୧┈•ﾟ｡ 🐾\n` +
        `━━━━━━━━━━━━━━━━━━━━━\n\n` +
        `  👑 *To My Princess:* ${mentionTag} 💍\n` +
        `  📊 *Love Compatibility:* \`${compatibilityScore}%\` 💖\n\n` +
        `━━━━━━━━━━━━━━━━━━━━━\n\n` +
        `“ ${selectedQuote} ”\n\n` +
        `━━━━━━━━━━━━━━━━━━━━━\n` +
        `  🤍 *Status:* Deeply In Love With You\n` +
        `  🔒 *My Promise:* Forever & Always by your side\n` +
        `  ✨ *Soulmate:* You & Me Together\n` +
        `━━━━━━━━━━━━━━━━━━━━━\n` +
        `${FOOTER}`;

      try {
        const cardImgBuffer = await generateLoveCardImage(displayName, compatibilityScore);
        return await liveSock.sendMessage(
          ctx.from,
          {
            image: cardImgBuffer,
            caption: loveCardCaption,
            mentions
          },
          { quoted: msg }
        );
      } catch {
        return await liveSock.sendMessage(
          ctx.from,
          { text: loveCardCaption, mentions },
          { quoted: msg }
        );
      }
    }

    // ── 2) Live Emoji Editing Animations (.love, .lol, .heart, .kiss, .hug, .rose, etc.) ──
    const frames = emojiAnimations[cmd] || emojiAnimations.love;

    try {
      const sentMsg = await liveSock.sendMessage(
        ctx.from,
        { text: frames[0] },
        { quoted: msg }
      );

      if (!sentMsg?.key) return;

      for (let i = 1; i < frames.length; i++) {
        await delay(550);
        await liveSock.sendMessage(ctx.from, {
          text: frames[i],
          edit: sentMsg.key
        }).catch(() => {});
      }
    } catch (err) {
      console.error('[EMOJI ANIMATION ERROR]:', err?.message || err);
    }
  }
};

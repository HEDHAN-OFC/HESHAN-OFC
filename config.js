// ============ CONFIG ============
export default {
  // හැම bot instance එකකටම එකම MongoDB URI එක දෙන්න පුළුවන් (sessionId මගින් වෙන් වෙනවා)
  MONGODB_URI:
    process.env.MONGODB_URI ||
    'mongodb+srv://liyanagekumudu456_db_user:rWVkL37RymhluUJp@cluster0.4umy1ld.mongodb.net/wabot?retryWrites=true&w=majority',

  PORT: process.env.PORT || 3000,

  // Connecting message එකේ යන web link එක
  WEB_URL: process.env.WEB_URL || 'https://hesh-ofc-ue1g.onrender.com',

  // ⚠️ වෙන වෙනම deploy කරන හැම bot කෙනෙකුටම වෙනස් SESSION_ID එකක් දෙන්න
  SESSION_ID: process.env.SESSION_ID || 'heshan-ofc-main',

  // QR වෙනුවට auto pairing code ඕන නම් number එක (94771234567)
  PAIR_NUMBER: process.env.PAIR_NUMBER || '94705836838',

  // Owner numbers (country code එක්ක, + නැතුව, comma වලින් වෙන් කරන්න)
  OWNER: (process.env.OWNER || '94705836838')
    .split(',')
    .map((x) => x.replace(/\D/g, ''))
    .filter(Boolean),

  // Web panel එකෙන් වෙනස් කරන්න පුළුවන් default settings
  DEFAULTS: {
    botName: 'HESHAN OFC',
    prefix: '.',
    mode: 'public', // public | private
    autoRead: false
  }
};

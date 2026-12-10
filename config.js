// ============ CONFIG ============
export default {
  MONGODB_URI:
    process.env.MONGODB_URI ||
    'mongodb+srv://liyanagekumudu456_db_user:rWVkL37RymhluUJp@cluster0.4umy1ld.mongodb.net/wabot?retryWrites=true&w=majority',

  PORT: process.env.PORT || 3000,

  WEB_URL: process.env.WEB_URL || 'https://hesh-ofc-ue1g.onrender.com',

  SESSION_ID: process.env.SESSION_ID || 'heshan-ofc-main',

  // Auto pairing rate-overlimit වළක්වන්න මේක හිස්ව තියන්න (web එකෙන් manually link කරන්න)
  PAIR_NUMBER: process.env.PAIR_NUMBER || '',

  OWNER: (process.env.OWNER || '94705836838')
    .split(',')
    .map((x) => x.replace(/\D/g, ''))
    .filter(Boolean),

  DEFAULTS: {
    botName: 'HESHAN OFC',
    prefix: '.',
    mode: 'public',
    autoRead: false
  }
};

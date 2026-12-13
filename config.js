// ============ CONFIG ============
const env = process.env;
const int = (v, d) => (Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : d);

export default {
  MONGODB_URI:
    env.MONGODB_URI ||
    'mongodb+srv://liyanagekumudu456_db_user:rWVkL37RymhluUJp@cluster0.4umy1ld.mongodb.net/wabot?retryWrites=true&w=majority',

  PORT: int(env.PORT, 3000),
  WEB_URL: env.WEB_URL || 'https://hesh-ofc-ue1g.onrender.com',
  SESSION_ID: env.SESSION_ID || 'heshan-ofc-main',

  // Leave empty and link from the web page (avoids WhatsApp rate-overlimit)
  PAIR_NUMBER: env.PAIR_NUMBER || '',

  OWNER: (env.OWNER || '94705836838')
    .split(',')
    .map((x) => x.replace(/\D/g, ''))
    .filter(Boolean),

  // ---- performance & safety knobs ----
  COOLDOWN_MS: int(env.COOLDOWN_MS, 1200),          // per-user command cooldown (owner exempt)
  MAX_SESSIONS: int(env.MAX_SESSIONS, 25),          // max simultaneous bot sessions
  UNLINKED_TTL_MS: int(env.UNLINKED_TTL_MIN, 15) * 60_000, // drop never-linked pairing sessions after this

  DEFAULTS: {
    botName: 'HESHAN OFC',
    prefix: '.',
    mode: 'public',
    autoRead: false
  }
};

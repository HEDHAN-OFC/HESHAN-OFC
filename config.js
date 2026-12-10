// ============ CONFIG ============
// MongoDB URL එක මෙතන දාන්න (හෝ MONGODB_URI environment variable එකක් ලෙස)
export default {
  MONGODB_URI: process.env.MONGODB_URI || 'mongodb+srv://USER:PASS@cluster.mongodb.net/wabot',

  PORT: process.env.PORT || 3000,

  // Connecting message එකේ යන web link එක (host කළාම ඔයාගේ domain එක දාන්න)
  WEB_URL: process.env.WEB_URL || '',

  // Session එක DB එකේ save වෙන නම
  SESSION_ID: process.env.SESSION_ID || 'main',

  // QR වෙනුවට Pairing Code එකෙන් link කරන්න ඕන නම් ඔයාගේ number එක (94771234567 වගේ)
  PAIR_NUMBER: process.env.PAIR_NUMBER || '',

  // Owner numbers (country code එක්ක, + නැතුව)
  OWNER: (process.env.OWNER || '94771234567').split(','),

  // Web එකෙන් වෙනස් කරන්න පුළුවන් default settings
  DEFAULTS: {
    botName: 'My WA Bot',
    prefix: '.',
    mode: 'public',   // public | private
    autoRead: false
  }
};

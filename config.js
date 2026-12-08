// ============ මෙතන ඔයාගේ දේවල් දාන්න ============
module.exports = {
  // MongoDB URL එක මෙතනට දාන්න (නැත්නම් Heroku/Render env එකේ MONGODB_URL විදිහට)
  MONGODB_URL: process.env.MONGODB_URL || 'mongodb+srv://liyanagekumudu456_db_user:rWVkL37RymhluUJp@cluster0.4umy1ld.mongodb.net/whatsapp-bot?retryWrites=true&w=majority',

  PORT: process.env.PORT || 3000,
  MAX_BOTS: 1000,                       // උපරිම bot ගණන
  BOT_NAME: 'HESHAN-MD',

  // Developer access (බොට්ලා සියල්ලේම dev commands + web admin panel)
  DEVELOPERS: ['94719845166'],          // ඔයාගේ නම්බර් (+ නැතුව)
  ADMIN_KEY: process.env.ADMIN_KEY || 'HeshanAdmin@2026', // web එකේ Developer panel එකට (කැමති රහස් පදයකට මාරු කරගන්න)

  // Web site URL (welcome message එකේ පෙන්නන්න)
  PUBLIC_URL: process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL ||
    (process.env.HEROKU_APP_NAME ? `https://${process.env.HEROKU_APP_NAME}.herokuapp.com` : ''),

  // API ලින්ක් (පස්සේ දාන්න). {q} කියන තැනට user ගේ text එක වැටෙනවා
  APIS: {
    AI: '',       // උදා: https://api.example.com/ai?q={q}
    WEATHER: '',  // උදා: https://api.example.com/weather?city={q}
    NEWS: ''      // උදා: https://api.example.com/news
  },

  // Status reply කරද්දී මේ වචන තිබුණොත් status එක save වෙනවා
  STATUS_SAVE_KEYWORDS: [
    'oni', 'ona', 'onii', 'ඕනි', 'ඕනේ', 'ඕන',
    'ewanna', 'evanna', 'ewana', 'එවන්න', 'එව',
    'denna', 'dnna', 'දෙන්න', 'දෙන්',
    'danna', 'dannako', 'දාන්න', 'දාපන්',
    'send', 'save', 'sv', 'ek denna', 'eka denna', 'එක දෙන්න', 'mekath', 'මේකත්'
  ],

  // අලුත් bot එකකට default settings (web/WhatsApp වලින් වෙනස් කරන්න පුලුවන්)
  DEFAULT_SETTINGS: {
    botName: 'HESHAN-MD',
    prefix: '.',
    mode: 'private',            // private = owner විතරයි, public = හැමෝටම
    antidelete: true,
    antideleteMode: 'inbox',    // inbox = owner ට, chat = ඒ chat එකේම
    antiviewonce: true,
    statusSeen: true,
    statusReact: true,
    statusEmojis: ['❤️', '🔥', '😍', '👏', '💯', '😎'],
    statusSave: false,          // හැම status එකම auto save
    statusSaveKeywords: [],     // හිස් නම් ඉහත STATUS_SAVE_KEYWORDS පාවිච්චි වෙනවා
    alwaysOnline: false,
    autoRead: false,
    autoTyping: false
  }
};

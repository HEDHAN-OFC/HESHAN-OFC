const mongoose = require('mongoose');
const config = require('../config');

const BotSchema = new mongoose.Schema(
  {
    number: { type: String, unique: true, index: true },
    salt: String,
    hash: String,
    paired: { type: Boolean, default: false },
    pendingPw: String, // connect message යවනකම් විතරක් තියෙනවා
    settings: { type: Object, default: {} },
    createdAt: { type: Date, default: Date.now },
  },
  { minimize: false }
);

const Bot = mongoose.models.Bot || mongoose.model('Bot', BotSchema);

async function connect() {
  if (!config.MONGODB_URL || config.MONGODB_URL.includes('USER:PASS')) {
    throw new Error('config.js හෝ Environment Variables වල MONGODB_URL නිවැරදිව දාන්න!');
  }

  await mongoose.connect(config.MONGODB_URL, {
    serverSelectionTimeoutMS: 10000,
  });

  console.log('✅ MongoDB connected');
}

module.exports = { connect, Bot, mongoose };

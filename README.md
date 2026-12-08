# Multi Device WhatsApp Bot

## ෆයිල් ව්‍යුහය
- `config.js` – MongoDB URL, developers, API links, default settings
- `index.js` – Express server + web API
- `lib/botManager.js` – bots 1000ක් දක්වා manage කරන තැන, pairing
- `lib/mongoAuth.js` – session MongoDB එකේ save වෙන තැන
- `lib/antidelete.js`, `lib/antiviewonce.js`, `lib/status.js` – features
- `lib/commands.js` – commands (+ API commands, dev commands)
- `lib/handler.js` – message handler
- `public/index.html` (landing + dashboard + developer panel), `public/pair.html`

## Run
```
npm install
node index.js
```
## Deploy
**Render:** GitHub එකට push → New Web Service → Env: `MONGODB_URL`, `ADMIN_KEY`, (optional) `PUBLIC_URL`
**Heroku:** push → Config Vars: `MONGODB_URL`, `ADMIN_KEY` → deploy (Procfile ඇත)

⚠️ Free plan sleep වෙනවා → UptimeRobot වලින් site URL එක 5min වරක් ping කරන්න (bots online තියන්න).

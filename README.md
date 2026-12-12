# HESHAN OFC — WhatsApp Multi-Session Bot (v3)

Baileys v7 · Node ≥ 20 · MongoDB · Express web panel

## Quick start
1. `cp .env.example .env` → set `MONGODB_URI` and `OWNER` (**secrets live in env only, never in code**)
2. `npm install`
3. `npm start` → open `http://localhost:3000` → **Pair Device** (QR or code)
4. `npm test` → unit tests (calculator, command loader, group commands with a fake socket)

## Structure
```
index.js            core: sessions, message pipeline, web server, housekeeping
auth.js             MongoDB auth state (batched reads / bulk writes) + settings
config.js           env-driven config
lib/utils.js        shared helpers (jid/LID, group admin checks, safe calculator)
lib/registry.js     command loader (multi-command files, hook index, hot reload)
commands/           one file = one command, OR one file = many (see group.js)
public/             index · setting · commands · 404  +  assets/{css,js,img}
test/               node:test suites
```

## Commands (menu: `.menu`, `.menu group`, `.menu kick`)
**Group** (`commands/group.js`): kick · add · promote · demote · mute · unmute · glink · revoke · ginfo · admins · gname · antilink
**Tools**: calc · time · password · **Fun**: pick · quote · **General**: owner · **Owner**: sys · reload

Add your own: drop a file in `commands/`. A file may `export default { … }` **or** `export default [ {…}, {…} ]`.
Fields: `name, alias[], desc, category, owner, run(sock, m, ctx)` and optional hooks
`onBoot / onStatus / onRawMessage / onMessage` and `settingsSchema`.
After editing, owner can run `.reload` — no restart needed.

## Performance notes
- Hook lists are indexed once (no per-message scanning) · duplicate-message guard · per-user cooldown (`COOLDOWN_MS`)
- Group metadata cache (faster group sends) · batched signal-key DB access · creds saved once/second, flushed on shutdown
- gzip + cache headers on the web panel · idle pairing sessions auto-released (`UNLINKED_TTL_MIN`, `MAX_SESSIONS`)
- `/healthz` endpoint for uptime monitors

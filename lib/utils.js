// ============ SHARED HELPERS (pure, dependency-free, unit-testable) ============

export const FOOTER = '> *ᴩᴏᴡᴇᴇʀᴇᴅ ʙʏ ʜᴇꜱʜᴀɴ ᴏꜰᴄ*';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const digits = (v) => String(v ?? '').replace(/\D/g, '');

/** "94771234567:12@s.whatsapp.net" -> "94771234567" (works for @lid too) */
export const jidNum = (jid) => digits(String(jid || '').split('@')[0].split(':')[0]);

export function formatUptime(totalSec) {
  const s = Math.max(0, Math.floor(totalSec));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const parts = [];
  if (d) parts.push(`${d}d`);
  if (d || h) parts.push(`${h}h`);
  parts.push(`${m}m`, `${s % 60}s`);
  return parts.join(' ');
}

export function formatBytes(n) {
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = Number(n) || 0;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i ? 1 : 0)} ${u[i]}`;
}

/** Baileys timestamps can be number | string | Long */
export function tsMs(m) {
  const t = m?.messageTimestamp;
  const n = t && typeof t === 'object' && typeof t.toNumber === 'function' ? t.toNumber() : Number(t || 0);
  return n ? n * 1000 : 0;
}

// ---------- message helpers ----------
export function unwrapMessage(msg) {
  let cur = msg;
  for (let i = 0; i < 5 && cur; i++) {
    const next =
      cur.ephemeralMessage?.message ||
      cur.viewOnceMessage?.message ||
      cur.viewOnceMessageV2?.message ||
      cur.viewOnceMessageV2Extension?.message ||
      cur.documentWithCaptionMessage?.message;
    if (!next) break;
    cur = next;
  }
  return cur;
}

export const getText = (msg) => {
  const x = unwrapMessage(msg);
  return (
    x?.conversation ||
    x?.extendedTextMessage?.text ||
    x?.imageMessage?.caption ||
    x?.videoMessage?.caption ||
    x?.documentMessage?.caption ||
    ''
  );
};

/** contextInfo of whatever message type this is (mentions, quoted participant, ...) */
export function getContext(m) {
  const msg = unwrapMessage(m?.message);
  if (!msg) return {};
  for (const k of Object.keys(msg)) {
    if (k === 'messageContextInfo') continue;
    const ci = msg[k]?.contextInfo;
    if (ci) return ci;
  }
  return {};
}

/** mentioned users -> replied user -> numbers typed in args */
export function resolveTargetJids(m, args = []) {
  const ci = getContext(m);
  const out = [...(ci.mentionedJid || [])];
  if (!out.length && ci.participant) out.push(ci.participant);
  if (!out.length) {
    for (const a of args) {
      const n = digits(a);
      if (n.length >= 7 && n.length <= 15) out.push(`${n}@s.whatsapp.net`);
    }
  }
  return [...new Set(out)];
}

// ---------- group helpers (Baileys v7: ids may be LID or phone JID) ----------
export const isAdminP = (p) => p?.admin === 'admin' || p?.admin === 'superadmin';

export function participantNums(p) {
  const set = new Set();
  for (const k of ['id', 'lid', 'phoneNumber', 'jid']) {
    const n = jidNum(p?.[k]);
    if (n) set.add(n);
  }
  return set;
}

export function findParticipant(meta, nums) {
  const want = new Set([].concat(nums).map(jidNum).filter(Boolean));
  if (!want.size) return null;
  return (
    (meta?.participants || []).find((p) => {
      for (const n of participantNums(p)) if (want.has(n)) return true;
      return false;
    }) || null
  );
}

export function selfNums(sock) {
  return [sock?.user?.id, sock?.user?.lid].map(jidNum).filter(Boolean);
}

// ---------- safe math (no eval / no Function) ----------
const FUNCS = {
  sqrt: Math.sqrt, abs: Math.abs, round: Math.round, floor: Math.floor, ceil: Math.ceil,
  sin: Math.sin, cos: Math.cos, tan: Math.tan, log: Math.log10, ln: Math.log, exp: Math.exp
};
const CONSTS = { pi: Math.PI, e: Math.E };

export function safeCalc(input) {
  const src = String(input || '')
    .toLowerCase()
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/,/g, '')
    .replace(/\s+/g, '');
  if (!src) throw new Error('Empty expression');
  if (src.length > 200) throw new Error('Expression too long');

  const re = /\d+\.?\d*(?:e[+-]?\d+)?|\.\d+|[a-z]+|\*\*|[-+*/%^()]/gy;
  const tokens = [];
  let last = 0;
  let mt;
  while ((mt = re.exec(src))) {
    tokens.push(mt[0]);
    last = re.lastIndex;
  }
  if (last !== src.length) throw new Error('Invalid character in expression');

  let i = 0;
  let depth = 0;
  const peek = () => tokens[i];
  const next = () => tokens[i++];

  function expr() {
    let v = term();
    while (peek() === '+' || peek() === '-') v = next() === '+' ? v + term() : v - term();
    return v;
  }
  function term() {
    let v = unary();
    while (peek() === '*' || peek() === '/' || peek() === '%') {
      const op = next();
      const r = unary();
      if (op === '*') v *= r;
      else if (op === '/') {
        if (r === 0) throw new Error('Division by zero');
        v /= r;
      } else v %= r;
    }
    return v;
  }
  function unary() {
    if (peek() === '-') { next(); return -unary(); }
    if (peek() === '+') { next(); return unary(); }
    return power();
  }
  function power() {
    const base = atom();
    if (peek() === '^' || peek() === '**') {
      next();
      return Math.pow(base, unary());
    }
    return base;
  }
  function atom() {
    const t = next();
    if (t === undefined) throw new Error('Unexpected end of expression');
    if (t === '(') {
      if (++depth > 40) throw new Error('Too many nested brackets');
      const v = expr();
      if (next() !== ')') throw new Error('Missing closing bracket');
      depth--;
      return v;
    }
    if (/^[\d.]/.test(t)) {
      const n = Number(t);
      if (!Number.isFinite(n)) throw new Error('Invalid number');
      return n;
    }
    if (t in CONSTS) return CONSTS[t];
    if (t in FUNCS) {
      if (next() !== '(') throw new Error(`Use ${t}(...)`);
      if (++depth > 40) throw new Error('Too many nested brackets');
      const v = expr();
      if (next() !== ')') throw new Error('Missing closing bracket');
      depth--;
      return FUNCS[t](v);
    }
    throw new Error(`Unknown token "${t}"`);
  }

  const result = expr();
  if (i < tokens.length) throw new Error('Unexpected token');
  if (!Number.isFinite(result)) throw new Error('Result is not a finite number');
  return result;
}

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { safeCalc, resolveTargetJids, findParticipant, formatUptime, jidNum } from '../lib/utils.js';
import { createRegistry } from '../lib/registry.js';
import { makePassword } from '../commands/password.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'commands');

test('calc: precedence, power, functions', () => {
  assert.equal(safeCalc('2+3*4'), 14);
  assert.equal(safeCalc('(2+3)*4'), 20);
  assert.equal(safeCalc('2^3^2'), 512);
  assert.equal(safeCalc('-2^2'), -4);
  assert.equal(safeCalc('sqrt(81)+abs(-4)'), 13);
  assert.equal(safeCalc('10 % 3'), 1);
  assert.equal(safeCalc('1,000 × 2'), 2000);
  assert.ok(Math.abs(safeCalc('sin(pi/2)') - 1) < 1e-12);
});

test('calc: rejects unsafe / invalid input', () => {
  for (const bad of ['process.exit()', 'require("fs")', '1/0', '2+', '(1+2', 'abc', '1+*2', 'a'.repeat(300), '__proto__']) {
    assert.throws(() => safeCalc(bad), bad.slice(0, 20));
  }
});

// Only the new/updated files are loaded here, so the test also runs before `npm install`.
function newCommandsDir() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cmds-'));
  for (const f of ['group','calc','time','sys','reload','pick','password','owner','quote','menu','ping'])
    fs.symlinkSync(path.join(dir, `${f}.js`), path.join(tmp, `${f}.js`));
  return tmp;
}

test('registry: 20 new commands load, 12 group cmds live in ONE file, no alias conflicts', async () => {
  const reg = createRegistry(newCommandsDir());
  const r = await reg.load();
  assert.equal(r.errors, 0);
  assert.deepEqual(r.conflicts, []);
  const NEW = ['kick','add','promote','demote','mute','unmute','glink','revoke','ginfo','admins','gname','antilink',
               'calc','time','sys','reload','pick','password','owner','quote'];
  for (const n of NEW) assert.ok(reg.commands.has(n), `missing ${n}`);
  assert.equal(reg.unique.filter((c) => c.file === 'group.js').length, 12);
  assert.ok(reg.hooks.onMessage.some((c) => c.name === 'antilink'));
});

// ---- group commands against a fake socket ----
function fakeSock(participants, botId = '94700000000@s.whatsapp.net') {
  const sent = [], calls = [];
  return {
    sent, calls,
    user: { id: `${botId.split('@')[0]}:7@s.whatsapp.net` },
    groupMetadata: async () => ({ id: 'g@g.us', subject: 'Test', participants, creation: 1700000000 }),
    groupParticipantsUpdate: async (g, ids, act) => { calls.push([act, ids]); return ids.map((jid) => ({ jid, status: '200' })); },
    groupSettingUpdate: async (g, v) => { calls.push(['setting', v]); },
    groupInviteCode: async () => 'ABC123',
    sendMessage: async (jid, c) => { sent.push(c); return {}; }
  };
}
const mkCtx = (sock, over = {}) => ({
  from: 'g@g.us', isGroup: true, isOwner: false, prefix: '.', args: [], text: '', cmd: 'kick',
  senderNums: ['94771111111'], settings: {}, save: async () => {}, reply: (t) => sock.sendMessage('g@g.us', { text: t }), ...over
});
const mention = (...j) => ({ key: {}, message: { extendedTextMessage: { text: 'x', contextInfo: { mentionedJid: j } } } });

test('group: kick works for admin, protects admins/creator/bot', async () => {
  const reg = createRegistry(newCommandsDir()); await reg.load();
  const P = [
    { id: '94771111111@s.whatsapp.net', admin: 'admin' },       // sender (admin)
    { id: '94700000000@s.whatsapp.net', admin: 'admin' },       // bot
    { id: '94773333333@s.whatsapp.net' },                       // victim
    { id: '94774444444@s.whatsapp.net', admin: 'admin' },       // other admin
    { id: '94775555555@s.whatsapp.net', admin: 'superadmin' }   // creator
  ];
  const sock = fakeSock(P);
  await reg.commands.get('kick').run(sock, mention('94773333333@s.whatsapp.net', '94774444444@s.whatsapp.net', '94775555555@s.whatsapp.net'), mkCtx(sock));
  assert.deepEqual(sock.calls, [['remove', ['94773333333@s.whatsapp.net']]]);
  assert.match(sock.sent.at(-1).text, /Skipped/);
});

test('group: non-admin is refused, bot-not-admin is refused', async () => {
  const reg = createRegistry(newCommandsDir()); await reg.load();
  const sock = fakeSock([{ id: '94771111111@s.whatsapp.net' }, { id: '94700000000@s.whatsapp.net', admin: 'admin' }]);
  await reg.commands.get('mute').run(sock, { key: {} }, mkCtx(sock));
  assert.equal(sock.calls.length, 0);
  assert.match(sock.sent.at(-1).text, /Only \*group admins\*/);

  const sock2 = fakeSock([{ id: '94771111111@s.whatsapp.net', admin: 'admin' }, { id: '94700000000@s.whatsapp.net' }]);
  await reg.commands.get('mute').run(sock2, { key: {} }, mkCtx(sock2));
  assert.equal(sock2.calls.length, 0);
  assert.match(sock2.sent.at(-1).text, /must be a \*group admin\*/);
});

test('group: mute / promote / glink / antilink toggle + hook', async () => {
  const reg = createRegistry(newCommandsDir()); await reg.load();
  const P = [
    { id: '94771111111@s.whatsapp.net', admin: 'admin' },
    { id: '94700000000@s.whatsapp.net', admin: 'admin' },
    { id: '94773333333@s.whatsapp.net' }
  ];
  const sock = fakeSock(P);
  await reg.commands.get('mute').run(sock, { key: {} }, mkCtx(sock));
  assert.deepEqual(sock.calls.at(-1), ['setting', 'announcement']);
  await reg.commands.get('promote').run(sock, mention('94773333333@s.whatsapp.net'), mkCtx(sock, { cmd: 'promote' }));
  assert.deepEqual(sock.calls.at(-1), ['promote', ['94773333333@s.whatsapp.net']]);
  await reg.commands.get('glink').run(sock, { key: {} }, mkCtx(sock));
  assert.match(sock.sent.at(-1).text, /chat\.whatsapp\.com\/ABC123/);

  const settings = {};
  let saved = 0;
  await reg.commands.get('antilink').run(sock, { key: {} }, mkCtx(sock, { args: ['on'], settings, save: async () => saved++ }));
  assert.equal(settings.antilink['g@g.us'], 'delete');
  assert.equal(saved, 1);

  // hook: member posts a link -> deleted ; admin posts a link -> ignored
  const inst = { sessionId: 's1', settings };
  const hook = reg.commands.get('antilink').onMessage;
  const before = sock.sent.length;
  await hook(sock, { key: { remoteJid: 'g@g.us', participant: '94773333333@s.whatsapp.net', id: '1' } }, inst, 'join https://evil.example/x');
  assert.ok(sock.sent.slice(before).some((c) => c.delete), 'link not deleted');
  const mid = sock.sent.length;
  await hook(sock, { key: { remoteJid: 'g@g.us', participant: '94771111111@s.whatsapp.net', id: '2' } }, inst, 'https://ok.example');
  assert.equal(sock.sent.length, mid, 'admin link should be ignored');
  await hook(sock, { key: { remoteJid: 'g@g.us', participant: '94773333333@s.whatsapp.net', id: '3' } }, inst, 'hello there');
  assert.equal(sock.sent.length, mid, 'plain text should be ignored');
});

test('group helpers: LID + phone matching', () => {
  const meta = { participants: [
    { id: '123@lid', phoneNumber: '94771111111@s.whatsapp.net', admin: 'admin' },
    { id: '94772222222@s.whatsapp.net' }
  ] };
  assert.equal(findParticipant(meta, '94771111111').id, '123@lid');
  assert.equal(findParticipant(meta, ['123@lid']).admin, 'admin');
  assert.equal(findParticipant(meta, '99999'), null);
});

test('target resolution: mention > reply > number', () => {
  const m = { message: { extendedTextMessage: { text: 'x', contextInfo: { mentionedJid: ['1@lid'], participant: '2@lid' } } } };
  assert.deepEqual(resolveTargetJids(m, ['94771234567']), ['1@lid']);
  const r = { message: { extendedTextMessage: { text: 'x', contextInfo: { participant: '2@lid' } } } };
  assert.deepEqual(resolveTargetJids(r, []), ['2@lid']);
  assert.deepEqual(resolveTargetJids({ message: { conversation: 'x' } }, ['+94 77 123 4567']), ['94771234567@s.whatsapp.net']);
});

test('misc helpers', () => {
  assert.equal(jidNum('94771234567:12@s.whatsapp.net'), '94771234567');
  assert.equal(formatUptime(90061), '1d 1h 1m 1s');
  const p = makePassword(24);
  assert.equal(p.length, 24);
  assert.ok(/[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p) && /[^a-zA-Z0-9]/.test(p));
});

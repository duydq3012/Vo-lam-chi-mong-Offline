// Năng động, hộp quà online, quà chưa nhận and quà tân thủ, run on the shipped welfare.json. The Active and
// Box bodies are read the way the client's store (chunk-ZLY6HURM) reads them.
const { test } = require('node:test'), assert = require('node:assert/strict');
const create = require('../src/gameplay/welfare.cjs'), { Writer } = require('../src/network/codec.cjs');
const { itemDefinitions } = require('../src/gameplay/inventory.cjs');
const CONFIG = require('../data/welfare.json');
const catalog = new Set(itemDefinitions.map(d => d.id));

function reader(b) { let o = 0; const r = { get left() { return b.length - o; } };
  const num = (m, n) => () => { const v = b[m](o); o += n; return v; };
  Object.assign(r, { u8: num('readUInt8', 1), u16: num('readUInt16BE', 2), i32: num('readInt32BE', 4),
    str() { const n = r.u16(); const s = b.toString('utf8', o, o + n); o += n; return s; } });
  return r; }
function parseActive(b) {
  const r = reader(b), d = { score: r.i32(), max: r.i32(), vip: r.u8(), checked: r.u8(), week: r.u8(), tasks: [], chests: [] };
  for (let n = r.u16(); n > 0; n--) d.tasks.push({ name: r.str(), tip: r.str(), done: r.u16(), max: r.u16(), score: r.u16() });
  for (let n = r.u8(); n > 0; n--) d.chests.push({ reward: { id: r.i32(), count: r.i32(), name: r.str(), icon: r.i32() }, need: r.i32(), state: r.u8() });
  assert.equal(r.left, 0); return d;
}
const parseBox = b => ({ has: b.readUInt8(0), cd: b.readInt32BE(1) });
const last = (packets, id) => packets.filter(p => p.id === id).at(-1);

function setup({ level = 1, full = false } = {}) {
  const packets = [], mails = [], state = { now: new Date(2026, 11, 24, 8).getTime() };
  const role = { id: 1, account: 'acc', level, party: 1, copper: 0, inventory: { pages: 10, slots: [] } };
  const grant = (r, id, n) => { if (full || !catalog.has(id)) return false; r.inventory.slots.push({ id, slot: 100 + r.inventory.slots.length, count: n }); return true; };
  const w = create({ send: (ws, id, fn) => { const wr = new Writer(); fn(wr); packets.push({ id, b: wr.bytes() }); },
    save: () => {}, grant, itemDefs: itemDefinitions, roles: () => [role], now: () => state.now, random: () => 0,
    mail: { deliver: (to, m) => mails.push(m) }, config: CONFIG, codes: {} });
  const ws = { ready: true, role };
  return { w, ws, role, packets, mails, state, setFull: v => { full = v; } };
}

test('năng động: báo danh, tasks count kills and quests, chests open once at their points, all reset next day', () => {
  const { w, ws, role, packets, state } = setup();
  w.login(ws);
  w.handle(ws, w.C.ActiveInfo, Buffer.alloc(0));
  let a = parseActive(last(packets, w.S.Active).b);
  assert.equal(a.checked, 0); assert.equal(a.score, 0);
  assert.equal(a.max, CONFIG.active.tasks.reduce((n, t) => n + t.score, 0));
  assert.ok(a.chests.every(c => catalog.has(c.reward.id) && c.state === 0));

  w.handle(ws, w.C.ActiveCheck, Buffer.alloc(0));
  w.handle(ws, w.C.SignCheck, Buffer.alloc(0));
  w.count(ws, 'kill', 300);
  for (let i = 0; i < 5; i++) w.count(ws, 'task');
  w.handle(ws, w.C.ActiveInfo, Buffer.alloc(0));
  a = parseActive(last(packets, w.S.Active).b);
  assert.equal(a.checked, 1);
  assert.equal(a.score, 10 + 10 + 20 + 20);
  assert.deepEqual(a.chests.map(c => c.state), [1, 1, 1, 0, 0]);

  w.handle(ws, w.C.ChestClaim, Buffer.from([1]));
  w.handle(ws, w.C.ChestClaim, Buffer.from([1]));                // twice: still one reward
  w.handle(ws, w.C.ChestClaim, Buffer.from([4]));                // 80 points: not yet
  assert.equal(role.inventory.slots.filter(s => s.id === CONFIG.active.chests[0].reward.id).length, 1);
  assert.ok(!role.inventory.slots.some(s => s.id === CONFIG.active.chests[3].reward.id));
  assert.deepEqual(parseActive(last(packets, w.S.Active).b).chests.map(c => c.state), [2, 1, 1, 0, 0]);

  state.now += 24 * 3600 * 1000;
  w.handle(ws, w.C.ActiveInfo, Buffer.alloc(0));
  a = parseActive(last(packets, w.S.Active).b);
  assert.equal(a.checked, 0); assert.equal(a.score, 0);
  assert.ok(a.chests.every(c => c.state === 0));
});

test('hộp quà online: one box per 20 minutes online, potions of the role\'s tier, at most six a day', () => {
  const { w, ws, role, packets, state } = setup({ level: 25 });
  w.login(ws);
  w.handle(ws, w.C.OnlineInfo, Buffer.alloc(0));
  assert.deepEqual(parseBox(last(packets, w.S.Box).b), { has: 1, cd: 20 * 60 });
  w.handle(ws, w.C.BoxClaim, Buffer.alloc(0));
  assert.equal(role.inventory.slots.length, 0, 'too early');
  for (let i = 0; i < CONFIG.box.perDay; i++) {
    state.now += 20 * 60 * 1000; w.tick(ws);
    w.handle(ws, w.C.BoxClaim, Buffer.alloc(0));
  }
  const boxes = role.inventory.slots.filter(s => s.id === 30102);
  assert.equal(boxes.length, CONFIG.box.perDay, 'random 0 rolls the HP row: Thủy Đơn at level 25');
  state.now += 20 * 60 * 1000; w.tick(ws);
  w.handle(ws, w.C.BoxClaim, Buffer.alloc(0));
  assert.equal(role.inventory.slots.filter(s => s.id === 30102).length, CONFIG.box.perDay);
  assert.equal(parseBox(last(packets, w.S.Box).b).has, 0);
});

test('an online-time gift refused for a full bag waits in Quà chưa nhận and can be taken later', () => {
  const { w, ws, role, packets, state, setFull } = setup();
  w.login(ws); setFull(true);
  state.now += 16 * 60 * 1000; w.tick(ws);
  assert.equal(role.welfare.pending.length, 1);
  const id = role.welfare.pending[0].id;
  setFull(false);
  w.handle(ws, w.C.PendingTake, new Writer().i32(id).bytes());
  assert.equal(role.welfare.pending.length, 0);
  assert.ok(role.inventory.slots.some(s => s.id === id));
  assert.equal(last(packets, w.S.Pending).b.readUInt16BE(0), 0);
});

test('quà tân thủ: one mail per level milestone; an older character is not paid the milestones it passed', () => {
  const s = setup();
  s.w.login(s.ws);
  assert.deepEqual(s.mails.map(m => m.title), ['Quà tân thủ']);
  s.role.level = 21; s.state.now += 11000; s.w.tick(s.ws);
  assert.deepEqual(s.mails.map(m => m.title), ['Quà tân thủ', 'Quà tân thủ cấp 10', 'Quà tân thủ cấp 20']);
  s.w.login(s.ws);
  assert.equal(s.mails.length, 3, 'never twice');
  assert.ok(s.mails.every(m => m.items.every(it => catalog.has(it.id) && it.bind)));

  // Sect gear: the level-10 mail carries the role's own sect set (party 1 Mộc Côn, party 2 Hùng Hoàng Kiếm).
  assert.ok(s.mails[1].items.some(it => it.id === 101111));
  const sword = setup({ level: 1 }); sword.role.party = 2;
  sword.w.login(sword.ws); sword.role.level = 20; sword.state.now += 11000; sword.w.tick(sword.ws);
  const lv10 = sword.mails.find(m => m.title === 'Quà tân thủ cấp 10'), lv20 = sword.mails.find(m => m.title === 'Quà tân thủ cấp 20');
  assert.deepEqual(lv10.items.filter(it => it.id > 100000).map(it => it.id), [101121, 103121, 104121, 105121, 106121]);
  assert.deepEqual(lv20.items.filter(it => it.id > 100000).map(it => it.id), [101221, 103221]);

  const old = setup({ level: 35 });
  old.w.login(old.ws);
  assert.equal(old.mails.length, 0);
  old.role.level = 40; old.state.now += 11000; old.w.tick(old.ws);
  assert.deepEqual(old.mails.map(m => m.title), ['Quà tân thủ cấp 40']);
});

const { test } = require('node:test'), assert = require('node:assert/strict');
const create = require('../src/gameplay/welfare.cjs'), { Writer, validate } = require('../src/network/codec.cjs');
const { itemDefinitions } = require('../src/gameplay/inventory.cjs');
const catalog = new Set(itemDefinitions.map(d => d.id));

function reader(b) { let o = 0; const r = { bad: false, get left() { return b.length - o; } };
  const num = (m, n) => () => { if (o + n > b.length) { r.bad = true; return 0; } const v = b[m](o); o += n; return v; };
  Object.assign(r, { u8: num('readUInt8', 1), u16: num('readUInt16BE', 2), i32: num('readInt32BE', 4), u32: num('readUInt32BE', 4),
    f64: num('readDoubleBE', 8), str() { const n = r.u16(); if (o + n > b.length) { r.bad = true; return ''; } const s = b.toString('utf8', o, o + n); o += n; return s; } });
  return r; }
// Mirrors chunk-HGOYDMSI `Qt` for the views this server sends (64 = code entry) plus its optional tails.
function parseInfo(b) {
  const r = reader(b), d = { id: r.i32(), contents: [] };
  for (let n = r.u16(); n > 0 && !r.bad; n--) {
    const c = { eventId: r.i32(), view: r.u8(), text: r.str() };
    assert.equal(c.view, 64);
    c.code = { id: r.i32(), desc: r.str(), howTo: r.str(), timeText: r.str(), start: r.u32(), end: r.u32(), now: r.u32(), claimed: r.u8() === 1, hourText: r.str() };
    c.awards = []; for (let k = r.u8(); k > 0; k--) c.awards.push({ id: r.i32(), count: r.i32(), name: r.str(), icon: r.i32(), bind: r.u8() });
    d.contents.push(c);
  }
  assert.equal(r.bad, false); assert.equal(r.left, 0);
  return d;
}
// Mirrors chunk-HGOYDMSI `zt`.
function parseList(b) {
  const r = reader(b), d = { tab: r.i32(), desc: r.str(), events: [] };
  for (let n = r.u16(); n > 0; n--) d.events.push({ id: r.i32(), name: r.str(), isNew: r.u8() });
  if (r.left > 0) for (let n = r.u16(); n > 0; n--) { r.i32(); r.i32(); }
  assert.equal(r.bad, false); assert.equal(r.left, 0);
  return d;
}

const CONFIG = { sign: { daily: [{ id: 900001, count: 1 }], tiers: [] }, online: { tiers: [], logins: [{ day: 2, rewards: [{ id: 900025, count: 1 }] }] } };
const CODES = { GOOD: { copper: 100, items: [{ id: 900001, count: 1 }] } };

function setup({ clock = new Date(2026, 11, 24, 23, 0).getTime(), grant: grantOverride } = {}) {
  const packets = [], state = { now: clock };
  const grant = grantOverride || ((r, id, n) => { if (!catalog.has(id)) return false; r.inventory.slots.push({ id, slot: 100 + r.inventory.slots.length, count: n }); return true; });
  const role = { id: 1, account: 'acc', level: 20, copper: 0, inventory: { pages: 10, slots: [] } };
  const w = create({ send: (ws, id, fn) => { const wr = new Writer(); fn(wr); packets.push({ id, b: wr.bytes() }); },
    save: () => {}, grant, itemDefs: itemDefinitions, roles: () => [role], now: () => state.now, config: CONFIG, codes: CODES });
  return { w, ws: { ready: true, role }, role, packets, state };
}
const i32 = v => new Writer().i32(v).bytes();
const notices = packets => packets.filter(p => p.id === 112).map(p => p.b.toString('utf8', 3));

test('the gift panel Giftcode tab gets a code entry, and its code id redeems a code', () => {
  const { w, ws, role, packets } = setup();
  w.handle(ws, 1241, i32(9100000));
  const info = parseInfo(packets.find(p => p.id === 1261).b);
  assert.equal(info.id, 9100000, 'the panel only accepts the info it asked for');
  assert.equal(info.contents.length, 1);
  const entry = info.contents[0];
  assert.ok(entry.code.id > 0, 'the phone panel needs a positive code id before it sends CodeRedeem');
  assert.equal(entry.code.claimed, false);

  const body = new Writer(); body.str('good').i32(entry.code.id);
  w.handle(ws, w.C.CodeRedeem, body.bytes());
  assert.equal(role.copper, 100);
  assert.ok(packets.some(p => p.id === w.S.CodeDone), 'CodeDone clears the code box');
});

test('the gift list and other event infos answer well-formed empty bodies', () => {
  const { w, ws, packets } = setup();
  w.handle(ws, 1240, i32(1));
  assert.deepEqual(parseList(packets.find(p => p.id === 1260).b), { tab: 1, desc: '', events: [] });
  w.handle(ws, 1241, i32(42));
  assert.deepEqual(parseInfo(packets.find(p => p.id === 1261).b), { id: 42, contents: [] });
  assert.doesNotThrow(() => validate(1240, i32(1)));
  assert.throws(() => validate(1241, Buffer.alloc(2)));
});

test('a role that stays online past midnight counts the new login day', () => {
  const { w, ws, role, state, packets } = setup();
  w.login(ws);
  assert.equal(role.welfare.online.loginTotal, 1);
  for (let m = 0; m < 3 * 24 * 60; m += 30) { state.now += 30 * 60 * 1000; w.tick(ws); }
  assert.equal(role.welfare.online.loginTotal, 4, 'three more days counted without a relog');
  assert.equal(w.claimable(ws).find(s => s.flag === 4).ready, true, 'the day-2 login gift is ready');
  assert.ok(packets.some(p => p.id === w.S.Hint), 'the hint dot is refreshed');
  w.login(ws);
  assert.equal(role.welfare.online.loginTotal, 4, 'a relog the same day does not count twice');
});

test('Thu Lộc reports a full bag once a day on the automatic pass, every time on a manual claim', () => {
  const { w, ws, state, packets } = setup({ grant: () => false });
  const full = () => notices(packets).filter(t => t.includes('Thu Lộc: túi đồ đã đầy')).length;
  for (let i = 0; i < 5; i++) { w.autoClaim(ws, 7); state.now += 60 * 1000; }
  assert.equal(full(), 1);
  w.autoClaim(ws, 7, { manual: true });
  assert.equal(full(), 2);
  state.now = new Date(2026, 11, 26, 9).getTime();
  w.autoClaim(ws, 7);
  assert.equal(full(), 3, 'the next day reports again');
});

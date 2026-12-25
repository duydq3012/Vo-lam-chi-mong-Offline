const { test } = require('node:test'), assert = require('node:assert/strict');
const create = require('../src/gameplay/welfare.cjs'), { Writer } = require('../src/network/codec.cjs');
const { itemDefinitions } = require('../src/gameplay/inventory.cjs');
const catalog = new Set(itemDefinitions.map(d => d.id));

// A reader that mirrors the client's chunk-ZLY6HURM parsers (reward c, sign w, online y, code C).
function reader(b) { let o = 0; const r = { bad: false, get left() { return b.length - o; } };
  const num = (m, n) => () => { if (o + n > b.length) { r.bad = true; return 0; } const v = b[m](o); o += n; return v; };
  Object.assign(r, { u8: num('readUInt8', 1), u16: num('readUInt16BE', 2), i32: num('readInt32BE', 4), u32: num('readUInt32BE', 4),
    f64: num('readDoubleBE', 8), str() { const n = r.u16(); const s = b.toString('utf8', o, o + n); o += n; return s; } });
  return r; }
const rewardOf = r => ({ id: r.i32(), count: r.i32(), name: r.str(), icon: r.i32() });
const rewardsOf = r => { const out = []; for (let n = r.u8(); n > 0; n--) out.push(rewardOf(r)); return out; };
function parseSign(b) { const r = reader(b); if (r.u8() !== 1) return { open: false };
  const d = { open: true, month: r.u8(), days: r.u8(), today: r.u8(), firstWeekday: r.u8(), mask: r.u32(), focus: r.u8(), tiers: [] };
  for (let n = r.u8(); n > 0; n--) d.tiers.push({ day: r.u8(), state: r.u8(), rewards: rewardsOf(r) });
  assert.equal(r.left, 0); return d; }
function parseOnline(b) { const r = reader(b); const d = { seconds: r.i32(), tiers: [], loginDays: 0, logins: [] };
  for (let n = r.u8(); n > 0; n--) d.tiers.push({ minutes: r.u16(), rewards: rewardsOf(r) });
  d.loginDays = r.u8(); for (let n = r.u8(); n > 0; n--) d.logins.push({ day: r.u8(), state: r.u8(), rewards: rewardsOf(r) });
  assert.equal(r.left, 0); return d; }
function parseCode(b) { const r = reader(b); return { copper: r.i32(), locked: r.i32(), gold: r.i32(), items: rewardsOf(r) }; }
const last = (packets, id) => packets.filter(p => p.id === id).at(-1);

const CONFIG = { sign: { daily: [{ id: 900001, count: 5 }, { id: 900002, count: 5 }],
    tiers: [{ day: 2, rewards: [{ id: 2014, count: 2 }] }, { day: 5, rewards: [{ id: 9298, count: 3 }] }] },
  online: { tiers: [{ minutes: 15, rewards: [{ id: 900001, count: 10 }] }, { minutes: 60, rewards: [{ id: 9298, count: 2 }] }],
    logins: [{ day: 1, rewards: [{ id: 900025, count: 3 }] }, { day: 3, rewards: [{ id: 9318, count: 5 }] }] } };
const CODES = { GOOD: { copper: 1000, gold: 50, items: [{ id: 900001, count: 2 }] }, BAD: { copper: 0, gold: 0, items: [{ id: 999999999, count: 1 }] } };

function setup({ clock = new Date(2026, 5, 10, 8).getTime(), roles } = {}) {
  const packets = [], granted = [];
  const grant = (r, id, n) => { if (!catalog.has(id)) return false; r.inventory ||= { pages: 10, slots: [] };
    r.inventory.slots.push({ id, slot: 100 + r.inventory.slots.length, count: n }); granted.push(id); return true; };
  const state = { now: clock };
  const role = { id: 1, account: 'acc', level: 20, copper: 0, inventory: { pages: 10, slots: [] } };
  const w = create({ send: (ws, id, fn) => { const wr = new Writer(); fn(wr); packets.push({ id, b: wr.bytes() }); },
    save: () => {}, grant, itemDefs: itemDefinitions, roles: roles || (() => [role]), now: () => state.now, config: CONFIG, codes: CODES });
  const ws = { ready: true, role };
  return { w, ws, role, packets, granted, state };
}
const action = v => new Writer().i32(v).bytes();
const redeemBody = (code, id = 0) => { const wr = new Writer(); wr.str(code).i32(id); return wr.bytes(); };

test('điểm danh grants once per server-local day and the Sign packet parses', () => {
  const { w, ws, packets, granted } = setup();
  w.handle(ws, w.C.SignInfo, Buffer.alloc(0));
  const sign = parseSign(last(packets, w.S.Sign).b);
  assert.equal(sign.open, true); assert.equal(sign.today, 10); assert.equal(sign.tiers.length, 2);
  assert.equal(granted.length, 0, 'opening the panel grants nothing');
  w.handle(ws, w.C.SignCheck, Buffer.alloc(0));
  assert.equal(granted.length, 2, 'first check-in grants the daily reward');
  const after = parseSign(last(packets, w.S.Sign).b);
  assert.ok((after.mask & (1 << 10)) !== 0, 'today is marked signed');
  w.handle(ws, w.C.SignCheck, Buffer.alloc(0));
  assert.equal(granted.length, 2, 'a second check-in the same day grants nothing');
});

test('điểm danh resets on the server-local month, and tiers unlock by accumulated days', () => {
  const { w, ws, packets, granted, state } = setup();
  // Check in on three distinct days of June.
  for (const day of [10, 11, 12]) { state.now = new Date(2026, 5, day, 8).getTime(); w.handle(ws, w.C.SignCheck, Buffer.alloc(0)); }
  let sign = parseSign(last(packets, w.S.Sign).b);
  assert.equal(sign.tiers.find(t => t.day === 2).state, 1, 'day-2 tier claimable after 3 check-ins');
  const before = granted.length;
  w.handle(ws, w.C.SignClaim, action(2));                         // claim the 2-day tier
  assert.equal(granted.length, before + 1, 'tier reward granted');
  sign = parseSign(last(packets, w.S.Sign).b);
  assert.equal(sign.tiers.find(t => t.day === 2).state, 2, 'tier now shows claimed');
  w.handle(ws, w.C.SignClaim, action(2));                         // claiming again refuses
  assert.equal(granted.length, before + 1, 'tier does not grant twice');
  // Next month: the mask and claims reset, so check-in works again.
  state.now = new Date(2026, 6, 1, 8).getTime();
  w.handle(ws, w.C.SignInfo, Buffer.alloc(0));
  sign = parseSign(last(packets, w.S.Sign).b);
  assert.equal(sign.mask, 0, 'mask reset for the new month');
  assert.equal(sign.tiers.find(t => t.day === 2).state, 0, 'tier relocked for the new month');
});

test('quà online: accrued time auto-grants each tier once; the day resets the accumulator', () => {
  const { w, ws, packets, granted, state } = setup();
  w.login(ws);                                                    // sets the accrual anchor
  state.now += 16 * 60 * 1000;                                    // +16 minutes online
  w.accrue(ws);
  let online = parseOnline(last(packets, w.S.Online).b);
  assert.ok(online.seconds >= 16 * 60);
  assert.equal(online.tiers.find(t => t.minutes === 15).rewards[0].id, 900001);
  assert.equal(granted.length, 1, 'the 15-minute tier auto-granted once');
  state.now += 5 * 60 * 1000; w.accrue(ws);
  assert.equal(granted.length, 1, 'still under an hour: no further tier');
  state.now += 60 * 60 * 1000; w.accrue(ws);
  assert.equal(granted.length, 2, 'the 60-minute tier auto-granted once');
  state.now += 60 * 60 * 1000; w.accrue(ws);
  assert.equal(granted.length, 2, 'tiers do not grant twice in a day');
  // New day: accumulator resets, so the 15-minute tier can grant again.
  state.now += 24 * 60 * 60 * 1000; w.login(ws); state.now += 16 * 60 * 1000; w.accrue(ws);
  online = parseOnline(last(packets, w.S.Online).b);
  assert.ok(online.seconds < 60 * 60, 'seconds reset for the new day');
  assert.equal(granted.length, 3, 'the 15-minute tier granted again the next day');
});

test('quà đăng nhập: login days accumulate and claim once', () => {
  const { w, ws, packets, granted, state } = setup();
  w.login(ws);
  let online = parseOnline(last(packets, w.S.Online) ? last(packets, w.S.Online).b : (w.handle(ws, w.C.OnlineInfo, Buffer.alloc(0)), last(packets, w.S.Online).b));
  assert.equal(online.loginDays, 1);
  w.handle(ws, w.C.LoginClaim, action(1));
  assert.equal(granted.at(-1), 900025, 'day-1 login reward granted');
  const n = granted.length;
  w.handle(ws, w.C.LoginClaim, action(1));
  assert.equal(granted.length, n, 'login reward not granted twice');
  w.handle(ws, w.C.LoginClaim, action(3));
  assert.equal(granted.length, n, 'day-3 reward locked until 3 login days');
  // Log in on two more distinct days.
  state.now += 24 * 3600e3; w.login(ws); state.now += 24 * 3600e3; w.login(ws);
  w.handle(ws, w.C.LoginClaim, action(3));
  assert.equal(granted.at(-1), 9318, 'day-3 login reward granted after 3 login days');
});

test('giftcode redeems once per account then refuses, rejects unknown codes, grants only real ids', () => {
  const r1 = { id: 1, account: 'acc', level: 20, copper: 0, inventory: { pages: 10, slots: [] } };
  const r2 = { id: 2, account: 'acc', level: 20, copper: 0, inventory: { pages: 10, slots: [] } };
  const packets = [], granted = [];
  const grant = (r, id, n) => { if (!catalog.has(id)) return false; r.inventory ||= { pages: 10, slots: [] };
    r.inventory.slots.push({ id, slot: 100 + r.inventory.slots.length, count: n }); granted.push(id); return true; };
  const w = create({ send: (ws, id, fn) => { const wr = new Writer(); fn(wr); packets.push({ id, b: wr.bytes() }); },
    save: () => {}, grant, itemDefs: itemDefinitions, roles: () => [r1, r2], now: Date.now, config: CONFIG, codes: CODES });
  const ws1 = { ready: true, role: r1 }, ws2 = { ready: true, role: r2 };
  w.handle(ws1, w.C.CodeRedeem, redeemBody('good'));              // case-insensitive
  const code = parseCode(last(packets, w.S.Code).b);
  assert.equal(code.copper, 1000); assert.equal(code.locked, 50); assert.equal(code.gold, 0); assert.equal(code.items[0].id, 900001);
  assert.equal(r1.copper, 1000); assert.equal(r1.wallet.locked, 50); assert.equal(r1.wallet.gold, 0);
  assert.ok(packets.some(p => p.id === w.S.CodeDone), 'CodeDone sent');
  const before = packets.filter(p => p.id === w.S.Code).length;
  w.handle(ws1, w.C.CodeRedeem, redeemBody('GOOD'));              // same role again → refuse
  assert.equal(packets.filter(p => p.id === w.S.Code).length, before, 'no second Code packet');
  w.handle(ws2, w.C.CodeRedeem, redeemBody('GOOD'));              // other role, same account → refuse
  assert.equal(r2.copper, 0, 'once per account');
  w.handle(ws2, w.C.CodeRedeem, redeemBody('NOPE'));              // unknown code → refuse
  assert.equal(r2.copper, 0);
  // The BAD code's only item id is not in the catalog, so nothing is granted and copper stays.
  w.handle(ws2, w.C.CodeRedeem, redeemBody('BAD'));
  assert.equal(r2.inventory.slots.length, 0, 'unknown item id never granted');
  for (const id of granted) assert.ok(catalog.has(id), `granted id ${id} is a real catalog id`);
});

test('welfare state persists on the role and round-trips through JSON', () => {
  const { w, ws, role, state } = setup();
  w.login(ws); w.handle(ws, w.C.SignCheck, Buffer.alloc(0));
  state.now += 16 * 60 * 1000; w.accrue(ws);
  w.handle(ws, w.C.CodeRedeem, redeemBody('GOOD'));
  const copy = JSON.parse(JSON.stringify(role));
  assert.ok((copy.welfare.sign.mask & (1 << 10)) !== 0);
  assert.equal(copy.welfare.online.loginTotal, 1);
  assert.ok(copy.welfare.codes.GOOD);
  assert.ok(copy.welfare.online.tiers['15']);
});

test('every welfare.json and giftcodes.json reward is a real catalog id', () => {
  const cfg = require('../data/welfare.json');
  const ids = [...(cfg.sign.daily || []), ...cfg.sign.tiers.flatMap(t => t.rewards),
    ...cfg.online.tiers.flatMap(t => t.rewards), ...cfg.online.logins.flatMap(t => t.rewards)].map(r => r.id);
  for (const id of ids) assert.ok(catalog.has(id), `welfare reward id ${id} resolves`);
  const codes = require('../data/giftcodes.json').codes;
  for (const [code, def] of Object.entries(codes)) for (const it of def.items || [])
    assert.ok(catalog.has(it.id), `giftcode ${code} item ${it.id} resolves`);
});

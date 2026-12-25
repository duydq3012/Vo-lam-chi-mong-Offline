// LOCAL item economy rules: NPC price override, bound rewards, giftcode gates, broken gear and the
// Đĩnh Sắt / tpoint alerts.
const { test } = require('node:test'), assert = require('node:assert/strict');
const { Writer } = require('../src/network/codec.cjs');
const createInventory = require('../src/gameplay/inventory.cjs');
const createWelfare = require('../src/gameplay/welfare.cjs');
const createTrade = require('../src/gameplay/trade.cjs');
const createStall = require('../src/gameplay/stall.cjs');
const createMail = require('../src/gameplay/mail.cjs');
const createAdmin = require('../src/admin/http.cjs');
const { ACTIONS, AdminError } = require('../src/admin/actions.cjs');
const { createLedger } = require('../src/monitoring/economy.cjs');
const { validate } = require('../src/config/validate.cjs');
const { isBrokenGear, saleDesc } = require('../src/gameplay/item-rules.cjs');
const rules = require('../data/economy.json');

const IRON = 9318, BROKEN = 113901;   // Phong Lôi Phù: stats in the trillions in the captured catalog
const items = new Map(createInventory.itemDefinitions.map(d => [d.id, d]));
const skipBroken = !isBrokenGear(items.get(BROKEN)) && 'needs the captured item layer';
const body = fn => { const w = new Writer(); fn?.(w); return w.bytes(); };
const role = (id, extra = {}) => ({ id, account: 'acc' + id, name: 'R' + id, level: 20, scene: 20001, x: 10, y: 10, copper: 10000,
  wallet: { gold: 100, locked: 0 }, combat: { hp: 100 }, inventory: { pages: 1, slots: [], cooldown: 0, originalCatalogVersion: 2 }, ...extra });
function world() {
  const packets = [];
  const send = (p, id, fn) => packets.push({ p, id, b: body(fn) });
  const inventory = createInventory({ send, save: () => {}, self: () => {}, sheet: () => {} });
  const notices = () => packets.filter(x => x.id === 112).map(x => x.b.toString('utf8', 3));
  return { packets, send, inventory, notices };
}

test('the iron NPC price is the local override, on the S240 definition, the description and the sale', () => {
  const w = world(), r = role(1, { scene: 20001, x: 65, y: 57, copper: 0 }), ws = { ready: true, role: r };
  r.inventory.slots.push({ slot: 100, id: IRON, count: 1 }, { slot: 101, id: IRON, count: 2, bind: true });
  w.inventory.handle(ws, 1663, body(x => x.u8(1).i32(IRON)));
  const def = w.packets.find(p => p.id === 240).b;
  // u16 count, i32 id, u8 kind, u16 grade, str name, then the fixed fields up to salePrice.
  const name = def.readUInt16BE(9);
  const salePriceAt = 11 + name + 1 + 4 + 4 * 8 + 4 + 4 + 8 + 8 + 4 + 4 * 4 + 1 + 4 + 4 + 4;
  assert.equal(def.readInt32BE(salePriceAt), 50000);

  w.inventory.handle(ws, 269, body(x => x.i32(IRON)));
  assert.match(w.packets.find(p => p.id === 249).b.toString('utf8'), /25\.000 đồng \(vật phẩm khóa\) hoặc 50\.000 đồng/);
  assert.equal(saleDesc(900001, 'nhận được 88 vạn đồng'), 'nhận được 88 vạn đồng', 'items without an override are untouched');

  w.inventory.handle(ws, 266, body(x => x.i32(1030)));
  w.inventory.handle(ws, 268, body(x => x.i32(1030).i32(IRON).i32(1).i16(100)));
  assert.equal(r.copper, 50000);
  w.inventory.handle(ws, 268, body(x => x.i32(1030).i32(IRON).i32(2).i16(101)));
  assert.equal(r.copper, 100000, 'two bound units at half price');
});

test('every system grant of iron is bound, even when the caller asks for unbound', () => {
  const w = world(), r = role(1);
  assert.ok(w.inventory.grant(r, IRON, 3, false));
  assert.ok(w.inventory.grant(r, 900001, 1, false));
  assert.equal(r.inventory.slots.find(it => it.id === IRON).bind, true);
  assert.equal(!!r.inventory.slots.find(it => it.id === 900001).bind, false);
});

function welfareFor(r, codes) {
  const w = world();
  const welfare = createWelfare({ send: w.send, save: () => {}, grant: w.inventory.grant, roles: () => [r], codes,
    now: () => new Date(2026, 5, 10, 8).getTime(),
    config: { sign: { daily: [{ id: IRON, count: 2 }], tiers: [] }, online: { tiers: [], logins: [] } } });
  const ws = { ready: true, role: r };
  return { ...w, welfare, ws, redeem: code => welfare.handle(ws, welfare.C.CodeRedeem, body(x => x.str(code).i32(1))) };
}

test('giftcode: level gate, then bound items and bound tpoint', () => {
  const r = role(1, { level: 19 }), h = welfareFor(r, { GIFT: { gold: 50, items: [{ id: IRON, count: 10 }, { id: 900001, count: 2 }] } });
  h.redeem('GIFT');
  assert.equal(h.notices().at(-1), 'Cần đạt cấp 20 để nhập mã quà tặng.');
  assert.equal(r.inventory.slots.length, 0);
  assert.equal(r.welfare.codes.GIFT, undefined, 'the code is not used up');
  r.level = 20;
  h.redeem('GIFT');
  assert.deepEqual(r.inventory.slots.map(it => [it.id, it.count, it.bind]), [[IRON, 10, true], [900001, 2, true]]);
  assert.deepEqual(r.wallet, { gold: 100, locked: 50 });
});

test('welfare rewards are bound', () => {
  const r = role(1), h = welfareFor(r, {});
  h.welfare.handle(h.ws, h.welfare.C.SignCheck, Buffer.alloc(0));
  assert.deepEqual(r.inventory.slots.map(it => [it.id, it.bind]), [[IRON, true]]);
});

test('broken gear is refused by admin give, giftcode redeem and reward configs', { skip: skipBroken }, () => {
  const r = role(1), w = world();
  for (const equip of [false, true])
    assert.throws(() => ACTIONS['item-add'].run(r, { itemId: BROKEN, equip }, { grant: w.inventory.grant }),
      e => e instanceof AdminError && /lỗi chỉ số/.test(e.message));
  assert.equal(r.inventory.slots.length, 0);

  const h = welfareFor(r, { BAD: { copper: 5, items: [{ id: BROKEN, count: 1 }] } });
  h.redeem('BAD');
  assert.equal(r.inventory.slots.length, 0);
  assert.equal(r.copper, 10000);

  const defaults = require('../data/giftcodes.json');
  const value = { ...structuredClone(defaults), codes: { BAD: { items: [{ id: BROKEN, count: 1 }] } } };
  assert.ok(validate('giftcodes', value, defaults, { items }).errors.some(e => e.includes('lỗi chỉ số')));
});

test('bot seeding refuses broken gear', { skip: skipBroken }, async () => {
  const bot = role(1, { account: 'ltbot001' });
  const admin = createAdmin({ local: true, roles: () => [bot], scenes: new Map(), log: () => {}, save: () => {},
    flush: async () => {}, init: () => {}, grant: () => true, online: () => null });
  const req = { method: 'POST', headers: { host: 'localhost', 'x-vlcm-admin': '1' },
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ itemId: BROKEN, count: 1 })); } };
  let status, text;
  await admin.handle(req, { setHeader() {}, writeHead(s) { status = s; }, end(b) { text = b; } }, '/admin-api/bots/seed', '127.0.0.1');
  assert.equal(status, 400);
  assert.match(JSON.parse(text).error, /lỗi chỉ số/);
});

test('economy config: the new keys are validated', () => {
  const check = change => { const v = structuredClone(rules); change(v); return validate('economy', v, rules, { items }).errors; };
  assert.deepEqual(check(() => {}), []);
  assert.deepEqual(check(v => { v.salePriceOverrides = {}; v.giftcodeMinLevel = 0; }), []);
  assert.ok(check(v => { v.salePriceOverrides['9318'] = -1; }).length);
  assert.ok(check(v => { v.salePriceOverrides['123456789'] = 1; }).length);
  assert.ok(check(v => { v.giftcodeMinLevel = 1.5; }).length);
  assert.ok(check(v => { v.maxItemStat = 0; }).length);
});

const peer = r => ({ ready: true, readyState: 1, entity: { id: r.id }, role: r });
const rows = ledger => ledger.summary().watched.map(a => [a.kind, a.what, a.from, a.to, a.amount]).sort();

test('alerts: iron and tpoint received through trade', () => {
  const a = role(1), b = role(2), pa = peer(a), pb = peer(b), w = world(), ledger = createLedger();
  a.inventory.slots.push({ slot: 100, id: IRON, count: 4 });
  const api = createTrade({ send: w.send, clients: new Set([pa, pb]), save: () => {}, inventory: w.inventory, ledger });
  const op = (ws, code, fn) => api.handle(ws, 870, body(x => { x.u8(code); fn?.(x); }));
  op(pa, 1, x => x.i32(2));
  op(pb, 2, x => x.u8(1).i32(1));
  op(pa, 4, x => x.i16(100).i16(0));
  op(pb, 6, x => x.u8(2).f64(30));
  op(pa, 9); op(pb, 9); op(pa, 10); op(pb, 10);
  assert.deepEqual(rows(ledger), [['trade', 'iron', 1, 2, 4], ['trade', 'tpoint', 2, 1, 30]]);
});

test('alerts: iron and tpoint received through a stall', () => {
  const seller = role(1), buyer = role(2), s = peer(seller), b = peer(buyer), w = world(), ledger = createLedger();
  seller.inventory.slots.push({ slot: 100, id: IRON, count: 3 });
  const clients = new Set([s, b]), roles = () => [seller, buyer], save = () => {};
  const mail = createMail({ send: w.send, clients, roles, save, inventory: w.inventory });
  const api = createStall({ send: w.send, clients, roles, save, inventory: w.inventory, mail, ledger });
  api.handle(s, createStall.C.List, body(x => x.i16(100).i32(10).i32(5)));
  const row = api.state(seller).rows[0];
  api.handle(b, createStall.C.Buy, body(x => x.i32(1).i16(row.slot).u32(row.lot).i32(IRON).i32(10).i32(5).i32(3)));
  assert.deepEqual(rows(ledger), [['stall', 'iron', 1, 2, 3], ['stall', 'tpoint', 2, 1, 5]]);
});

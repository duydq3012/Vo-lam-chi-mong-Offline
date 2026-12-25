const { test } = require('node:test'), assert = require('node:assert/strict');
const { Writer } = require('../src/network/codec.cjs');
const createStall = require('../src/gameplay/stall.cjs');
const createTrade = require('../src/gameplay/trade.cjs');
const createMail = require('../src/gameplay/mail.cjs');
const createInventory = require('../src/gameplay/inventory.cjs');
const { createLedger } = require('../src/monitoring/economy.cjs');
const rules = require('../data/economy.json');

const body = fn => { const w = new Writer(); fn?.(w); return w.bytes(); };
const SWORD = 900101;
const role = (id, name, slots = []) => ({ id, name, level: 20, scene: 20001, x: 10, y: 10, copper: 10000, wallet: { gold: 100, locked: 0 },
  combat: { hp: 100 }, inventory: { pages: 1, slots, cooldown: 0, originalCatalogVersion: 2 } });
const peer = r => ({ ready: true, readyState: 1, entity: { id: r.id }, role: r });
function world(roles, online) {
  const packets = [], clients = new Set(online), ledger = createLedger();
  ledger.watch(() => roles);
  const send = (p, id, fn) => packets.push({ p, id, b: body(fn) });
  const save = () => {};
  const inventory = createInventory({ send, save });
  const notices = p => packets.filter(x => x.p === p && x.id === 112).map(x => x.b.toString('utf8', 3));
  return { packets, clients, ledger, send, save, inventory, notices };
}
// Sets a tax for one test, the way an admin edit does (the object is changed in place).
function withRate(t, key, value) {
  const before = rules[key];
  rules[key] = value;
  t.after(() => { rules[key] = before; });
}

function sell(price, sellerOnline = true) {
  const seller = role(1, 'Lão Bán', [{ slot: 100, id: SWORD, count: 1 }]), buyer = role(2, 'Khách');
  const s = peer(seller), b = peer(buyer), w = world([seller, buyer], sellerOnline ? [s, b] : [b]);
  const mail = createMail({ send: w.send, clients: w.clients, roles: () => [seller, buyer], save: w.save, inventory: w.inventory });
  const api = createStall({ send: w.send, clients: w.clients, roles: () => [seller, buyer], save: w.save, inventory: w.inventory, mail, ledger: w.ledger });
  api.handle(s, createStall.C.List, body(x => x.i16(100).i32(price).i32(3)));
  const row = api.state(seller).rows[0];
  api.handle(b, createStall.C.Buy, body(x => x.i32(1).i16(row.slot).u32(row.lot).i32(SWORD).i32(price).i32(3).i32(1)));
  return { ...w, seller, buyer, s, mail };
}

test('stall: the seller receives the price minus tax and is told; tpoint is not taxed', () => {
  const h = sell(999);
  assert.equal(h.buyer.copper, 10000 - 999);
  assert.equal(h.seller.copper, 10000 + 950);
  assert.equal(h.seller.wallet.gold, 103);
  assert.ok(h.notices(h.s).some(t => /nhận 950 đồng \(đã trừ thuế 5%: 49 đồng\)/.test(t)), h.notices(h.s).join('|'));
  const [day] = h.ledger.summary().days;
  assert.deepEqual(day.transfers.stall, { count: 1, volume: 999, tax: 49 });
  assert.deepEqual(day.destroyed, { tax: 49 });
  h.ledger.sweep();
  assert.deepEqual(h.ledger.summary().days[0].created, {}, 'nothing is left unexplained');
});

test('stall: an offline seller reads the tax in the sale mail; the rate is read at call time', t => {
  withRate(t, 'stallTax', 0.1);
  const h = sell(1000, false);
  assert.equal(h.seller.copper, 10900);
  assert.match(h.mail.box(h.seller).list[0].body, /900 đồng.*đã trừ thuế 10%: 100 đồng/);
});

test('stall: a zero rate takes nothing and mentions no tax', t => {
  withRate(t, 'stallTax', 0);
  const h = sell(1000);
  assert.equal(h.seller.copper, 11000);
  assert.deepEqual(h.notices(h.s).filter(x => /thuế/.test(x)), []);
});

test('trade: copper from each side arrives minus tax, with a notice and a ledger entry', t => {
  withRate(t, 'tradeTax', 0.05);
  const a = role(1, 'An'), b = role(2, 'Bình'), pa = peer(a), pb = peer(b), w = world([a, b], [pa, pb]);
  const api = createTrade({ send: w.send, clients: w.clients, save: w.save, inventory: w.inventory, ledger: w.ledger });
  const op = (ws, code, fn) => api.handle(ws, 870, body(x => { x.u8(code); fn?.(x); }));
  op(pa, 1, x => x.i32(2));
  op(pb, 2, x => x.u8(1).i32(1));
  op(pa, 6, x => x.u8(1).f64(1000));
  op(pb, 6, x => x.u8(1).f64(200));
  op(pa, 9); op(pb, 9); op(pa, 10); op(pb, 10);
  assert.equal(a.copper, 10000 - 1000 + 190);
  assert.equal(b.copper, 10000 - 200 + 950);
  const received = p => w.packets.find(x => x.p === p && x.id === 877).b.readDoubleBE(1);
  assert.equal(received(pa), 190);
  assert.equal(received(pb), 950);
  assert.ok(w.notices(pb).some(x => x === 'Nhận 950 đồng từ An (đã trừ thuế 5%: 50 đồng).'), w.notices(pb).join('|'));
  const [day] = w.ledger.summary().days;
  assert.deepEqual(day.transfers.trade, { count: 2, volume: 1200, tax: 60 });
  assert.deepEqual(day.destroyed, { tax: 60 });
  w.ledger.sweep();
  assert.deepEqual(w.ledger.summary().days[0].created, {});
});

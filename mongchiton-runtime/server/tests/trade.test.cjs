const { test } = require('node:test'), assert = require('node:assert/strict');
const { Writer } = require('../src/network/codec.cjs');
const createTrade = require('../src/gameplay/trade.cjs');
const createInventory = require('../src/gameplay/inventory.cjs');

const body = fn => { const w = new Writer(); fn?.(w); return w.bytes(); };
const POTION = 900001, SWORD = 900101;          // stack 99 / stack 1
function peer(id, name, slots, extra = {}) {
  return { ready: true, readyState: 1, entity: { id }, role: { id, name, level: 20, scene: 20001, x: 10, y: 10,
    copper: 1000, wallet: { gold: 100, locked: 0 }, combat: { hp: 100 },
    inventory: { pages: 1, slots, cooldown: 0, originalCatalogVersion: 2 }, ...extra } };
}
function harness(peers, opts = {}) {
  const packets = [], clients = new Set(peers);
  let saves = 0, clock = 1000;
  const send = (p, id, fn) => packets.push({ p, id, b: body(fn) });
  const inventory = createInventory({ send, save: () => {} });
  const api = createTrade({ send, clients, save: () => { saves++; }, inventory, now: () => clock, ...opts });
  const op = (ws, code, fn) => api.handle(ws, 870, body(w => { w.u8(code); fn?.(w); }));
  const last = (id, who) => [...packets].reverse().find(x => x.id === id && (!who || x.p === who));
  return { api, packets, clients, inventory, op, last, saves: () => saves, tick: ms => { clock += ms; } };
}
// Request -> accept -> open.
function open(h, a, b) {
  h.op(a, 1, w => w.i32(b.role.id));
  assert.ok(h.last(871, b), 'the target gets the invite');
  h.op(b, 2, w => w.u8(1).i32(a.role.id));
  assert.ok(a.trade && a.trade === b.trade, 'both sides share one trade');
}
const result = p => ({ ok: p.b[0] === 1, msg: p.b[0] === 1 ? '' : p.b.toString('utf8', 3) });
const bag = r => r.inventory.slots.filter(it => it.slot >= 100).map(it => [it.id, it.count]).sort((x, y) => x[0] - y[0] || x[1] - y[1]);

test('a full trade swaps items and money in one step and saves once', () => {
  const a = peer(1, 'An', [{ slot: 100, id: SWORD, count: 1, dur: 7, durMax: 10 }]);
  const b = peer(2, 'Bình', [{ slot: 100, id: POTION, count: 30 }]);
  const h = harness([a, b]);
  open(h, a, b);
  const opened = h.last(872, a).b;
  assert.equal(opened.readInt32BE(0), 2);
  h.op(a, 4, w => w.i16(100).i16(0));
  h.op(a, 6, w => w.u8(1).f64(300));
  h.op(b, 4, w => w.i16(100).i16(0));
  h.op(b, 6, w => w.u8(2).f64(20));
  // S 873 Items: owner id, n, then the ItemStore record (slot, id, count, quality, flags).
  const items = h.last(873, b).b;
  assert.equal(items.readInt32BE(0), 2); assert.equal(items[4], 1);
  assert.equal(items.readInt32BE(7), POTION); assert.equal(items.readInt32BE(11), 30);
  assert.equal(items[16], 0, 'a tradeable instance is shown without the lock bit');
  // Confirm before both locks does nothing.
  h.op(a, 10); assert.equal(h.saves(), 0);
  h.op(a, 9); h.op(b, 9);
  assert.equal(h.last(876, b).b.readInt32BE(0), 2);
  h.op(a, 10);
  assert.equal(h.saves(), 0, 'one confirmation is not enough');
  h.op(b, 10);
  assert.equal(h.saves(), 1);
  assert.deepEqual(bag(a.role), [[POTION, 30]]);
  assert.deepEqual(bag(b.role), [[SWORD, 1]]);
  assert.equal(b.role.inventory.slots[0].dur, 7, 'the instance keeps its own state');
  assert.equal(a.role.copper, 700); assert.equal(b.role.copper, 1285, '300 minus the 5% trade tax');
  assert.equal(a.role.wallet.gold, 120); assert.equal(b.role.wallet.gold, 80);
  const got = h.last(877, a).b;
  assert.equal(got[0], 1); assert.equal(got.readDoubleBE(1), 0); assert.equal(got.readInt32BE(9), 20);
  assert.equal(a.trade, undefined); assert.equal(b.trade, undefined);
  // Repeated confirms after the commit change nothing.
  for (let i = 0; i < 3; i++) { h.op(a, 10); h.op(b, 10); h.op(a, 9); }
  assert.equal(h.saves(), 1);
  assert.deepEqual(bag(a.role), [[POTION, 30]]);
  assert.deepEqual(bag(b.role), [[SWORD, 1]]);
});

test('an item moved, used or split during the trade cancels it and nothing changes', () => {
  for (const tamper of [
    r => { r.inventory.slots[0].slot = 105; },                       // moved to another cell
    r => { r.inventory.slots[0].count -= 1; },                       // one potion used
    r => { r.inventory.slots.push({ slot: 101, id: POTION, count: 5 }); r.inventory.slots[0].count -= 5; }, // split
    r => { r.inventory.slots.length = 0; },                          // sold / destroyed
  ]) {
    const a = peer(1, 'An', [{ slot: 100, id: POTION, count: 20 }]), b = peer(2, 'Bình', []);
    const h = harness([a, b]);
    open(h, a, b);
    h.op(a, 4, w => w.i16(100).i16(0));
    h.op(a, 9); h.op(b, 9);
    const before = structuredClone(a.role.inventory);
    tamper(a.role);
    const tampered = structuredClone(a.role.inventory);
    h.op(a, 10); h.op(b, 10);
    assert.equal(h.saves(), 0);
    assert.deepEqual(a.role.inventory, tampered, 'the seller keeps what is left');
    assert.deepEqual(bag(b.role), [], 'the buyer gets nothing');
    assert.match(result(h.last(877, b)).msg, /thay đổi/);
    assert.notDeepEqual(before, tampered);
  }
});

test('the same stack cannot be offered twice and a locked offer never changes', () => {
  const a = peer(1, 'An', [{ slot: 100, id: POTION, count: 20 }]), b = peer(2, 'Bình', []);
  const h = harness([a, b]);
  open(h, a, b);
  h.op(a, 4, w => w.i16(100).i16(0));
  h.op(a, 4, w => w.i16(100).i16(0));
  assert.equal(a.trade.sides.get(a).items.length, 1);
  h.op(a, 9);
  h.op(a, 5, w => w.i16(100).i16(100));
  h.op(a, 6, w => w.u8(1).f64(999));
  assert.equal(a.trade.sides.get(a).items.length, 1);
  assert.equal(a.trade.sides.get(a).copper, 0);
  h.op(b, 9); h.op(a, 10); h.op(b, 10);
  assert.deepEqual(bag(b.role), [[POTION, 20]]);
  assert.deepEqual(bag(a.role), []);
});

test('bound items, money one does not have and mounts are refused', () => {
  const a = peer(1, 'An', [{ slot: 100, id: SWORD, count: 1, bind: true }]), b = peer(2, 'Bình', []);
  const h = harness([a, b]);
  open(h, a, b);
  h.op(a, 4, w => w.i16(100).i16(0));
  assert.equal(a.trade.sides.get(a).items.length, 0);
  assert.match(h.last(112, a).b.toString('utf8', 3), /khóa/);
  h.op(a, 6, w => w.u8(1).f64(1001));
  h.op(a, 6, w => w.u8(2).f64(101));
  h.op(a, 6, w => w.u8(1).f64(1.5));
  h.op(a, 6, w => w.u8(1).f64(-1));
  assert.equal(a.trade.sides.get(a).copper, 0); assert.equal(a.trade.sides.get(a).gold, 0);
  h.op(a, 7, w => w.i32(5));
  assert.match(h.last(112, a).b.toString('utf8', 3), /thú cưỡi/);
  // Money offered and then spent elsewhere fails the commit instead of going negative.
  h.op(a, 6, w => w.u8(1).f64(800));
  h.op(a, 9); h.op(b, 9);
  a.role.copper = 100;
  h.op(a, 10); h.op(b, 10);
  assert.equal(a.role.copper, 100); assert.equal(b.role.copper, 1000);
  assert.equal(result(h.last(877, a)).ok, false);
});

test('a full bag on either side rolls the whole swap back', () => {
  const full = Array.from({ length: 30 }, (_, i) => ({ slot: 100 + i, id: SWORD, count: 1 }));
  const a = peer(1, 'An', [{ slot: 100, id: SWORD, count: 1 }]), b = peer(2, 'Bình', full);
  const h = harness([a, b]);
  open(h, a, b);
  h.op(a, 4, w => w.i16(100).i16(0));
  h.op(a, 6, w => w.u8(1).f64(500));
  h.op(a, 9); h.op(b, 9);
  const before = [structuredClone(a.role), structuredClone(b.role)];
  h.op(a, 10); h.op(b, 10);
  assert.deepEqual(a.role.inventory, before[0].inventory);
  assert.deepEqual(b.role.inventory, before[1].inventory);
  assert.equal(a.role.copper, 1000); assert.equal(b.role.copper, 1000);
  assert.match(result(h.last(877, a)).msg, /không đủ chỗ/);
  assert.equal(h.saves(), 0);
});

test('a swap that frees the cell it needs still fits', () => {
  const fullA = Array.from({ length: 30 }, (_, i) => ({ slot: 100 + i, id: SWORD, count: 1 }));
  const fullB = Array.from({ length: 30 }, (_, i) => ({ slot: 100 + i, id: SWORD, count: 1 }));
  fullB[0] = { slot: 100, id: POTION, count: 3 };
  const a = peer(1, 'An', fullA), b = peer(2, 'Bình', fullB);
  const h = harness([a, b]);
  open(h, a, b);
  h.op(a, 4, w => w.i16(100).i16(0));
  h.op(b, 4, w => w.i16(100).i16(0));
  h.op(a, 9); h.op(b, 9); h.op(a, 10); h.op(b, 10);
  assert.equal(h.saves(), 1);
  assert.equal(a.role.inventory.slots.filter(it => it.id === POTION).length, 1);
  assert.equal(b.role.inventory.slots.filter(it => it.id === SWORD).length, 30);
});

test('disconnect, scene change, death and distance cancel an open trade', () => {
  const cases = {
    disconnect: (h, a) => { h.clients.delete(a); a.readyState = 3; },
    scene: (h, a) => { a.ready = false; },
    'new entity': (h, a) => { a.entity = { id: 1 }; },
    death: (h, a) => { a.role.combat.hp = 0; },
    distance: (h, a) => { a.role.x += 30; },
  };
  for (const [name, leave] of Object.entries(cases)) {
    const a = peer(1, 'An', [{ slot: 100, id: POTION, count: 20 }]), b = peer(2, 'Bình', []);
    const h = harness([a, b]);
    open(h, a, b);
    h.op(a, 4, w => w.i16(100).i16(0));
    h.op(a, 9); h.op(b, 9); h.op(b, 10);
    leave(h, a);
    h.api.tick(b);
    assert.equal(b.trade, undefined, name);
    assert.equal(a.trade, undefined, name);
    assert.equal(result(h.last(877, b)).ok, false, name);
    // A late confirm from the side still there does nothing.
    h.op(b, 10); h.op(a, 10);
    assert.deepEqual(bag(a.role), [[POTION, 20]], name);
    assert.deepEqual(bag(b.role), [], name);
    assert.equal(h.saves(), 0, name);
  }
});

test('invites need range, expire, and can be declined', () => {
  const a = peer(1, 'An', []), b = peer(2, 'Bình', []), c = peer(3, 'Chi', [], { x: 40 });
  const h = harness([a, b, c]);
  h.op(a, 1, w => w.i32(3));
  assert.equal(h.last(871, c), undefined, 'too far to invite');
  h.op(a, 1, w => w.i32(1));
  assert.equal(h.last(871, a), undefined, 'no trading with oneself');
  h.op(a, 1, w => w.i32(2));
  h.op(b, 2, w => w.u8(0).i32(1));
  assert.match(h.last(112, a).b.toString('utf8', 3), /từ chối/);
  h.op(b, 2, w => w.u8(1).i32(1));
  assert.equal(b.trade, undefined, 'an answered invite cannot be reused');
  h.op(a, 1, w => w.i32(2));
  h.tick(61000);
  h.op(b, 2, w => w.u8(1).i32(1));
  assert.equal(b.trade, undefined, 'an expired invite cannot be accepted');
  // Cancel tells both sides.
  h.op(a, 1, w => w.i32(2)); h.op(b, 2, w => w.u8(1).i32(1));
  h.op(b, 3);
  assert.equal(a.trade, undefined);
  assert.match(result(h.last(877, a)).msg, /Bình đã hủy/);
});

test('malformed trade bodies close the socket', () => {
  const a = peer(1, 'An', []), b = peer(2, 'Bình', []);
  const h = harness([a, b]);
  assert.throws(() => h.api.handle(a, 870, Buffer.alloc(0)));
  assert.throws(() => h.api.handle(a, 870, Buffer.from([1, 0, 0])));
  assert.throws(() => h.api.handle(a, 870, Buffer.from([10, 0])));
  assert.equal(h.api.handle(a, 870, Buffer.from([99])), true, 'unknown ops are ignored');
  assert.equal(h.api.handle(a, 871, Buffer.alloc(0)), false);
});

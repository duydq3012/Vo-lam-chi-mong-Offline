// Bag drag and sort keep bound and unbound stacks apart; equip only reaches body slots the client draws;
// Bùa Mở Quầy opens one more stall row up to the client's limit of 20.
const { test } = require('node:test'), assert = require('node:assert/strict');
const { Writer } = require('../src/network/codec.cjs');
const createInventory = require('../src/gameplay/inventory.cjs');
const createStall = require('../src/gameplay/stall.cjs');
const createMail = require('../src/gameplay/mail.cjs');

const body = fn => { const w = new Writer(); fn?.(w); return w.bytes(); };
const PILL = 900001;
function setup(slots, extra = {}) {
  const packets = [];
  const send = (p, id, fn) => packets.push({ p, id, b: body(fn) });
  const inv = createInventory({ send, save: () => {}, self: () => {}, sheet: () => {}, stats: () => ({ hp: 1 }) });
  const ws = { ready: true, role: { id: 1, name: 'Test', level: 200, copper: 0, wallet: { gold: 0, locked: 0 }, ...extra,
    inventory: { pages: 1, slots, cooldown: 0, originalCatalogVersion: 2 } } };
  return { inv, ws, packets, bag: () => ws.role.inventory.slots.filter(it => it.slot >= 100).map(({ slot, id, count, bind }) => ({ slot, id, count, bind: !!bind })) };
}
const notices = h => h.packets.filter(p => p.id === 112).map(p => p.b.toString('utf8', 3));

test('dragging a bound stack onto an unbound one of the same item swaps them instead of merging', () => {
  const h = setup([{ slot: 100, id: PILL, count: 50, bind: true }, { slot: 101, id: PILL, count: 1 }]);
  h.inv.handle(h.ws, 261, body(w => w.i16(100).u8(2).i16(101)));
  assert.deepEqual(h.bag().sort((a, b) => a.slot - b.slot), [
    { slot: 100, id: PILL, count: 1, bind: false }, { slot: 101, id: PILL, count: 50, bind: true }]);
  // Same flag still merges.
  h.ws.role.inventory.slots.push({ slot: 102, id: PILL, count: 4, bind: true });
  h.inv.handle(h.ws, 261, body(w => w.i16(102).u8(2).i16(101)));
  assert.deepEqual(h.bag().find(it => it.slot === 101), { slot: 101, id: PILL, count: 54, bind: true });
  assert.equal(h.bag().some(it => it.slot === 102), false);
});

test('sorting the bag merges only stacks with the same bind flag', () => {
  const h = setup([{ slot: 100, id: PILL, count: 1 }, { slot: 101, id: PILL, count: 50, bind: true },
    { slot: 102, id: PILL, count: 2 }, { slot: 103, id: PILL, count: 3, bind: true }]);
  h.inv.handle(h.ws, 264, body());
  const bag = h.bag();
  assert.equal(bag.length, 2);
  assert.equal(bag.find(it => !it.bind).count, 3);
  assert.equal(bag.find(it => it.bind).count, 53);
});

test('wedding jade halves and position-19 outfits are refused as equipment and stay in the bag', () => {
  const defs = new Map(createInventory.itemDefinitions.map(d => [d.id, d]));
  const ids = [60101, 7500141].filter(id => defs.get(id)?.kind === 2);
  assert.ok(ids.length, 'catalog holds the hidden-slot items');
  for (const id of ids) {
    const h = setup([{ slot: 100, id, count: 1 }]);
    h.inv.handle(h.ws, 261, body(w => w.i16(100).u8(1).i16(0)));
    assert.deepEqual(h.bag(), [{ slot: 100, id, count: 1, bind: false }], `item ${id} stays in the bag`);
    assert.match(notices(h).at(-1), /không phải trang bị/);
  }
  for (const p of [15, 16, 19, 0, 20, 21, 52]) assert.equal(createInventory.bodyPosition(p), false, `position ${p}`);
  for (const p of [1, 12, 14, 17, 18]) assert.equal(createInventory.bodyPosition(p), true, `position ${p}`);
});

test('a save wearing a piece in slot 15, 16 or 19 gets it back in the bag on load', () => {
  const h = setup([{ slot: 16, id: 60101, count: 1 }, { slot: 19, id: 7500141, count: 1 }, { slot: 1, id: 900101, count: 1 }, { slot: 100, id: PILL, count: 1 }]);
  h.inv.init(h.ws.role);
  const slots = h.ws.role.inventory.slots;
  assert.equal(slots.find(it => it.id === 60101).slot, 101);
  assert.equal(slots.find(it => it.id === 7500141).slot, 102);
  assert.equal(slots.find(it => it.id === 900101).slot, 1, 'regular worn gear stays on');
});

function stallHarness(slots, open) {
  const packets = [], roles = [];
  const send = (p, id, fn) => packets.push({ p, id, b: body(fn) });
  const inventory = createInventory({ send, save: () => {} });
  const mail = createMail({ send, clients: new Set(), roles: () => roles, save: () => {}, inventory });
  const ws = { ready: true, role: { id: 1, name: 'Seller', level: 20, copper: 0, wallet: { gold: 0, locked: 0 },
    inventory: { pages: 1, slots, cooldown: 0, originalCatalogVersion: 2 } } };
  roles.push(ws.role);
  const api = createStall({ send, clients: new Set([ws]), roles: () => roles, save: () => {}, inventory, mail });
  if (open !== undefined) api.state(ws.role).open = open;
  const use = (slot, count = 1) => api.handle(ws, 260, body(w => w.i32(createStall.EXPAND_ITEM).i16(slot).i32(count)));
  return { api, ws, packets, use, notices: () => notices({ packets }) };
}

test('Bùa Mở Quầy opens one more stall row per copy and is kept once the stall has 20', () => {
  const h = stallHarness([{ slot: 100, id: createStall.EXPAND_ITEM, count: 2, bind: true }]);
  assert.equal(h.use(100), true);
  assert.equal(h.api.state(h.ws.role).open, createStall.OPEN + 1);
  assert.equal(h.ws.role.inventory.slots.find(it => it.slot === 100).count, 1);
  const mine = h.packets.filter(p => p.id === createStall.S.Mine).at(-1).b;
  assert.equal(mine[mine.length - 1], createStall.OPEN + 1, 'S2140 carries the new row count');

  const full = stallHarness([{ slot: 100, id: createStall.EXPAND_ITEM, count: 1 }], createStall.OPEN_MAX);
  assert.equal(full.use(100), true);
  assert.equal(full.api.state(full.ws.role).open, createStall.OPEN_MAX);
  assert.equal(full.ws.role.inventory.slots.find(it => it.slot === 100).count, 1);
  assert.match(full.notices().at(-1), /tối đa 20/);

  // Using more copies than rows left consumes only what opens.
  const near = stallHarness([{ slot: 100, id: createStall.EXPAND_ITEM, count: 5 }], createStall.OPEN_MAX - 2);
  near.use(100, 5);
  assert.equal(near.api.state(near.ws.role).open, createStall.OPEN_MAX);
  assert.equal(near.ws.role.inventory.slots.find(it => it.slot === 100).count, 3);

  // Other items' C260 is left to the inventory handler; a slot without the charm changes nothing.
  const other = stallHarness([{ slot: 100, id: PILL, count: 1 }]);
  assert.equal(other.api.handle(other.ws, 260, body(w => w.i32(PILL).i16(100).i32(1))), false);
  other.use(100);
  assert.equal(other.api.state(other.ws.role).open, createStall.OPEN);
});

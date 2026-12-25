// Khoá / không khoá per item instance: rewards arrive bound, monster drops, shop goods and gold mall goods
// do not; the bag packet carries the real flag; bound and unbound stacks stay apart; NPC price halves.
const { test } = require('node:test'), assert = require('node:assert/strict');
const { Writer } = require('../src/network/codec.cjs');

function setup() {
  const packets = [], ws = { ready: true, readyState: 1, role: { id: 100001, name: 'BindTest', party: 1, head: 10, level: 20, sex: 0, scene: 20001, x: 45, y: 96, copper: 0, points: [0, 0, 100, 0] } };
  const game = require('../src/gameplay/gameplay.cjs')({ send: (_, id, fn) => { const w = new Writer(); fn(w); packets.push({ id, b: w.bytes() }); },
    clients: new Set([ws]), save: () => {}, world: { observers: () => [ws], add() {}, remove() {}, move() {} } });
  game.init(ws.role); ws.entity = { id: ws.role.id, scene: 20001, x: 45, y: 96, peer: ws };
  ws.role.inventory.slots = ws.role.inventory.slots.filter((it) => it.slot < 100);
  return { ws, game, packets, bag: () => ws.role.inventory.slots.filter((it) => it.slot >= 100) };
}

test('rewards are bound by default, explicit unbound grants are not, and the two never stack together', () => {
  const { ws, game, bag } = setup();
  try {
    assert.ok(game.inventory.grant(ws.role, 2014, 2));
    assert.ok(game.inventory.grant(ws.role, 2014, 3, false));
    assert.ok(game.inventory.grant(ws.role, 2014, 1));
    const stacks = bag().filter((it) => it.id === 2014);
    assert.equal(stacks.length, 2);
    assert.equal(stacks.find((it) => it.bind).count, 3);
    assert.equal(stacks.find((it) => !it.bind).count, 3);
  } finally { game.effects.close(); }
});

test('the bag packet carries each item\'s own khoá flag', () => {
  const { ws, game, packets } = setup();
  try {
    game.inventory.grant(ws.role, 2014, 1);
    game.inventory.grant(ws.role, 2015, 1, false);
    game.inventory.snapshot(ws);
    const b = packets.filter((p) => p.id === 241).at(-1).b;
    // u8 2, u8 pages, u16 n, then per item: i16 slot, i32 id, i32 count, u8 quality, u8 bind, tail.
    let p = 4;
    const flags = {};
    for (let i = 0; i < b.readUInt16BE(2); i++) {
      const id = b.readInt32BE(p + 2); flags[id] = b[p + 11];
      p += 12; p += 5; p += 1 + b[p]; p += 1 + b[p] * 5; p += 4; p += 1 + b[p] * 9; p += 3;
    }
    assert.deepEqual(flags, { 2014: 1, 2015: 0 });
  } finally { game.effects.close(); }
});

test('NPC buys an unbound item at full price and a bound one at half (shop goods arrive unbound)', () => {
  const ws = { role: { scene: 20001, x: 65, y: 57, copper: 10000 } };
  const inv = require('../src/gameplay/inventory.cjs')({ send: () => {}, save: () => {}, self: () => {}, sheet: () => {} });
  const call = (id, fn) => { const w = new Writer(); fn(w); inv.handle(ws, id, w.bytes()); };
  inv.init(ws.role);
  call(266, (w) => w.i32(1030));
  call(267, (w) => w.i32(1030).i32(900001).i32(10));
  const bought = ws.role.inventory.slots.find((it) => it.id === 900001 && it.slot >= 100);
  assert.equal(!!bought.bind, false, 'shop goods are not bound');
  const sale = require('../src/gameplay/inventory.cjs').itemDefinitions.find((d) => d.id === 900001).salePrice;
  ws.role.copper = 0;
  call(268, (w) => w.i32(1030).i32(900001).i32(10).i16(bought.slot));
  assert.equal(ws.role.copper, sale * 10);
  ws.role.inventory.slots.push({ slot: 120, id: 900001, count: 10, bind: true });
  call(268, (w) => w.i32(1030).i32(900001).i32(10).i16(120));
  assert.equal(ws.role.copper, sale * 10 + Math.floor(sale * 10 * 0.5));
});

test('gold mall goods are unbound, vàng khoá mall goods are bound', () => {
  const ws = { role: { scene: 20001, x: 65, y: 57, copper: 0 } };
  const inv = require('../src/gameplay/inventory.cjs')({ send: () => {}, save: () => {}, self: () => {}, sheet: () => {} });
  inv.init(ws.role);
  ws.role.wallet = { gold: 1e6, locked: 1e6 };
  const tabs = require('../../resolved-data/original-mall.json').tabs;
  const locked = tabs.find((t) => t.tab === 5)?.rows[0], gold = tabs.find((t) => t.tab !== 5 && t.rows.some((r) => r.itemId !== locked?.itemId))?.rows.find((r) => r.itemId !== locked?.itemId);
  assert.ok(locked && gold);
  const buy = (row) => inv.handle(ws, 841, new Writer().i32(row.id).i32(1).bytes());
  buy(gold); buy(locked);
  const bag = ws.role.inventory.slots.filter((it) => it.slot >= 100);
  assert.equal(!!bag.find((it) => it.id === gold.itemId)?.bind, false);
  assert.equal(bag.find((it) => it.id === locked.itemId)?.bind, true);
});

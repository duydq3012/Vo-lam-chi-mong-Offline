// Gear with stats past the i32 range (captured test pieces) must not break the character's packets.
const { test } = require('node:test'), assert = require('node:assert/strict');
const { Writer } = require('../src/network/codec.cjs');

test('wearing a piece with stats in the trillions keeps every stat inside the i32 wire range', () => {
  const packets = [], ws = { ready: true, readyState: 1, role: { id: 100002, name: 'BigGear', party: 1, head: 10, level: 30, sex: 0, scene: 20001, x: 45, y: 96, points: [0, 0, 0, 0] } };
  const game = require('../src/gameplay/gameplay.cjs')({ send: (_, id, fn) => { const w = new Writer(); fn(w); packets.push({ id, b: w.bytes() }); },
    clients: new Set([ws]), save: () => {}, world: { observers: () => [ws], add() {}, remove() {}, move() {} } });
  game.init(ws.role);
  ws.entity = { id: ws.role.id, scene: 20001, x: 45, y: 96, peer: ws };
  // Phong Lôi Phù (113901): attack/defence 6.9e12, hp 8.1e12 in the catalog, worn in its own position.
  ws.role.inventory.slots.push({ slot: 13, id: 113901, count: 1 });
  assert.doesNotThrow(() => { game.self(ws); game.sheet(ws); game.resources(ws); });
  const s = packets.find(p => p.id === 113).b;
  assert.equal(s.readInt32BE(2 + 16 + 4), 2 ** 31 - 1, 'max hp clamped');
});
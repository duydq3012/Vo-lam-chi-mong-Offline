// Về thành mua thuốc: treo máy that runs low on its potions goes to town, buys the best potion the role
// may use, comes back to its spot and fights on.
const { test } = require('node:test'), assert = require('node:assert/strict');
const { Writer } = require('../src/network/codec.cjs');

function setup({ copper = 10000, level = 20 } = {}) {
  const packets = [], ws = { ready: true, readyState: 1, role: { id: 100001, name: 'Restock', party: 1, head: 10, level, sex: 0, scene: 20003, x: 30, y: 40, copper, points: [0, 0, 100, 0] } };
  const game = require('../src/gameplay/gameplay.cjs')({ send: (_, id, fn) => { const w = new Writer(); fn(w); packets.push({ id, b: w.bytes() }); },
    clients: new Set([ws]), save: () => {}, world: { observers: () => [ws], add() {}, remove() {}, move() {} },
    transfer: (peer, scene) => { peer.role.scene = scene; peer.role.x = 1; peer.role.y = 1; return true; } });
  game.init(ws.role); ws.entity = { id: ws.role.id, scene: ws.role.scene, x: 30, y: 40, peer: ws };
  ws.role.inventory.slots = ws.role.inventory.slots.filter((it) => it.slot < 100).concat([{ slot: 100, id: 30101, count: 2 }]);
  ws.role.autoConfig = { ...require('../src/gameplay/auto.cjs').defaults(), isSupplyHP: 1 };
  const tick = () => { ws.restockNext = 0; game.restock.tick(ws); };
  const walkTo = () => { const p = packets.filter((x) => x.id === 1135).at(-1).b; ws.role.x = p.readInt16BE(0); ws.role.y = p.readInt16BE(2); };
  return { ws, game, packets, tick, walkTo };
}

test('low on HP potions while treo máy runs: town, merchant, buy the best usable potion, back to the spot, fight on', () => {
  const { ws, game, tick, walkTo } = setup();
  try {
    game.auto.handle(ws, 1121, Buffer.from([1]));
    assert.ok(ws.auto);
    tick();
    assert.ok(game.restock.active(ws)); assert.equal(ws.auto, null);
    tick();                                   // transfer to town
    assert.notEqual(ws.role.scene, 20003);
    tick(); walkTo();                         // walk to the drug merchant
    tick();                                   // buy
    const potion = ws.role.inventory.slots.find((it) => it.id === 30102);
    assert.equal(potion?.count, 100, 'Thủy Đơn: the strongest HP potion a level 20 may use');
    assert.equal(ws.role.copper, 10000 - 100 * 80);
    tick();                                   // transfer back
    assert.equal(ws.role.scene, 20003);
    tick(); walkTo();
    assert.deepEqual([ws.role.x, ws.role.y], [30, 40]);
    tick();
    assert.equal(game.restock.active(ws), false);
    assert.ok(ws.auto, 'treo máy resumed on the spot');
    tick();
    assert.equal(game.restock.active(ws), false, 'no second run straight after');
  } finally { game.effects.close(); }
});

test('no run when the option is off, when treo máy is off, or without the copper for a stock', () => {
  let s = setup();
  try {
    s.ws.role.autoConfig.isSupplyHP = 0;
    s.game.auto.handle(s.ws, 1121, Buffer.from([1]));
    s.tick(); assert.equal(s.game.restock.active(s.ws), false);
    s.ws.role.autoConfig.isSupplyHP = 1; s.game.auto.handle(s.ws, 1121, Buffer.from([0]));
    s.tick(); assert.equal(s.game.restock.active(s.ws), false);
  } finally { s.game.effects.close(); }
  s = setup({ copper: 50 });
  try {
    s.game.auto.handle(s.ws, 1121, Buffer.from([1]));
    s.tick();
    assert.equal(s.game.restock.active(s.ws), false);
    assert.ok(s.ws.auto, 'keeps fighting');
  } finally { s.game.effects.close(); }
});

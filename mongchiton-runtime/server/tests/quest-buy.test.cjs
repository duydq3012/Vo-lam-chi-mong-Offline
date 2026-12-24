// Self-play on a buy-at-shop main quest: C 1121 at the objective point buys the item from a merchant on the
// scene instead of starting auto-combat; without copper the buy is retried while auto runs.
const { test } = require('node:test'), assert = require('node:assert/strict');
const { Writer } = require('../src/network/codec.cjs');
const publisher = require('../src/data/publisher.cjs');
const createInventory = require('../src/gameplay/inventory.cjs');
const createQuestBuy = require('../src/gameplay/quest-buy.cjs');
const createTasks = require('../src/gameplay/tasks.cjs');

const present = publisher.present;
const catalog = createTasks.loadCatalog();
const quest = id => catalog.find(d => d.id === id);

function setup({ taskId, x, y, scene, copper, have = 0 }) {
  const packets = [], send = (_, id, fn) => { const w = new Writer(); fn(w); packets.push({ id, b: w.bytes() }); };
  const inv = createInventory({ send, save: () => {}, self: () => {}, sheet: () => {}, publisherShops: publisher.shops });
  const role = { id: 1, scene, x, y, copper, level: 30, inventory: { pages: 1, originalCatalogVersion: 2, slots: [] } };
  inv.init(role);
  const d = quest(taskId), v = d.objectives[0];
  if (have) inv.grant(role, v.id, have);
  const refreshed = [], stopped = [];
  // The quest-buy rule only needs the open objectives; counts come from the bag like tasks.cjs kind 3.
  const tasks = {
    openObjectives: r => {
      const held = r.inventory.slots.filter(it => it.id === v.id && it.slot >= 100).reduce((n, it) => n + it.count, 0);
      return held < v.need ? [{ task: d, objective: v, have: held }] : [];
    },
    refresh: ws => refreshed.push(ws),
  };
  let clock = 1000;
  const qb = createQuestBuy({ send, tasks, inventory: inv, stopAuto: ws => { stopped.push(ws); ws.auto = null; }, now: () => clock });
  const ws = { role, ready: true };
  const count = () => role.inventory.slots.filter(it => it.id === v.id).reduce((n, it) => n + it.count, 0);
  const notices = () => packets.filter(p => p.id === 112).map(p => p.b.subarray(3).toString());
  return { qb, ws, role, count, notices, refreshed, stopped, tick: ms => { clock += ms; }, v };
}

test('Mua Thuốc: starting auto at the objective point buys Linh Lộ instead of fighting', { skip: !present }, () => {
  const s = setup({ taskId: 4061, scene: 20001, x: 67, y: 57, copper: 100 });
  assert.equal(s.qb.onAutoStart(s.ws), true, 'the start packet is consumed, auto-combat does not start');
  assert.equal(s.count(), 1);
  assert.equal(s.role.copper, 80);
  assert.equal(s.refreshed.length, 1, 'the quest state is pushed right away');
  assert.match(s.notices()[0], /đã mua 1 Linh Lộ \(20 đồng\)/);
  assert.equal(s.qb.onAutoStart(s.ws), false, 'a second start does not buy again');
  assert.equal(s.role.copper, 80);
});

test('away from the objective point, or already holding the item, auto starts as usual', { skip: !present }, () => {
  const far = setup({ taskId: 4061, scene: 20001, x: 20, y: 20, copper: 100 });
  assert.equal(far.qb.onAutoStart(far.ws), false);
  assert.equal(far.role.copper, 100);
  const holding = setup({ taskId: 4061, scene: 20001, x: 67, y: 57, copper: 100, have: 1 });
  assert.equal(holding.qb.onAutoStart(holding.ws), false);
  assert.equal(holding.role.copper, 100);
});

test('without enough copper auto fights, then the buy is retried and auto stops once it succeeds', { skip: !present }, () => {
  const s = setup({ taskId: 5600, scene: 20002, x: 146, y: 107, copper: 10 });
  assert.equal(s.qb.onAutoStart(s.ws), false, 'auto-combat starts to earn copper');
  assert.match(s.notices()[0], /Cần 150 đồng/);
  s.ws.auto = {};
  s.tick(1000); s.qb.retry(s.ws);
  assert.equal(s.count(), 0, 'retries wait 3 s');
  s.role.copper = 200;
  s.tick(3000); s.qb.retry(s.ws);
  assert.equal(s.count(), 1);
  assert.equal(s.role.copper, 50);
  assert.equal(s.stopped.length, 1, 'auto stops so self-play walks to the hand-in NPC');
  assert.equal(s.notices().filter(t => /Cần/.test(t)).length, 1, 'the shortage notice is not repeated every retry');
});

test('Mua Đùi Gà: the item is bought on the scene, and Giả Ý Bính (named by the quest text) now sells it', { skip: !present }, () => {
  const s = setup({ taskId: 5400, scene: 20002, x: 108, y: 22, copper: 100 });
  assert.equal(s.qb.onAutoStart(s.ws), true);
  assert.equal(s.count(), 1);
  assert.equal(s.role.copper, 50);
  const packets = [], inv = createInventory({ send: (_, id, fn) => { const w = new Writer(); fn(w); packets.push({ id, b: w.bytes() }); },
    save: () => {}, self: () => {}, sheet: () => {}, publisherShops: publisher.shops });
  const role = { scene: 20002, x: 108, y: 19, copper: 0, inventory: { originalCatalogVersion: 2, slots: [] } };
  inv.init(role);
  const w = new Writer(); w.i32(1090); inv.handle({ role }, 266, w.bytes());
  const shop = packets.find(p => p.id === 246).b;
  assert.equal(shop.readUInt16BE(5), 1);
  assert.equal(shop.readInt32BE(7), 20005);
});

test('a full bag keeps the copper and tells the player', { skip: !present }, () => {
  const s = setup({ taskId: 5600, scene: 20002, x: 146, y: 107, copper: 1000 });
  const inv = s.role.inventory;
  for (let slot = 100; slot < 100 + inv.pages * 30; slot++)
    if (!inv.slots.some(it => it.slot === slot)) inv.slots.push({ id: 101111, count: 1, slot });
  assert.equal(s.qb.onAutoStart(s.ws), false);
  assert.equal(s.role.copper, 1000);
  assert.match(s.notices()[0], /Túi đồ đầy/);
});

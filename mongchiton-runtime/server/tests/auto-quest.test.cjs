// What auto-fight and self-play need from quests, the bag and the town.
const { test } = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const { Writer } = require('../src/network/codec.cjs');
const { World } = require('../src/world/world.cjs');
const createTasks = require('../src/gameplay/tasks.cjs');
const buffs = require('../src/gameplay/item-buffs.cjs');
const { defaults } = require('../src/gameplay/auto.cjs');

const recorder = () => {
  const packets = [];
  return { packets, send: (_, id, fn) => { const w = new Writer(); fn(w); packets.push({ id, b: w.bytes() }); },
    last: (id) => packets.filter((p) => p.id === id).at(-1) };
};

test('tasks report which monsters and items an unfinished objective still needs', () => {
  const defs = [{ id: 1, type: 1, name: 'q', acceptNpc: { id: 7, sceneId: 1 }, endNpc: { id: 7, sceneId: 1 }, rewards: [], objectives: [
    { kind: 1, id: 50, need: 2, sceneId: 1 }, { kind: 1, id: 60, need: 1, sceneId: 2 },
    { kind: 3, id: 900, need: 1, sceneId: 1, drop: { monsters: [70], chance: 1 } }, { kind: 3, id: 901, need: 1, sceneId: 1 }] }];
  const t = createTasks({ definitions: defs, send: () => {}, save: () => {}, scenes: new Map(), inventory: {},
    questDrops: [{ sceneId: 1, cfgId: 80, item: 901 }, { sceneId: 2, cfgId: 81, item: 901 }] });
  const role = { scene: 1, inventory: { slots: [] }, tasks: { active: { 1: { counts: [0, 0, 0, 0] } }, completed: {} } };
  assert.deepEqual([...t.targets(role)].sort(), [50, 70, 80]);
  assert.ok(t.needsItem(role, 900));
  role.tasks.active[1].counts[0] = 2;
  role.inventory.slots.push({ id: 900, slot: 100, count: 1 });
  assert.deepEqual([...t.targets(role)], [80]);
  assert.ok(!t.needsItem(role, 900));
});

test('a finished quest reads "ready" below endLevel, while the hand-in stays gated', () => {
  const { packets, send, last } = recorder(), npc = { id: 7, x: 10, y: 10 };
  const defs = [{ id: 1, type: 1, name: 'q', endLevel: 8, acceptNpc: { id: 7, sceneId: 1 }, endNpc: { id: 7, sceneId: 1 }, rewards: [], objectives: [] }];
  const t = createTasks({ definitions: defs, send, save: () => {}, scenes: new Map([[1, { npcs: [npc] }]]), inventory: {}, reward: () => {}, onChange: () => {} });
  const ws = { ready: true, role: { level: 5, scene: 1, x: 10, y: 10 } };
  t.handle(ws, 302, new Writer().i32(7).i32(1).bytes());
  assert.equal(last(322).b[4], 2);
  t.handle(ws, 304, new Writer().i32(7).i32(1).bytes());
  assert.ok(ws.role.tasks.active[1], 'hand-in refused');
  assert.ok(packets.some((p) => p.id === 323));
});

test('the seller of a quest item sends shopNeed=1, with or without quest rows of its own', () => {
  const q = require('../data/tasks.json').find((d) => d.id === 4061), seller = q.acceptNpc;
  const scenes = require('../src/world/scene-layers.cjs').loadScenes(path.join(__dirname, '../../resolved-data/scene')).scenes;
  const { send, last } = recorder();
  let tasks;
  const inventory = require('../src/gameplay/inventory.cjs')({ send, save: () => {}, self: () => {}, sheet: () => {},
    publisherShops: require('../src/data/shops.cjs').shops, needsItem: (r, id) => tasks.needsItem(r, id) });
  tasks = createTasks({ send, save: () => {}, scenes, inventory });
  const ws = { ready: true, role: { id: 1, level: 5, party: 1, scene: seller.sceneId, x: seller.x, y: seller.y, tasks: { active: {}, completed: {} } } };
  inventory.init(ws.role);
  const npc = scenes.get(seller.sceneId).npcs.find((n) => n.id === seller.id);
  const talk = () => { const b = new Writer().i32(seller.id).bytes(); if (!tasks.handle(ws, 300, b)) assert.fail('the seller has quest rows here'); };
  assert.equal(inventory.shopNeed(ws.role, npc), 0);
  ws.role.tasks.active[4061] = { counts: [0] };
  assert.equal(inventory.shopNeed(ws.role, npc), 1);
  talk();
  assert.equal(last(320).b.at(-1), 1);
  ws.role.inventory.slots.push({ id: 30301, slot: 110, count: 1 });
  assert.equal(inventory.shopNeed(ws.role, npc), 0, 'item already held');
});

test('every collect objective on a map has a drop source or a merchant, and the local drops use real spawns', () => {
  const defs = require('../data/tasks.json'), questDrops = require('../../resolved-data/publisher/quest-drops.json');
  const sold = new Set([...require('../src/data/shops.cjs').shops.values()].flat());
  const dead = [];
  for (const d of defs) for (const o of d.objectives)
    if (o.kind === 3 && o.sceneId && !o.drop?.monsters?.length && !sold.has(o.id)
      && !questDrops.some((q) => q.item === o.id && q.sceneId === o.sceneId)) dead.push(`${d.id}:${o.id}`);
  assert.deepEqual(dead, []);
  const verify = require('../src/gameplay/quest-spawns.cjs').DEFAULT_VERIFY;
  const items = new Set(require('../src/gameplay/inventory.cjs').itemDefinitions.map((i) => i.id));
  for (const [id, item] of [[16227, 20213], [17843, 20025]]) {
    const o = defs.find((d) => d.id === id).objectives.find((v) => v.id === item);
    assert.equal(o.drop.source, 'local');
    assert.ok(items.has(item));
    for (const cfg of o.drop.monsters) assert.ok(verify(cfg), `monster ${cfg} has captured data`);
    const role = { level: 99, scene: o.sceneId, inventory: { pages: 1, slots: [] }, tasks: { active: {}, completed: {} } };
    const t = createTasks({ definitions: defs, send: () => {}, save: () => {}, scenes: new Map(), random: () => 0,
      inventory: { grant: (r, gid, n) => (r.inventory.slots.push({ id: gid, slot: 100, count: n }), true), snapshot: () => {} } });
    const ws = { ready: true, role };
    t.event(ws, 1, o.drop.monsters[0], o.sceneId);
    assert.equal(role.inventory.slots.length, 0, 'no drop without the quest');
    role.tasks.active[id] = { counts: defs.find((d) => d.id === id).objectives.map(() => 0) };
    t.event(ws, 1, o.drop.monsters[0], o.sceneId);
    t.event(ws, 1, o.drop.monsters[0], o.sceneId);
    assert.deepEqual(role.inventory.slots.map((s) => [s.id, s.count]), [[item, 1]]);
  }
});

test('auto pills: only the x2 pills, only while no pill of that kind is running', () => {
  const role = { inventory: { slots: [1101, 1102, 1216].map((id, i) => ({ id, slot: 100 + i, count: 1 })) }, combat: { effects: {} } };
  const config = { ...defaults(), isAutoUseCharExp: 1, isAutoUseCharZhenqi: 1 };
  assert.deepEqual(buffs.autoPills(role, config).map((i) => i.id), [1101, 1102]);
  assert.deepEqual(buffs.autoPills(role, defaults()), []);
  role.combat.effects[1217] = { until: Date.now() + 1000 };
  assert.deepEqual(buffs.autoPills(role, config).map((i) => i.id), [1102]);
  role.combat.effects[1102] = { until: Date.now() + 1000 };
  assert.deepEqual(buffs.autoPills(role, config), []);
});

function game(role) {
  const { packets, send } = recorder(), world = new World({ enter: () => {}, leave: () => {} });
  const ws = { ready: true, readyState: 1, role: { id: 100001, party: 1, head: 10, level: 20, scene: 20001, x: 85, y: 92, ...role } };
  const enter = () => { ws.entity = { id: ws.role.id, scene: ws.role.scene, x: ws.role.x, y: ws.role.y, peer: ws }; world.add(ws.entity); };
  const g = require('../src/gameplay/gameplay.cjs')({ send, save: () => {}, world, clients: new Set([ws]),
    transfer: (_, scene) => { g.auto.stop(ws); world.remove(ws.entity); ws.ready = false; Object.assign(ws.role, { scene, x: 100, y: 100 }); return true; } });
  g.init(ws.role); enter();
  return { g, ws, packets, arrive: () => { ws.ready = true; enter(); g.tick(ws); } };
}

test('auto-fight uses the x2 pills from the bag and leaves them alone while they run', () => {
  const s = game();
  try {
    s.g.inventory.grant(s.ws.role, 1101, 2);
    s.g.inventory.grant(s.ws.role, 1102, 2);
    s.ws.role.autoConfig = { ...defaults(), isAutoUseCharExp: 1, isAutoUseCharZhenqi: 1 };
    s.g.auto.handle(s.ws, 1121, Buffer.from([1]));
    s.g.auto.tick(s.ws); s.g.auto.tick(s.ws);
    const left = (id) => s.ws.role.inventory.slots.find((i) => i.id === id).count;
    assert.deepEqual([left(1101), left(1102)], [1, 1]);
    assert.ok(s.ws.role.combat.effects[1101] && s.ws.role.combat.effects[1102]);
  } finally { s.g.effects.close(); }
});

test('when auto time runs out with isAfkOverComeback the role returns to town and sits', async () => {
  const s = game();
  try {
    s.ws.role.autoConfig = { ...defaults(), isAfkOverComeback: 1 };
    s.g.auto.handle(s.ws, 1121, Buffer.from([1]));
    s.ws.auto.deadline = 0;
    s.g.auto.tick(s.ws);
    assert.equal(s.ws.role.scene, 20002);
    assert.ok(!s.ws.role.meditating, 'not before the client has loaded the town');
    s.arrive();
    assert.equal(s.ws.role.meditating, true);
  } finally { s.g.effects.close(); }
});

test('an item said to come from beating the quest boss drops from that boss, which comes back until it is held', () => {
  const defs = require('../data/tasks.json');
  const role = { level: 70, scene: 20011, x: 37, y: 56, inventory: { pages: 1, slots: [] }, tasks: { active: {}, completed: {} } };
  const t = createTasks({ definitions: defs, send: () => {}, save: () => {}, scenes: new Map(), random: () => 0.99,
    inventory: { grant: (r, gid, n) => (r.inventory.slots.push({ id: gid, slot: 100, count: n }), true), snapshot: () => {} } });
  const quest = t.definitions.find((d) => d.id === 17920);
  assert.deepEqual(quest.objectives[1].drop, { monsters: [1565], chance: 1, source: 'local' });
  const gained = t.definitions.filter((d) => d.objectives.some((o, i) => o.drop && !defs.find((r) => r.id === d.id).objectives[i].drop));
  assert.deepEqual(gained.map((d) => d.id), [14809, 16204, 16288, 17920, 17921, 17922]);
  const ws = { ready: true, role };
  role.tasks.active[17920] = { counts: [1, 0] };             // the boss was beaten before the drop existed
  const spawns = require('../src/gameplay/quest-spawns.cjs')({ send: () => {}, world: {}, actors: () => new Map(),
    placeKey: () => 20011, definitions: t.definitions });
  assert.ok(spawns.wanted(ws).has(1565), 'the boss is wanted again while the item is missing');
  t.event(ws, 1, 1565, 20011);
  assert.deepEqual(role.inventory.slots.map((s) => [s.id, s.count]), [[20262, 1]]);
  assert.ok(!spawns.wanted(ws).has(1565), 'no boss once the item is held');
});
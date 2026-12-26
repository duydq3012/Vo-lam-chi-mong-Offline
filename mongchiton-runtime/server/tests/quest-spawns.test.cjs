const { test } = require('node:test'), assert = require('node:assert/strict');
const create = require('../src/gameplay/quest-spawns.cjs');

const SCENE = 20001;
// A kill quest and a collect quest, both gated to SCENE.
const defs = [
  { id: 100, objectives: [{ kind: 1, id: 1000, need: 2, sceneId: SCENE }] },
  { id: 200, objectives: [{ kind: 3, id: 9298, need: 3, sceneId: SCENE, drop: { monsters: [1030], chance: 0.6 } }] },
];
const VERIFY = cfgId => ({ 1000: { cfgId: 1000, name: 'Cáo Trắng', level: 5, model: 186, maxHp: 300 },
  1030: { cfgId: 1030, name: 'Hươu', level: 6, model: 255, maxHp: 500 } }[cfgId] || null);

function makeWorld() {
  const instances = new Map();
  const inst = key => { if (!instances.has(key)) instances.set(key, { entities: new Map() }); return instances.get(key); };
  return { instances,
    add(e) { const k = e.place ?? e.scene; inst(k).entities.set(e.id, e); },
    remove(e) { const i = instances.get(e.place ?? e.scene); if (i && i.entities.get(e.id) === e) i.entities.delete(e.id); } };
}
function setup(active = {}) {
  const dummies = new Map([[SCENE, new Map()]]);
  const grid = { w: 200, h: 200, solid: () => false };
  const world = makeWorld();
  const q = create({ send: () => {}, world, collision: { maps: new Map([[SCENE, grid]]) }, save: () => {},
    actors: key => dummies.get(key), placeKey: ws => ws.role.scene, definitions: defs, verify: VERIFY,
    rewards: row => ({ ...row, exp: 100, copper: 10 }) });
  const role = { id: 7, scene: SCENE, x: 50, y: 50, inventory: { pages: 10, slots: [] }, tasks: { active: active } };
  const ws = { ready: true, role, entity: { id: 7, scene: SCENE, x: 50, y: 50, peer: {} } };
  return { q, ws, role, dummies, world };
}
const liveQuestMobs = (dummies) => [...dummies.get(SCENE).values()].filter(a => a.questOwner);

test('a kill quest spawns its target monster next to the questing player, private to that player', () => {
  const { q, ws, dummies, world } = setup({ 100: { counts: [0] } });
  q.reconcile(ws);
  const mobs = liveQuestMobs(dummies);
  assert.equal(mobs.length, 1, 'one quest monster spawned');
  const m = mobs[0];
  assert.equal(m.cfgId, 1000); assert.equal(m.name, 'Cáo Trắng'); assert.equal(m.model, 186); assert.equal(m.hp, 300);
  assert.ok(m.id >= 1_800_000_000 && m.id <= 1_899_999_999, 'id in the quest-spawn range');
  assert.equal(m.entity.private, ws.entity, 'entity is private to the owner, so world.show hides it from others');
  assert.ok(world.instances.get(SCENE).entities.has(m.id), 'added to the world');
  assert.ok(Number.isInteger(m.x) && Number.isInteger(m.y), 'placed on a tile');
});

test('idempotent: reconciling again does not spawn a duplicate', () => {
  const { q, ws, dummies } = setup({ 100: { counts: [0] } });
  q.reconcile(ws); q.reconcile(ws);
  assert.equal(liveQuestMobs(dummies).length, 1);
});

test('no quest spawn when the target is already a normal monster on the scene', () => {
  const { q, ws, dummies } = setup({ 100: { counts: [0] } });
  dummies.get(SCENE).set(123, { id: 123, cfgId: 1000, x: 60, y: 60, hp: 300 }); // a normal spawn, no questOwner
  q.reconcile(ws);
  assert.equal(liveQuestMobs(dummies).length, 0, 'the normal monster satisfies the objective');
});

test('no quest spawn for a player who does not hold the quest', () => {
  const { q, ws, dummies } = setup({});
  q.reconcile(ws);
  assert.equal(liveQuestMobs(dummies).length, 0);
});

test('a collect quest spawns the named drop monster, and it is cleaned up once gathered', () => {
  const { q, ws, role, dummies, world } = setup({ 200: { counts: [0] } });
  q.reconcile(ws);
  const m = liveQuestMobs(dummies)[0];
  assert.equal(m.cfgId, 1030, 'spawns the collect drop source');
  // Gather enough of the collect item; the spawn is no longer wanted.
  role.inventory.slots.push({ id: 9298, slot: 100, count: 3 });
  q.reconcile(ws);
  assert.equal(liveQuestMobs(dummies).length, 0, 'despawned after the objective is satisfied');
  assert.ok(!world.instances.get(SCENE) || !world.instances.get(SCENE).entities.has(m.id), 'removed from the world');
});

test('kill objective completion and quest removal both clean up the spawn', () => {
  const { q, ws, role, dummies } = setup({ 100: { counts: [0] } });
  q.reconcile(ws);
  assert.equal(liveQuestMobs(dummies).length, 1);
  role.tasks.active[100].counts[0] = 2;          // objective complete
  q.reconcile(ws);
  assert.equal(liveQuestMobs(dummies).length, 0, 'despawned when the kill count is met');
  // Re-accept, then abandon.
  role.tasks.active[100] = { counts: [0] }; q.reconcile(ws);
  assert.equal(liveQuestMobs(dummies).length, 1);
  delete role.tasks.active[100]; q.logout(ws);
  assert.equal(liveQuestMobs(dummies).length, 0, 'logout clears all spawns');
});

test('a target monster with no verified data is skipped, never invented', () => {
  const noData = [{ id: 300, objectives: [{ kind: 1, id: 4242, need: 1, sceneId: SCENE }] }];
  const dummies = new Map([[SCENE, new Map()]]);
  const world = makeWorld();
  const q = create({ send: () => {}, world, collision: { maps: new Map([[SCENE, { w: 200, h: 200, solid: () => false }]]) },
    save: () => {}, actors: key => dummies.get(key), placeKey: ws => ws.role.scene, definitions: noData, verify: VERIFY,
    rewards: row => row });
  const ws = { ready: true, role: { id: 7, scene: SCENE, x: 50, y: 50, inventory: { slots: [] }, tasks: { active: { 300: { counts: [0] } } } }, entity: { id: 7 } };
  q.reconcile(ws);
  assert.equal([...dummies.get(SCENE).values()].length, 0, 'unverified cfgId 4242 is never spawned');
});

test('DEFAULT_VERIFY falls back to the play.volamcm.com reference models for quest-only monsters', () => {
  const { DEFAULT_VERIFY } = create;
  // 1562 "Độc Hồ Thủ" is an elite quest target with no captured open-world data and no field spawn
  // anywhere, so without the fallback its quests could never be completed.
  const t = DEFAULT_VERIFY(1562);
  assert.ok(t, '1562 resolves through the volamcm reference-model fallback');
  assert.equal(t.modelSource, 'play.volamcm.com', 'provenance is recorded, not laundered');
  assert.ok(t.model > 0 && t.maxHp > 0, 'real model and HP come from the reference models');
  assert.ok(t.level > 1, 'the level is taken from the quest that targets it, not a bare default');
  // A genuinely unknown cfgId still resolves to nothing (the fallback does not invent monsters).
  assert.equal(DEFAULT_VERIFY(424242), null, 'an unknown cfgId is still never invented');
  // Every publisher quest kill-target must resolve, so none of the 507 is unfinishable.
  const defs = require('../data/tasks.json').filter(d => d.source === 'publisher');
  for (const d of defs) for (const o of d.objectives) if (o.kind === 1)
    assert.ok(DEFAULT_VERIFY(o.id), `publisher quest ${d.id} kill target ${o.id} must resolve`);
});

test('the spawn stands at the objective point, or the nearest walkable tile, and beside the player as a last resort', () => {
  const at = (x, y, solid = () => false) => {
    const dummies = new Map([[SCENE, new Map()]]);
    const q = create({ send: () => {}, world: makeWorld(), collision: { maps: new Map([[SCENE, { w: 200, h: 200, solid }]]) },
      actors: key => dummies.get(key), placeKey: ws => ws.role.scene, verify: VERIFY, rewards: row => row,
      definitions: [{ id: 100, objectives: [{ kind: 1, id: 1000, need: 2, sceneId: SCENE, x, y }] }] });
    const ws = { ready: true, role: { id: 7, scene: SCENE, x: 50, y: 50, tasks: { active: { 100: { counts: [0] } } } }, entity: { id: 7 } };
    q.reconcile(ws); q.reconcile(ws);
    const mobs = liveQuestMobs(dummies);
    assert.equal(mobs.length, 1);
    return mobs[0];
  };
  const m = at(120, 130);
  assert.deepEqual([m.x, m.y, m.spawnX, m.spawnY], [120, 130, 120, 130]);
  const beside = at(120, 130, (x, y) => x === 120 && y === 130);
  assert.equal(Math.max(Math.abs(beside.x - 120), Math.abs(beside.y - 130)), 1);
  const fallback = at(120, 130, x => x > 90);
  assert.equal(Math.max(Math.abs(fallback.x - 50), Math.abs(fallback.y - 50)), 1);
});

test('a quest spawn fought alone gets at most ten times the HP of field monsters of its level', () => {
  const { questHp, HP_CAP_FACTOR } = require('../src/gameplay/quest-spawns.cjs');
  const path = require('node:path');
  const root = path.join(__dirname, '../..');
  const { loadScenes } = require('../src/world/scene-layers.cjs');
  const { CollisionMaps } = require('../src/map/collision.cjs');
  const collision = new CollisionMaps(loadScenes(path.join(root, 'resolved-data/scene')).scenes, path.join(root, 'resolved-data/map'));
  assert.equal(HP_CAP_FACTOR, 10);
  // Quách Phù (quest 13600, level 60) comes with a dungeon boss's 1,476,001 HP.
  const capped = questHp(1476001, 60, collision);
  assert.ok(capped < 1476001 && capped >= 10 * 5000 && capped <= 10 * 15000, `capped to ${capped}`);
  // A spawn that is already weaker than the cap keeps its own HP.
  assert.equal(questHp(1494, 22, collision), 1494);
});

test('a field elite above the HP cap gets a private capped copy for the quest holder and keeps its own HP', () => {
  const path = require('node:path');
  const root = path.join(__dirname, '../..');
  const { loadScenes } = require('../src/world/scene-layers.cjs');
  const { CollisionMaps } = require('../src/map/collision.cjs');
  const collision = new CollisionMaps(loadScenes(path.join(root, 'resolved-data/scene')).scenes, path.join(root, 'resolved-data/map'));
  // Quest 14809 wants 30 Hào Khách Tinh Anh (cfgId 1647), a level-78 Chung Nam Sơn field elite of 5,000,000 HP.
  const SCENE_CNS = 20012, elite = { id: 1647, cfgId: 1647, name: 'Hào Khách Tinh Anh', level: 78, model: 196, maxHp: 5000000, hp: 5000000, x: 26, y: 80 };
  const field = new Map([[elite.id, elite]]);
  const q = create({ send: () => {}, world: makeWorld(), collision, save: () => {}, actors: () => field, placeKey: ws => ws.role.scene,
    definitions: [{ id: 14809, objectives: [{ kind: 1, id: 1647, need: 30, sceneId: SCENE_CNS, x: 32, y: 75 }] }],
    verify: () => ({ cfgId: 1647, name: 'Hào Khách Tinh Anh', level: 72, model: 196, maxHp: 5000000 }), rewards: row => ({ ...row }) });
  const role = { id: 7, scene: SCENE_CNS, x: 32, y: 75, inventory: { pages: 10, slots: [] }, tasks: { active: { 14809: { counts: [13] } } } };
  const ws = { ready: true, role, entity: { id: 7, scene: SCENE_CNS, x: 32, y: 75, peer: {} } };
  q.reconcile(ws);
  const copy = [...field.values()].find(a => a.questOwner === ws);
  assert.ok(copy, 'the quest holder gets a private copy');
  assert.ok(copy.maxHp < 500000, `copy HP capped to ${copy.maxHp}`);
  assert.equal(elite.maxHp, 5000000, 'the field elite keeps its observed HP');
  q.reconcile(ws);
  assert.equal([...field.values()].filter(a => a.questOwner).length, 1, 'no duplicate copy');
});

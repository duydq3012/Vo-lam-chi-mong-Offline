// Kill objectives whose captured point is far from every spawn of their monster are aimed, as sent to the
// client, at the nearest spawn (tasks.cjs aimAtSpawns), so self-play fights where the monsters are.
const { test } = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const create = require('../src/gameplay/tasks.cjs');
const { loadScenes } = require('../src/world/scene-layers.cjs'), { CollisionMaps } = require('../src/map/collision.cjs');

const npc = { id: 7, name: 'NPC', sceneId: 1, sceneName: 'Map', x: 10, y: 10 };
const base = { id: 100, type: 1, name: 'Fixture', level: 5, canAbandon: true, acceptNpc: npc, endNpc: npc, rewards: [], exp: 50, copper: 10 };

test('a kill objective far from every spawn of its monster is aimed at the nearest spawn; a near one keeps its point', () => {
  const spots = (scene) => (scene === 1 ? [{ cfgId: 90, x: 60, y: 10 }, { cfgId: 90, x: 80, y: 10 }, { cfgId: 91, x: 12, y: 10 }] : []);
  const far = { ...base, objectives: [{ kind: 1, id: 90, need: 2, sceneId: 1, x: 10, y: 10 }] };
  const near = { ...base, id: 102, objectives: [{ kind: 1, id: 91, need: 2, sceneId: 1, x: 10, y: 10 }] };
  const [a, b] = create.aimAtSpawns([far, near], spots);
  assert.deepEqual([a.objectives[0].x, a.objectives[0].y], [60, 10]);
  assert.equal(b, near, 'unchanged definitions are kept as they are');
  assert.equal(far.objectives[0].x, 10, 'the catalog object is not mutated');
});

test('every captured kill objective with a field spawn points within 15 tiles of one', () => {
  const root = path.join(__dirname, '..', '..');
  const scenes = loadScenes(path.join(root, 'resolved-data', 'scene')).scenes;
  const maps = new CollisionMaps(scenes, path.join(root, 'resolved-data', 'map'));
  const cache = new Map();
  const spots = (id) => { if (!cache.has(id)) cache.set(id, scenes.has(id) ? require('../src/gameplay/monsters.cjs').spawns(id, maps.maps.get(id)) : []); return cache.get(id); };
  const defs = create.aimAtSpawns(create.loadCatalog(), spots);
  const quest = defs.find((d) => d.id === 11300).objectives[0];
  assert.ok(Math.max(Math.abs(quest.x - 52), Math.abs(quest.y - 106)) <= 15, 'Công Thành Chiến aims at the Đao Binh');
  for (const d of defs) for (const v of d.objectives) {
    if (v.kind !== 1 || !v.sceneId) continue;
    const s = spots(v.sceneId).filter((m) => m.cfgId === v.id);
    if (!s.length) continue;
    assert.ok(Math.min(...s.map((m) => Math.max(Math.abs(m.x - v.x), Math.abs(m.y - v.y)))) <= 15, d.id + ' ' + d.name);
  }
});

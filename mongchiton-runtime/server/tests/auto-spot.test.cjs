const { test } = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const autoSpot = require('../src/gameplay/auto-spot.cjs');
const { loadScenes } = require('../src/world/scene-layers.cjs');
const { CollisionMaps } = require('../src/map/collision.cjs');

const root = path.join(__dirname, '../..');
const collision = new CollisionMaps(loadScenes(path.join(root, 'resolved-data/scene')).scenes, path.join(root, 'resolved-data/map'));

test('the spot is a real, walkable field spawn near the role level on its own map', () => {
  const find = autoSpot({ collision }), spawns = require('../src/gameplay/monsters.cjs').spawns;
  const spot = find({ level: 6, scene: 20001, x: 85, y: 92 });
  assert.equal(spot.sceneId, 20001);
  assert.ok(spot.level >= 1 && spot.level <= 8, `level ${spot.level}`);
  assert.ok(!collision.maps.get(20001).solid(spot.x, spot.y));
  assert.ok(spawns(20001, collision.maps.get(20001)).some((m) => m.cfgId === spot.monsterId && m.x === spot.x && m.y === spot.y && m.name === spot.name));
});

// A small synthetic world: 1 (start) - 2 (open) - 3 (level 30), and 4 is a dungeon.
const world = [
  { id: 1, trans: [{ target: 2 }, { target: 4 }] },
  { id: 2, levelLimit: 10, trans: [{ target: 3 }] },
  { id: 3, levelLimit: 30, trans: [] },
  { id: 4, isFuben: true, trans: [] },
];
const rows = { 1: [[1000, 2]], 2: [[2000, 20]], 3: [[3000, 31]], 4: [[4000, 20]] };
const spawns = (scene) => rows[scene].map(([cfgId, level]) => ({ cfgId, level, x: 5, y: 5, exp: 1, name: 'm' + cfgId }));
const find = autoSpot({ collision: { maps: new Map() }, world, spawns });
const at = (level, scene = 1) => find({ level, scene, x: 1, y: 1 });

test('the spot search walks only portals the role level opens and never into a dungeon', () => {
  assert.equal(at(3).monsterId, 1000, 'own map first');
  assert.equal(at(22).monsterId, 2000, 'the next map when the own one is too weak');
  assert.equal(at(31).monsterId, 3000);
  assert.equal(at(29).monsterId, 2000, 'map 3 is still closed, so the strongest reachable below');
  assert.equal(at(9).monsterId, 1000, 'map 2 is closed below level 10');
  assert.equal(at(20, 4), null, 'no search from inside a dungeon');
});
test('bosses are never suggested', () => {
  const picky = autoSpot({ collision: { maps: new Map() }, world, spawns, isBoss: (m) => m.cfgId === 2000 });
  assert.equal(picky({ level: 20, scene: 1, x: 1, y: 1 }).monsterId, 1000);
});

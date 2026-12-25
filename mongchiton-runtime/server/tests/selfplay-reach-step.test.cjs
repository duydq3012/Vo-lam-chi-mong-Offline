// The self-play step picker (main.js H_), run from the served, patched client: a quest step the server
// completes when the player stands at a point (objective kind 52/53, tasks.cjs "reach") must send the
// character to that point instead of giving up on the quest. server/src/client-patches.cjs
// ("selfplay-reach-step").
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createPatcher } = require('../src/client-patches.cjs');

const FILE = 'v/7c1bebf98598/src/main.js';
const source = fs.readFileSync(path.join(__dirname, '../../client-readable', FILE), 'utf8');
const tasks = require('../data/tasks.json');
const { loadScenes } = require('../src/world/scene-layers.cjs');
const { CollisionMaps } = require('../src/map/collision.cjs');

function picker(enabled) {
  const text = createPatcher({ enabled }).apply(FILE, source, 'readable').text;
  const a = text.indexOf('function H_('), b = text.indexOf('function U_(', a);
  assert.ok(a >= 0 && b > a, 'H_ not found');
  const context = vm.createContext({});
  vm.runInContext('var a47 = 1, a48 = 2, a4U = 0, a4b = 1, a4c = 2, a4d = 3, hp = [1];\n' + text.slice(a, b), context);
  return context.H_;
}

const quest = (Array.isArray(tasks) ? tasks : tasks.tasks || Object.values(tasks)).find((q) => q.id === 5011);
// Kills done (8/8), the south-gate lookout still open.
const list = [{ info: quest, task: { state: 1, counts: [8, 0] } }];

test('self-play walks to the point of a go-there quest step', () => {
  const step = picker(true)(list, 15);
  const goal = quest.objectives[1];
  assert.equal(step.kind, 'npc');
  assert.equal(step.taskId, 5011);
  assert.equal(step.npcId, 0);
  assert.deepEqual([step.sceneId, step.x, step.y], [goal.sceneId, goal.x, goal.y]);
  // The point is inside the radius the server counts as "there".
  assert.ok(Math.max(Math.abs(step.x - goal.reach.x), Math.abs(step.y - goal.reach.y)) <= goal.reach.radius);
});

test('every go-there step in the catalog has a point self-play can walk to', () => {
  const root = path.join(__dirname, '../..');
  const collision = new CollisionMaps(loadScenes(path.join(root, 'resolved-data/scene')).scenes, path.join(root, 'resolved-data/map'));
  const all = Array.isArray(tasks) ? tasks : tasks.tasks || Object.values(tasks);
  for (const q of all) for (const o of q.objectives)
    if (o.reach) {
      assert.ok(o.sceneId > 0 && o.x > 0 && o.y > 0, q.id + ' has no point');
      assert.ok(!collision.maps.get(o.sceneId).solid(o.x, o.y), q.id + ' points at a blocked tile');
    }
});

test('without the patch self-play falls back to grinding (the client behaviour being fixed)', () => {
  assert.equal(picker(false)(list, 15).kind, 'grind');
});

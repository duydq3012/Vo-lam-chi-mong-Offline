// What survives a drop cap: the per-kill cap, the per-place ground cap and the free-tile limit
// around a corpse. Pure-module tests of server/src/gameplay/drops.cjs, no spawning.
const { test } = require('node:test'), assert = require('node:assert/strict');
const createDrops = require('../src/gameplay/drops.cjs');
const rules = require('../data/drop-rules.json');
const tables = require('../data/drop-tables.json');

const stubWorld = () => ({ add() {}, remove() {}, instances: new Map() });
// A small deterministic RNG so a few thousand rolls behave like real play without flakiness.
function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}
function make(over = {}) {
  return createDrops({ send() {}, world: stubWorld(), save() {}, notice() {}, now: () => 1_000, grant: () => true, ...over });
}
const player = () => ({ ready: true, role: { id: 1, party: 1, level: 10, scene: 20001, x: 80, y: 20 } });

test('a boss always drops its guaranteed money, even when its item rolls fill the cap', () => {
  assert.equal(rules.boss.money.chance, 1);
  const d = make({ random: () => 0 });
  // Kiếm Đồng Tử (1280) is a type-2 boss in a band: every pool hits, far more than the cap.
  const loot = d.roll({ cfgId: 1280, level: 60 }, { party: 1 });
  assert.equal(loot.length, rules.boss.maxPerKill);
  assert.equal(loot.at(-1).itemId, -1, 'the money keeps its slot');
  const r = make({ random: lcg(7) });
  for (let i = 0; i < 3000; i++) {
    const kill = r.roll({ cfgId: 1280, level: 60 }, { party: 1 });
    assert.ok(kill.length <= rules.boss.maxPerKill);
    assert.ok(kill.some(x => x.itemId === -1), `kill ${i} has its money`);
  }
});

test('the boss bonus and band pools are rolled before the generic pools, so the cap trims generic loot', () => {
  const d = make({ random: () => 0 });
  const loot = d.roll({ cfgId: 1280, level: 60 }, { party: 1 });
  const special = new Set([...tables.boss.bonus, ...(d.bandFor({ cfgId: 1280 })?.pools || [])].flatMap(p => p.items.map(i => i.id)));
  const generic = new Set(rules.pools.flatMap(p => p.items.map(i => i.id)));
  const firstGeneric = loot.findIndex(x => x.itemId !== -1 && generic.has(x.itemId) && !special.has(x.itemId));
  const lastSpecial = loot.findLastIndex(x => special.has(x.itemId) && !generic.has(x.itemId));
  assert.ok(lastSpecial >= 0, 'band or bonus loot is kept');
  assert.ok(firstGeneric === -1 || lastSpecial < firstGeneric, 'no generic item comes before band or bonus loot');
});

test('the ground cap is counted per place: a kill in one dungeon copy leaves another copy alone', () => {
  const saved = rules.maxPerScene;
  rules.maxPerScene = 3;
  try {
    const d = make({ random: () => 0 });
    const ws = player();
    const kill = place => d.killed(ws, { id: 5, cfgId: 1000, level: 10, exp: 1, x: 80, y: 20, entity: { scene: 30001, place } });
    assert.equal(kill('copyA').length, 3);
    assert.equal(kill('copyB').length, 3);
    d.sweep();
    const at = place => [...d.items.values()].filter(i => i.place === place).length;
    assert.equal(at('copyA'), 3, 'copy A keeps its drops');
    assert.equal(at('copyB'), 3);
    // A copy over its own cap still loses its oldest drops.
    kill('copyA');
    d.sweep();
    assert.equal(at('copyA'), 3);
    assert.equal(at('copyB'), 3);
  } finally { rules.maxPerScene = saved; }
});

test('when the tiles around a corpse are nearly full the quest item is placed before the rolled loot', () => {
  const questItem = 2014;   // any catalog id: the quest-drop path only needs it in the catalog
  const d = make({ random: () => 0, questDrops: [{ sceneId: 20001, cfgId: 1000, item: questItem }], wants: () => true });
  const ws = player();
  const kill = cfgId => d.killed(ws, { id: 5, cfgId, level: 10, exp: 1, x: 80, y: 20, entity: { scene: 20001 } });
  // 16 kills of a monster with no quest drop fill 48 of the 49 tiles within radius 3.
  for (let i = 0; i < 16; i++) assert.equal(kill(999).length, 3);
  const last = kill(1000);
  assert.equal(last.length, 1, 'only one free tile is left');
  assert.equal(last[0].itemId, questItem);
  assert.equal(last[0].category, 'task');
});

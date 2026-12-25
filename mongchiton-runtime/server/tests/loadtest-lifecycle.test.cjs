const { test } = require('node:test');
const assert = require('node:assert/strict');
const { decidePhase } = require('../loadtest/scenarios/lifecycle.cjs');
const { canPickUp, junk, forStall, upgrade } = require('../loadtest/gear.cjs');
const { choose, blockState, failed, stuck, STUCK_MS } = require('../loadtest/quests.cjs');
const { createModel } = require('../loadtest/model.cjs');
const { createWorldData } = require('../loadtest/world-data.cjs');
const { S, out } = require('../loadtest/protocol.cjs');
const { validate } = require('../src/network/codec.cjs');

const data = createWorldData();
const quest = (id, { type = 1, state = 0, level = 0, endLevel = 0, objective = { kind: 2, id: 1000, need: 1, sceneId: 20001 }, counts = [] } = {}) => ({
  state, counts,
  def: { id, type, level, endLevel, name: 'q' + id, objectives: [objective], acceptNpc: { id: 1000, sceneId: 20001 }, endNpc: { id: 1000, sceneId: 20001 } },
});
const bot = (level, quests = []) => ({
  me: { level, scene: 20001 }, data, model: { quests: new Map(quests.map((q) => [q.def.id, q])) },
});

test('the phase follows the character: quest, wait for a level, then train', () => {
  const base = { level: 8, action: null, mainQuests: [], isForever: () => false, mainLevels: [0, 10, 40] };
  assert.equal(decidePhase({ ...base, action: { kind: 'accept' } }), 'quest');
  assert.equal(decidePhase(base), 'grind');
  assert.equal(decidePhase({ ...base, level: 60 }), 'train');
  const waiting = quest(1, { state: 2, endLevel: 10 });
  assert.equal(decidePhase({ ...base, mainQuests: [waiting] }), 'grind');
  assert.equal(decidePhase({ ...base, mainQuests: [waiting], isForever: () => true }), 'train');
});

test('a quest waiting on a level is not offered, one that is ready is', () => {
  const waiting = quest(5006, { state: 2, endLevel: 10, counts: [1] });
  assert.equal(choose(bot(9, [waiting])), null);
  assert.equal(choose(bot(10, [waiting])).kind, 'handIn');
  // Story first, then side quests.
  assert.equal(choose(bot(10, [quest(501, { type: 2 }), quest(4010)])).quest.def.id, 4010);
  // Reach-a-place and catch objectives are done; recharge ones are not.
  assert.equal(choose(bot(10, [quest(1, { state: 1, objective: { kind: 52, id: 1, need: 1, sceneId: 20001 } })])).kind, 'objective');
  assert.equal(blockState(bot(10), quest(2, { objective: { kind: 51, id: 1, need: 1 } })), 'forever');
});

test('a failing quest is set aside, retried at a higher level and finally dropped', () => {
  const b = bot(5);
  const q = quest(7);
  const fail = () => { for (let i = 0; i < 3; i++) failed(b, q); };
  fail();
  assert.equal(blockState(b, q), 'retry');
  b.me.level = 8;
  assert.equal(blockState(b, q), 'no');
  fail();
  b.me.level = 11;
  assert.equal(blockState(b, q), 'no');
  fail();
  assert.equal(blockState(b, q), 'forever');
});

test('time without progress marks a quest stuck, progress resets it', () => {
  const b = bot(5), q = quest(9, { state: 1, counts: [0] });
  assert.equal(stuck(b, q, STUCK_MS - 1), false);
  q.counts = [1];
  assert.equal(stuck(b, q, STUCK_MS - 1), false);
  assert.equal(stuck(b, q, 1), true);
});

test('only own drops and unprotected ones are picked up', () => {
  const model = createModel();
  model.apply(S.welcome, { id: 1, name: 'a' });
  const enter = (id) => model.apply(S.entityEnter, { entity: { id, type: 'monster', x: 10, y: 10, hp: 5, cfgId: 1 } });
  const drop = (id, fresh = true) => model.apply(S.groundAdd, { drops: [{ id, fresh, x: 11, y: 10, item: -1, count: 1 }] });
  enter(50);
  model.apply(S.entityDead, { id: 50, killer: 1 });
  drop(100);
  assert.equal(canPickUp(model.drops.get(100)), true);
  drop(101, false); // came into view, not out of this kill
  assert.equal(canPickUp(model.drops.get(101)), false);
  const other = createModel();
  other.apply(S.welcome, { id: 1, name: 'a' });
  other.apply(S.entityEnter, { entity: { id: 51, type: 'monster', x: 10, y: 10, hp: 5, cfgId: 1 } });
  other.apply(S.entityDead, { id: 51, killer: 2 });
  other.apply(S.groundAdd, { drops: [{ id: 102, fresh: true, x: 10, y: 10, item: -1, count: 1 }] });
  const theirs = other.drops.get(102);
  assert.equal(canPickUp(theirs), false);
  assert.equal(canPickUp(theirs, theirs.seenAt + 31000), true);
});

test('coloured unbound gear goes to the stall, plain gear to the merchant', () => {
  const sword = { kind: 2, position: 1, salePrice: 100 }, potion = { drugType: 16, salePrice: 20 };
  const bag = [
    { slot: 100, id: 1, quality: 3, bind: false }, { slot: 101, id: 1, quality: 1, bind: false },
    { slot: 102, id: 2, quality: 0, bind: false },
  ];
  const b = {
    data: { item: (id) => (id === 1 ? sword : potion) },
    model: { quests: new Map(), bag: new Map(bag.map((i) => [i.slot, i])) },
  };
  assert.deepEqual(bag.filter((i) => forStall(b, i)).map((i) => i.slot), [100]);
  assert.deepEqual(junk(b).map((i) => i.slot), [101]);
});

test('a piece whose stats would overflow the server is never worn', () => {
  const sword = (attack) => ({ kind: 2, position: 1, attack, limitGrade: 1 });
  const b = {
    me: { level: 10, party: 1 },
    data: { item: (id) => (id === 1 ? sword(7e12) : sword(50)) },
    model: { worn: new Map(), bag: new Map([[100, { slot: 100, id: 1 }], [101, { slot: 101, id: 2 }]]) },
  };
  assert.equal(upgrade(b).id, 2);
});

test('the new packets pass the server size checks', () => {
  for (const p of [out.abandon(501), out.catchStart(5), out.catchEnd()]) validate(p.id, p.body);
  assert.equal(out.abandon(501).body.length, 4);
  assert.equal(out.catchStart(5).body.length, 4);
  assert.equal(out.catchEnd().body.length, 0);
});

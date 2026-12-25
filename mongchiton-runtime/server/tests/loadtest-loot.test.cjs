// Bot loot rules: what is worth a world-channel shout and a stall row, and what is junk for the merchant.
const { test } = require('node:test'), assert = require('node:assert/strict');
const gear = require('../loadtest/gear.cjs');
const chat = require('../loadtest/chat.cjs');
const defs = new Map(require('../src/gameplay/inventory.cjs').itemDefinitions.map((d) => [d.id, d]));
const find = (fn) => [...defs.values()].find(fn);
const SWORD = find((d) => gear.isGear(d) && !d.quality);
const BOOK = defs.get(52001), STONE = defs.get(1003), POTION = find((d) => d.drugType === 16 && d.salePrice);

function fakeBot(items) {
  const bag = new Map(items.map((it, i) => [i, { slot: i, count: 1, bind: false, ...it }]));
  const said = [], timers = [];
  return {
    said, timers, config: { live: true }, ready: true, me: { id: 1, dead: false },
    model: { bag, quests: new Map() },
    data: { item: (id) => defs.get(id), scene: () => ({ name: 'Tương Dương' }) },
    rng: { pick: (a) => a[0], logNormal: (m) => m },
    later(ms, fn) { timers.push(fn); },
    async request(name, packet) { said.push(name); return true; },
    progress() {},
  };
}

test('blue-or-better gear and skill books are shouted; white gear and potions are not', () => {
  assert.ok(gear.shoutWorthy(SWORD, 2) && gear.shoutWorthy(SWORD, 4));
  assert.ok(!gear.shoutWorthy(SWORD, 1));
  assert.ok(gear.shoutWorthy(BOOK, 1));
  assert.ok(!gear.shoutWorthy(POTION, 1));
});

test('the stall gets what players want; white gear goes to the merchant', () => {
  const bot = fakeBot([{ id: SWORD.id, quality: 1 }, { id: SWORD.id, quality: 3 }, { id: BOOK.id }, { id: STONE.id }]);
  const stall = [...bot.model.bag.values()].filter((it) => gear.forStall(bot, it)).map((it) => `${it.id}:${it.quality ?? ''}`);
  assert.deepEqual(stall, [`${SWORD.id}:3`, `${BOOK.id}:`, `${STONE.id}:`]);
  assert.deepEqual(gear.junk(bot).map((it) => it.quality), [1], 'only the white piece is sold to the merchant');
});

test('a crowded bag sells spare materials but keeps coloured gear and books for the stall', () => {
  const items = [{ id: SWORD.id, quality: 3 }, { id: BOOK.id }, { id: STONE.id }];
  while (items.length < 22) items.push({ id: SWORD.id, quality: 1 });
  const sold = gear.junk(fakeBot(items)).map((it) => it.id);
  assert.ok(sold.includes(STONE.id));
  assert.ok(!sold.includes(BOOK.id));
  assert.equal(sold.filter((id) => id === SWORD.id).length, items.length - 3);
});

test('every find is shouted: pieces found within the gap go out together in the next line', async () => {
  const bot = fakeBot([]);
  chat.announceLoot(bot, SWORD, 3);
  chat.announceLoot(bot, BOOK, 1);
  assert.equal(bot.timers.length, 1, 'one line for both');
  await bot.timers[0]();
  assert.deepEqual(bot.said, ['chat.loot']);
  assert.equal(bot.lootPending.length, 0);
  assert.equal(chat.lootName(SWORD, 3), `${SWORD.name} (Lục)`);
  assert.equal(chat.lootName(BOOK, 1), `bí kíp ${BOOK.name}`);
});
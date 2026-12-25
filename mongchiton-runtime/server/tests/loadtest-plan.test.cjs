// The operator's market plan on the bot side: reading it, falling back without it, keeping to its
// limits, asking believable prices and holding its items back from merchants and use.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPlan, parsePlan, GAP_MS, BAND, ROUTE } = require('../loadtest/plan.cjs');
const { createCoordinator } = require('../loadtest/coordinator.cjs');
const { createMarket } = require('../loadtest/market.cjs');
const { createRng } = require('../loadtest/rng.cjs');
const { S } = require('../loadtest/protocol.cjs');
const gear = require('../loadtest/gear.cjs');
const actions = require('../loadtest/actions.cjs');
const stall = require('../loadtest/stall.cjs');
const chat = require('../loadtest/chat.cjs');

const STONE = 1003, ORE = 1004, KEY = 'k'.repeat(16);
const DEFS = new Map([
  [STONE, { id: STONE, salePrice: 100, flags: 1 }],
  [ORE, { id: ORE, salePrice: 100, flags: 1 }],
  [5, { id: 5, salePrice: 100, flags: 1 }],
]);

const entry = (id, extra = {}) => ({ id, target: 10, price: 1000, maxPerBot: 3, ...extra });
const body = (extra = {}) => ({ paused: false, maxListingsPerBot: 8, items: [entry(STONE)], listed: {}, updatedAt: 1, ...extra });

// A plan client on a fake server: change `server.body` or `server.status`, then refresh.
async function planWith(extra, { now = () => 0 } = {}) {
  const server = { status: 200, body: body(extra), calls: [], logs: [] };
  server.plan = createPlan({
    base: 'http://game', key: KEY, now, rng: createRng(1), log: (f) => server.logs.push(f),
    async fetch(url, options) {
      server.calls.push({ url, headers: options.headers });
      return { status: server.status, async json() { return server.body; } };
    },
  });
  await server.plan.refresh();
  return server;
}

function fakeBot(plan, items, { account = 'ltbot001', rows = [], answer = true } = {}) {
  const logs = [], sent = [];
  const bag = new Map(items.map((it, i) => [100 + i, { slot: 100 + i, count: 1, bind: false, ...it }]));
  const bot = {
    account, logs, sent, me: { id: 1, copper: 100000, dead: false },
    coordinator: createCoordinator({ latency() {} }, createRng(1), { market: createMarket(), plan }),
    model: {
      bag, quests: new Map(), worn: new Map(), stall: { rows },
      findItem: (fn) => [...bag.values()].find(fn) || null,
    },
    data: { item: (id) => DEFS.get(id), hpDrugs: () => new Set([STONE]) },
    rng: { pick: (a) => a[0], int: (a) => a, chance: () => true },
    log(type, fields) { logs.push({ type, ...fields }); },
    progress() {},
    async think() {},
    async request(action, packet, match) {
      sent.push({ action, ...packet.info });
      if (action === 'stall.split') {
        const from = bag.get(packet.info.slot);
        from.count -= packet.info.count;
        bag.set(200, { ...from, slot: 200, count: packet.info.count });
        return true;
      }
      if (answer === true) return match(S.stallMine, {}) ? {} : null;
      if (answer) match(S.notice, { text: answer });
      return null;
    },
  };
  return bot;
}

test('the plan is read with the load-test key, and its shape is checked', async () => {
  const server = await planWith({ listed: { [STONE]: 4 } });
  assert.deepEqual(server.calls, [{ url: 'http://game' + ROUTE, headers: { 'x-loadtest-key': KEY } }]);
  assert.deepEqual(server.logs, [{ ok: true, items: 1, paused: false }]);
  assert.equal(server.plan.has(STONE), true);
  assert.equal(server.plan.maxRows, 8);
  assert.equal(parsePlan(null), null);
  assert.equal(parsePlan({ ...body(), items: {} }), null);
  assert.equal(parsePlan({ ...body(), paused: 'no' }), null);
  const parsed = parsePlan(body({ items: [entry(STONE), entry(ORE, { price: 0 }), entry(5, { target: -1 }), null] }));
  assert.deepEqual([...parsed.items.keys()], [STONE]);
});

test('without a key, an endpoint or an answer the bots go on as before', async () => {
  let called = false;
  const off = createPlan({ fetch: async () => { called = true; } });
  assert.equal(await off.refresh(), false);
  assert.equal(called, false);

  const server = await planWith();
  for (const status of [404, 401, 500]) {
    server.status = status;
    assert.equal(await server.plan.refresh(), false);
    assert.equal(server.plan.has(STONE), false);
    assert.equal(server.plan.maxRows, Infinity);
    assert.equal(server.plan.holds(STONE), true, 'stock already received is still held back');
  }
  const broken = createPlan({ base: 'http://game', key: KEY, fetch: async () => { throw new Error('refused'); } });
  assert.equal(await broken.refresh(), false);
  const listed = stall.listable(fakeBot(server.plan, [{ id: 5 }]));
  assert.deepEqual(listed.map((c) => [c.it.id, !!c.planned]), [[5, false]]);
});

test('the target counts what the server has listed and the claims made since', async () => {
  let now = 0;
  const server = await planWith({ items: [entry(STONE, { target: 3 })], listed: { [STONE]: 1 } }, { now: () => now });
  const { plan } = server;
  const bot = fakeBot(plan, []);
  const claim = () => { now += GAP_MS[1]; return plan.claim(bot, STONE); };
  const first = claim(), second = claim();
  assert.ok(first && second);
  assert.equal(claim(), null, 'target reached');
  second.release();
  const third = claim();
  assert.ok(third, 'a refused listing frees its place');

  // Finished before the next fetch: the server's count has it now. Unfinished: still on top.
  first.done();
  server.body = body({ items: [entry(STONE, { target: 3 })], listed: { [STONE]: 2 } });
  await plan.refresh();
  assert.equal(claim(), null, '2 listed and 1 under way');
  third.release();
  assert.ok(claim());
});

test('a bot keeps to its rows per item and in all', async () => {
  const rows = (...ids) => ids.map((id) => ({ id }));
  const { plan } = await planWith({ maxListingsPerBot: 3, items: [entry(STONE, { maxPerBot: 2 }), entry(ORE, { target: 0 })] });
  assert.equal(plan.allows(fakeBot(plan, [], { rows: rows(STONE) }), STONE), true);
  assert.equal(plan.allows(fakeBot(plan, [], { rows: rows(STONE, STONE) }), STONE), false);
  assert.equal(plan.allows(fakeBot(plan, [], { rows: rows(5, 5, 5) }), STONE), false);
  assert.deepEqual(stall.listable(fakeBot(plan, [{ id: 5 }], { rows: rows(5, 5, 5) })), [], 'the row limit binds other goods too');
  assert.deepEqual(stall.listable(fakeBot(plan, [{ id: ORE }])), [], 'a plan item without room is not listed by the other rules');
});

test('a paused plan lists nothing', async () => {
  const { plan } = await planWith({ paused: true });
  const bot = fakeBot(plan, [{ id: STONE }, { id: 5 }]);
  assert.deepEqual(stall.listable(bot), []);
  assert.equal(await stall.listOne(bot), false);
  assert.equal(plan.claim(bot, STONE), null);
  assert.deepEqual(gear.junk(bot).map((it) => it.id), [5], 'plan items stay held');
});

test('prices stay near the plan price, rounded, and no two bots ask the same', async () => {
  const { plan } = await planWith({ items: [entry(STONE, { price: 1234 })] });
  const prices = Array.from({ length: 40 }, (_, i) => plan.price('ltbot' + i, STONE, 5));
  assert.equal(new Set(prices).size, prices.length);
  for (const price of prices) assert.ok(Math.abs(price - 6170) <= 6170 * BAND, String(price));
  const first = plan.price('solo', STONE, 1);
  assert.equal(plan.price('solo', STONE, 1), first);
  assert.ok(Math.abs(first - 1234) <= 1234 * BAND);
  const alone = (await planWith({ items: [entry(STONE, { price: 1234 })] })).plan.price('ltbot1', STONE, 5);
  assert.equal(alone % 100, 0, 'two significant digits while the price is free');
  assert.equal(plan.price('ltbot1', 5, 1), 0);
  const cheap = (await planWith({ items: [entry(STONE, { price: 1 })] })).plan;
  assert.equal(cheap.price('a', STONE, 1), 1);
  assert.equal(cheap.price('b', STONE, 1), 1);
});

test('listings of one item are spread out over all bots', async () => {
  let now = 0;
  const { plan } = await planWith({ items: [entry(STONE), entry(ORE)] }, { now: () => now });
  const a = fakeBot(plan, [{ id: STONE }]), b = fakeBot(plan, [{ id: STONE }], { account: 'ltbot002' });
  assert.equal(await stall.listOne(a), true);
  assert.equal(await stall.listOne(b), false);
  assert.equal(plan.allows(b, ORE), true, 'another item has its own turn');
  now = GAP_MS[0] - 1;
  assert.equal(plan.allows(b, STONE), false);
  now = GAP_MS[1];
  assert.equal(await stall.listOne(b), true);
  assert.notEqual(a.sent[0].copper, b.sent[0].copper);
});

test('plan items go up first, in lots, for copper, and are recorded', async () => {
  const { plan } = await planWith();
  const bot = fakeBot(plan, [{ id: 5 }, { id: STONE, count: 30 }]);
  assert.equal(await stall.listOne(bot), true);
  assert.deepEqual(bot.sent.map((s) => s.action), ['stall.split', 'stall.list']);
  assert.equal(bot.sent[0].count, 5);
  const { copper, gold } = bot.sent[1];
  assert.equal(gold, 0);
  assert.ok(Math.abs(copper - 5000) <= 5000 * BAND, String(copper));
  const [log] = bot.logs;
  assert.deepEqual([log.type, log.side, log.item, log.count, log.price, log.plan], ['market', 'list', STONE, 5, copper, true]);
});

test('a refused listing does not count towards the target, an unanswered one does', async () => {
  for (const [answer, room] of [['Bày bán đã đạt giới hạn 10 món!', true], [null, false]]) {
    let now = 0;
    const { plan } = await planWith({ items: [entry(STONE, { target: 1 })] }, { now: () => now });
    const bot = fakeBot(plan, [{ id: STONE }], { answer });
    assert.equal(await stall.listOne(bot), false);
    now = GAP_MS[1];
    assert.equal(plan.allows(bot, STONE), room);
  }
});

test('plan items are not sold, used, drunk or bought by other bots', async () => {
  const { plan } = await planWith();
  const bot = fakeBot(plan, [{ id: STONE, count: 3 }, { id: 5 }]);
  assert.deepEqual(gear.junk(bot).map((it) => it.id), [5]);
  assert.equal(actions.potions(bot), 0);
  bot.me.hp = 1;
  bot.me.maxHp = 100;
  await actions.drinkIfLow(bot);
  assert.deepEqual(bot.sent, []);
  const row = { id: STONE, count: 1, quality: 1, copper: 1, gold: 0 };
  assert.equal(stall.worthBuying(bot, row, true), false);
  assert.equal(stall.worthBuying(bot, { ...row, id: 5 }, true), true);
});

test('a plan piece of equipment is not worn', async () => {
  const defs = require('../src/gameplay/inventory.cjs').itemDefinitions;
  const sword = defs.find((d) => gear.isGear(d) && gear.upgrade(fakeGearBot(createPlan(), d)));
  const { plan } = await planWith({ items: [entry(sword.id)] });
  assert.equal(gear.upgrade(fakeGearBot(plan, sword)), null);
});

function fakeGearBot(plan, def) {
  return {
    me: { level: 200, party: 1 }, coordinator: { plan },
    model: { bag: new Map([[100, { slot: 100, id: def.id, quality: 1 }]]), worn: new Map() },
    data: { item: () => def },
  };
}

test('nothing bots say gives the plan away', () => {
  for (const text of [...Object.values(chat.LINES).flat(), ...chat.LOOT_LINES, ...stall.STALL_NAMES])
    assert.doesNotMatch(text, /\b(bot|admin|plan)\b|kế hoạch|quản trị/i);
});

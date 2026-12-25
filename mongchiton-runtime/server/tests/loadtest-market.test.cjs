// The bots' trade with real players: the shared daily budget and its caps, what a market visit buys
// and logs, and that nothing is ever handed to a player.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createMarket } = require('../loadtest/market.cjs');
const { createCoordinator } = require('../loadtest/coordinator.cjs');
const { createRng } = require('../loadtest/rng.cjs');
const { S } = require('../loadtest/protocol.cjs');
const { readConfig } = require('../loadtest/run.cjs');
const stall = require('../loadtest/stall.cjs');
const social = require('../loadtest/social.cjs');

const DAY = 86400000;
const ITEM = { id: 10, buyPrice: 0, salePrice: 500 };   // value 1000

const offer = (player, item, copper) => ({ player, item, copper });
const coordinatorWith = (market) => createCoordinator({ latency() {} }, createRng(1), { market });

// A bot at a market with one player's stall. `answer` is the server's notice to a buy, or null for none.
function shopper(market, rows, answer = 'Đã mua [Đá] x1.') {
  const logs = [], sent = [];
  const bot = {
    account: 'ltbot001', me: { id: 1, copper: 1000000 }, logs, sent,
    coordinator: coordinatorWith(market),
    data: { item: () => ITEM },
    rng: { chance: () => true, pick: (a) => a[0], int: (a) => a },
    model: {}, boughtFromPlayer: false,
    log(type, fields) { logs.push({ type, ...fields }); },
    progress() {},
    async think() {},
    async request(action, packet, match) {
      sent.push(action);
      if (action === 'stall.market') return { pages: 1, shops: [{ id: 50, seller: 'Người Chơi' }] };
      if (action === 'stall.view') return { owner: 50, rows };
      return answer !== null && match(S.notice, { text: answer }) === true ? {} : null;
    },
  };
  return bot;
}
const row = (copper, extra = {}) => ({ slot: 1, lot: 1, id: ITEM.id, count: 1, quality: 1, copper, gold: 0, ...extra });

test('the daily budget, the player cap and the item cap all bound what is paid', () => {
  const market = createMarket({ budget: 1000, playerCap: 600, itemCap: 500 });
  assert.ok(market.reserve(offer(1, 10, 500)));
  assert.equal(market.reserve(offer(2, 10, 1)), null, 'item cap');
  assert.equal(market.reserve(offer(1, 11, 101)), null, 'player cap');
  assert.ok(market.reserve(offer(2, 11, 500)));
  assert.equal(market.reserve(offer(3, 12, 1)), null, 'budget');
  assert.equal(createMarket({ budget: 0 }).allows(offer(1, 10, 1)), false);
});

test('a refused buy gives the budget back, and a new Vietnamese day starts afresh', () => {
  let now = Date.UTC(2026, 0, 1, 16, 59);
  const market = createMarket({ budget: 100, playerCap: 100, itemCap: 100, now: () => now });
  market.reserve(offer(1, 10, 100)).release();
  market.reserve(offer(1, 10, 100)).commit({ count: 2, value: 200 });
  assert.equal(market.allows(offer(2, 11, 1)), false);
  assert.deepEqual(
    (({ day, spentOnPlayers, purchasesFromPlayers, itemsBoughtFromPlayers, avgPriceRatio }) =>
      [day, spentOnPlayers, purchasesFromPlayers, itemsBoughtFromPlayers, avgPriceRatio])(market.summary()),
    ['2026-01-01', 100, 1, 2, 0.5]);
  now += 60000;   // midnight in Vietnam
  assert.equal(market.allows(offer(1, 10, 100)), true);
  assert.equal(market.summary().spentOnPlayers, 0);
  assert.equal(market.summary().day, '2026-01-02');
});

test('a restart keeps the used budget, the known bots and the sales already counted', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mct-market-'));
  try {
    const file = path.join(dir, 'market.json');
    const first = createMarket({ file, budget: 100, playerCap: 100, itemCap: 100 });
    first.reserve(offer(1, 10, 100));
    coordinatorWith(first).join({ me: { id: 7, name: 'Lão Bot' } });
    const sale = { seller: 7, at: '10:00:00', buyer: 'Khách', item: 'Đá', copper: 50 };
    assert.deepEqual(first.sale(sale), { player: true });
    assert.equal(first.sale(sale), null, 'replayed at the next login');

    const again = createMarket({ file, budget: 100, playerCap: 100, itemCap: 100 });
    assert.equal(again.allows(offer(2, 11, 1)), false);
    assert.equal(again.sale(sale), null);
    assert.deepEqual(again.sale({ ...sale, buyer: 'Lão Bot' }), { player: false });
    const coordinator = coordinatorWith(again);
    assert.equal(coordinator.isBot(7, 'Lão Bot'), true);
    assert.equal(coordinator.isBot(7, 'Người Khác'), false, 'a reused id is not a bot');
    assert.equal(createMarket({ file, now: () => Date.now() + DAY }).summary().budgetUsed, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a bot buys a player listing at or below its value, and records it', async () => {
  const market = createMarket();
  const bot = shopper(market, [row(1001), row(900, { gold: 1 }), row(800)]);
  assert.equal(await stall.browse(bot), true);
  assert.deepEqual(bot.logs, [{ type: 'market', side: 'buy', item: 10, count: 1, price: 800, value: 1000, player: true, counterparty: 'Người Chơi', counterpartyId: 50 }]);
  assert.equal(market.summary().spentOnPlayers, 800);
  assert.equal(market.summary().avgPriceRatio, 0.8);
});

test('a player cannot drain the budget by relisting', async () => {
  const market = createMarket({ budget: 10000, playerCap: 1500, itemCap: 10000 });
  let bought = 0;
  for (let i = 0; i < 5; i++) if (await stall.browse(shopper(market, [row(1000)]))) bought++;
  assert.equal(bought, 1);
});

test('nothing is bought above the value or over budget, and only a refusal frees the money', async () => {
  const dear = shopper(createMarket(), [row(1001)]);
  assert.equal(await stall.browse(dear), false);
  assert.ok(!dear.sent.includes('stall.buy'));
  const broke = shopper(createMarket({ budget: 500 }), [row(800)]);
  assert.equal(await stall.browse(broke), false);
  assert.ok(!broke.sent.includes('stall.buy'));

  const refused = createMarket();
  assert.equal(await stall.browse(shopper(refused, [row(800)], 'Món hàng đã được bán hoặc đã thay đổi.')), false);
  assert.equal(refused.summary().budgetUsed, 0);
  const silent = createMarket();
  assert.equal(await stall.browse(shopper(silent, [row(800)], null)), false);
  assert.equal(silent.summary().budgetUsed, 800);
  assert.equal(silent.summary().spentOnPlayers, 0);
});

test('a sale is logged once, with whether the buyer is a player', () => {
  const market = createMarket();
  const bot = shopper(market, []);
  bot.coordinator.join({ me: { id: 9, name: 'Bot Mua' } });
  const sold = { h: 9, m: 5, s: 0, buyer: 'Bot Mua', item: 'Đá', copper: 300, gold: 0 };
  stall.sold(bot, sold);
  stall.sold(bot, sold);
  stall.sold(bot, { ...sold, buyer: 'Người Chơi' });
  assert.deepEqual(bot.logs.map((l) => [l.side, l.price, l.player, l.soldAt]), [['sell', 300, false, '09:05:00'], ['sell', 300, true, '09:05:00']]);
  assert.deepEqual(market.summary().soldToPlayers, { count: 1, copper: 300 });
});

test('a trade window with someone who is not a bot is closed with nothing offered', async () => {
  const sent = [];
  const bot = { trade: { peer: 50 }, coordinator: coordinatorWith(createMarket()), me: { copper: 5000 }, send: (p) => sent.push(p.info.op) };
  await social.carryOutTrade(bot);
  assert.deepEqual(sent, [3]);
});

test('the budget comes from the flag, then the environment', () => {
  const read = (args, env) => readConfig(['--auth', 'open', ...args], env).market;
  assert.equal(read([], {}).budget, undefined);
  assert.equal(read([], { LOADTEST_MARKET_BUDGET: '5000' }).budget, 5000);
  assert.equal(read(['--market-budget', '0'], { LOADTEST_MARKET_BUDGET: '5000' }).budget, 0);
  assert.throws(() => read(['--market-player-cap', '-1'], {}), /market-player-cap/);
  assert.equal(createMarket({ budget: 1000 }).summary().playerCap, 250);
});

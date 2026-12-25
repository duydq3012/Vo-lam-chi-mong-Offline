// Two real clients against a running server: one lists, the other searches the market, views and buys.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Bot } = require('../loadtest/bot.cjs');
const { out, S } = require('../loadtest/protocol.cjs');
const { readConfig } = require('../loadtest/run.cjs');
const { createRng } = require('../loadtest/rng.cjs');
const { createCoordinator } = require('../loadtest/coordinator.cjs');

const ROOT = path.resolve(__dirname, '../..');
const PORT = 32493;
const POTION = 900001;

test('list, search, view, buy, rename and take back over the wire', { timeout: 90000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mct-stall-'));
  let server, serverLog = '';
  const bots = [];
  try {
    server = spawn(process.execPath, ['server/index.cjs'], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(PORT), OPEN_LOGIN: '1', OFFLINE: '1', MYSQL_URL: '', REDIS_URL: '', STATE_FILE: path.join(dir, 'state.json'), CDN_MISS_LOG: path.join(dir, 'miss.json') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    server.stdout.on('data', (d) => { serverLog += d; });
    server.stderr.on('data', (d) => { serverLog += d; });
    await once(server.stdout, 'data');

    const config = readConfig(['--base', `http://127.0.0.1:${PORT}`, '--auth', 'open', '--count', '2', '--prefix', 'stall'], {});
    const errors = [];
    const recorder = { log() {}, action() {}, latency() {}, progress() {}, packet() {}, disconnect() {}, error: (...a) => errors.push(a.join(' ')) };
    const coordinator = createCoordinator(recorder, createRng(1));
    for (const account of config.accounts) {
      const bot = new Bot({ account, config, data: null, recorder, rng: createRng(account), coordinator });
      bots.push(bot);
      assert.equal(await bot.connect(), true);
    }
    const [seller, buyer] = bots;
    const ask = async (bot, packet, id, match = () => true) => {
      const got = await bot.request('t', packet, (i, p) => i === id && match(p), 8000);
      assert.ok(got, `no S${id} answer to C${packet.id}`);
      return got;
    };

    assert.equal((await ask(seller, out.stallName('Bán đồ rẻ'), S.stallMine)).name, 'Bán đồ rẻ');
    const potion = seller.model.findItem((it) => it.id === POTION);
    assert.ok(potion, 'a new character carries potions');
    const listed = await ask(seller, out.stallList(potion.slot, 600), S.stallMine, (p) => p.rows.length === 1);
    assert.equal(listed.rows[0].count, potion.count);
    assert.equal(seller.model.bag.has(potion.slot), false, 'the stack left the bag');

    const market = await ask(buyer, out.stallMarket(1, 1, 'kim sang'), S.stallMarket);
    assert.deepEqual(market.shops.map((s) => [s.id, s.name, s.items]), [[seller.me.id, 'Bán đồ rẻ', 1]]);
    const view = await ask(buyer, out.stallView(seller.me.id), S.stallView);
    assert.equal(view.ownerName, seller.me.name);

    const before = { buyer: buyer.me.copper, seller: seller.me.copper, potions: buyer.model.countItem(POTION) };
    const sold = seller.wait((id) => id === S.stallSold, 8000);
    const paid = seller.wait((id, p) => id === S.selfAttr && p.copper === before.seller + 570, 8000);   // 600 minus the 5% stall tax
    await ask(buyer, out.stallBuy(seller.me.id, view.rows[0]), S.notice, (p) => p.text.startsWith('Đã mua'));
    assert.equal((await sold).buyer, buyer.me.name);
    assert.ok(await paid, 'the seller is paid at once');
    assert.equal(buyer.me.copper, before.buyer - 600);
    assert.equal(buyer.model.countItem(POTION), before.potions + potion.count);
    assert.equal(seller.model.stall.rows.length, 0);

    // List the other potion stack and take it back.
    const other = seller.model.findItem((it) => it.id === 900002);
    const again = await ask(seller, out.stallList(other.slot, 100), S.stallMine, (p) => p.rows.length === 1);
    await ask(seller, out.stallRemove(again.rows[0].slot), S.stallMine, (p) => p.rows.length === 0);
    assert.equal(seller.model.countItem(900002), other.count);

    assert.deepEqual(errors, []);
    assert.doesNotMatch(serverLog, /^(packet|handler|auto tick) /m, serverLog);
  } finally {
    for (const bot of bots) { bot.stop(); bot.drop(); }
    if (server && server.exitCode === null) { const exit = once(server, 'exit'); server.kill(); await exit; }
    await fs.rm(dir, { recursive: true, force: true });
  }
});

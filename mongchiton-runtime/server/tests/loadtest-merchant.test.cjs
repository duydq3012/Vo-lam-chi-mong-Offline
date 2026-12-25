const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Writer } = require('../src/network/codec.cjs');
const createStall = require('../src/gameplay/stall.cjs');
const createMail = require('../src/gameplay/mail.cjs');
const createInventory = require('../src/gameplay/inventory.cjs');
const { out, parse, S } = require('../loadtest/protocol.cjs');
const { createModel } = require('../loadtest/model.cjs');
const { createWorldData } = require('../loadtest/world-data.cjs');
const { createCoordinator } = require('../loadtest/coordinator.cjs');
const { createRng } = require('../loadtest/rng.cjs');
const { parseMix } = require('../loadtest/scenarios/index.cjs');
const { LIVE_MIX } = require('../loadtest/live.cjs');
const merchant = require('../loadtest/stall.cjs');

const data = createWorldData();
const POTION = 900001;

test('merchant is part of the live mix and the mix parser', () => {
  assert.equal(parseMix('merchant:1')[0].name, 'merchant');
  const mix = parseMix(LIVE_MIX);
  assert.equal(mix.find((m) => m.name === 'merchant').weight, 10);
  assert.equal(mix.reduce((n, m) => n + m.weight, 0), 100);
});

test('stall names fit the client name box', () => {
  for (const name of merchant.STALL_NAMES) {
    const width = [...name].reduce((n, c) => n + (c.codePointAt(0) > 255 ? 2 : 1), 0);
    assert.ok(width <= 18, `${name}: ${width}`);
    assert.equal(name, name.normalize('NFC'));
  }
});

test('after tax an asking price keeps the value and a small margin', () => {
  const rng = createRng(1);
  const defs = [data.item(POTION), { id: 2, buyPrice: 0, salePrice: 40 }, { id: 3, buyPrice: 0, salePrice: 0, limitGrade: 30 },
    { id: 4, kind: 2, buyPrice: 900, salePrice: 100 }];
  for (const tax of [0, 0.05, 0.2]) for (const def of defs) for (let i = 0; i < 200; i++) {
    const count = rng.int(1, 20), quality = rng.int(1, 4), value = merchant.stackValue(def, count, quality);
    const price = merchant.askingPrice(def, count, { quality, tax, account: 'ltbot' + i });
    const net = price * (1 - tax);
    assert.ok(Number.isInteger(price) && net >= value * 1.019 && net <= value * 1.115 + 1, `${price} for ${value}, tax ${tax}`);
  }
});

test('one item has one price across bots, apart from a small jitter', () => {
  const def = { id: 77, buyPrice: 10000, salePrice: 0 };
  const price = (account) => merchant.askingPrice(def, 1, { account, tax: 0.05 });
  assert.equal(price('ltbot001'), price('ltbot001'));
  const prices = Array.from({ length: 80 }, (_, i) => price('ltbot' + i));
  assert.ok(Math.max(...prices) / Math.min(...prices) < 1.03, `${Math.min(...prices)}..${Math.max(...prices)}`);
  assert.equal(merchant.askingPrice({ id: 1, kind: 2, buyPrice: 100 }, 1, { quality: 3, tax: 0 }) >
    3.9 * merchant.askingPrice({ id: 1, kind: 2, buyPrice: 100 }, 1, { quality: 1, tax: 0 }), true, 'colour doubles');
});

test('what cannot be asked at its value is not listed', () => {
  assert.equal(merchant.askingPrice({ id: 5, buyPrice: 1e9 }, 99, { tax: 0.05 }), 0);
  const model = createModel();
  model.bag.set(100, { slot: 100, id: 5, count: 1, bind: false });
  assert.deepEqual(merchant.listable({ model, data: { item: () => ({ id: 5, buyPrice: 1e9 }) } }), []);
});

test('the stall tax comes from the override, then the data file, else 5 %', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mct-tax-'));
  try {
    const write = (dir, body) => {
      fs.mkdirSync(path.join(root, dir), { recursive: true });
      fs.writeFileSync(path.join(root, dir, 'economy.json'), JSON.stringify(body));
    };
    assert.equal(merchant.readTax(root, {}), 0.05);
    write('server/data', { stallTax: 0.08 });
    assert.equal(merchant.readTax(root, {}), 0.08);
    write('server/storage/config', { stallTax: 0.1 });
    assert.equal(merchant.readTax(root, {}), 0.1);
    write('server/storage/config', { stallTax: -1 });
    assert.equal(merchant.readTax(root, {}), 0.08);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('only unbound stock above the potion reserve is offered, never quest objects', () => {
  const model = createModel();
  const stack = (slot, id, count, bind = false) => model.bag.set(slot, { slot, id, count, bind });
  stack(100, POTION, 25);
  stack(101, 900002, 12);            // only 2 above the reserve
  stack(102, 900101, 1);
  stack(103, 900101, 1, true);
  stack(104, 900102, 1);
  model.quests.set(1, { state: 1, def: { objectives: [{ id: 900102 }] } });
  assert.deepEqual(merchant.listable({ model, data }).map((c) => [c.it.slot, c.spare]), [[100, 15], [102, 1]]);
});

test('a player is paid at most the value, a bot somewhat more, tpoint never', () => {
  const bot = { data, me: { copper: 100000 } };
  const fair = merchant.floorPrice(data.item(POTION), 10, 1);
  const row = (copper, gold = 0) => ({ id: POTION, count: 10, copper, gold });
  assert.ok(fair <= merchant.stackValue(data.item(POTION), 10, 1));
  assert.equal(merchant.worthBuying(bot, row(1), true), true);
  assert.equal(merchant.worthBuying(bot, row(1), false), true);
  assert.equal(merchant.worthBuying(bot, row(fair), false), true);
  assert.equal(merchant.worthBuying(bot, row(fair + 1), false), false);
  assert.equal(merchant.worthBuying(bot, row(fair * 2), false), false);
  assert.equal(merchant.worthBuying(bot, row(fair * 2), true), false);
  assert.equal(merchant.worthBuying(bot, row(fair, 1), true), false);
  assert.equal(merchant.worthBuying({ data, me: { copper: fair } }, row(fair), true), false, 'never more than half the purse');
});

test('a bot stays known as a bot after it logs out', () => {
  const coordinator = createCoordinator({ latency() {} }, createRng(1));
  const bot = { me: { id: 7 } };
  coordinator.join(bot);
  coordinator.leave(bot);
  assert.equal(coordinator.has(7), false);
  assert.equal(coordinator.isBot(7), true);
  assert.equal(coordinator.isBot(8), false);
});

// The bot's builders and parsers against the real stall module: list, search, view, buy.
test('bot stall packets round-trip through the server stall', () => {
  const role = (id, name, slots) => ({ id, name, level: 20, copper: 5000, wallet: { gold: 0, locked: 0 },
    inventory: { pages: 1, slots, cooldown: 0, originalCatalogVersion: 2 } });
  const seller = role(1, 'Lão Bán', [{ slot: 100, id: POTION, count: 8 }]), buyer = role(2, 'Khách', []);
  const s = { ready: true, role: seller }, b = { ready: true, role: buyer };
  const sent = [];
  const send = (p, id, fn) => { const w = new Writer(); fn?.(w); sent.push({ p, id, body: w.bytes() }); };
  const save = () => {}, clients = new Set([s, b]), roles = () => [seller, buyer];
  const inventory = createInventory({ send, save });
  const mail = createMail({ send, clients, roles, save, inventory });
  const api = createStall({ send, clients, roles, save, inventory, mail });
  const act = (ws, packet) => { sent.length = 0; assert.equal(api.handle(ws, packet.id, packet.body), true); };
  const got = (ws, id) => parse(id, sent.find((x) => x.p === ws && x.id === id).body);

  act(s, out.stallName('Bán đồ rẻ'));
  act(s, out.stallList(100, 400));
  const mine = got(s, S.stallMine);
  assert.equal(mine.name, 'Bán đồ rẻ');
  assert.equal(mine.open, 10);
  assert.deepEqual(mine.rows.map((r) => [r.slot, r.id, r.count, r.copper, r.gold]), [[1, POTION, 8, 400, 0]]);

  act(b, out.stallMarket(1));
  const market = got(b, S.stallMarket);
  assert.deepEqual([market.pages, market.page, market.total], [1, 1, 1]);
  assert.deepEqual(market.shops, [{ id: 1, seller: 'Lão Bán', level: 20, name: 'Bán đồ rẻ', items: 1, souls: 0 }]);
  act(b, out.stallView(1));
  const view = got(b, S.stallView);
  assert.equal(view.owner, 1);
  act(b, out.stallBuy(1, view.rows[0]));
  assert.equal(buyer.copper, 4600);
  assert.equal(seller.copper, 5400 - Math.floor(400 * require('../data/economy.json').stallTax), 'the seller pays the tax');
  assert.equal(buyer.inventory.slots.find((it) => it.id === POTION).count, 8);
  assert.deepEqual(got(b, S.stallView).rows, []);
  assert.deepEqual(got(s, S.stallMine).rows, []);
  const sold = got(s, S.stallSold);
  assert.deepEqual([sold.buyer, sold.copper, sold.gold], ['Khách', 400, 0]);

  act(s, out.stallRemove(1));   // already sold: nothing happens
  assert.equal(seller.inventory.slots.length, 0);
});

// Central bot management: listing, the market plan, seeding, recall and the plan endpoint.
const { test } = require('node:test'), assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const createAdmin = require('../src/admin/http.cjs');
const { planReply } = require('../src/admin/bots.cjs');
const { createLoadtestCheck } = require('../src/auth/loadtest-key.cjs');
const { validate } = require('../src/config/validate.cjs');
const { createLedger } = require('../src/monitoring/economy.cjs');
const createStall = require('../src/gameplay/stall.cjs');
const createMail = require('../src/gameplay/mail.cjs');
const createInventory = require('../src/gameplay/inventory.cjs');
const { Writer } = require('../src/network/codec.cjs');
const economyRules = require('../data/economy.json');
const planConfig = require('../data/bot-market.json');

const POTION = 900001;
const items = new Map(createInventory.itemDefinitions.map(d => [d.id, d]));
const gear = createInventory.itemDefinitions.find(d => d.kind === 2 && d.position === 1 && !d.presetOpts?.length);

const role = (id, account, slots = [], rows = []) => ({ id, account, name: 'R' + id, level: 20, scene: 20001, copper: 1000,
  wallet: { gold: 0, locked: 0 }, inventory: { pages: 1, slots, cooldown: 0, originalCatalogVersion: 2 },
  stall: { name: 'Quầy', open: 10, next: 100, log: [], rows } });
const row = (id, count, copper, slot = 1) => ({ lot: slot, slot, item: { id, count }, copper, gold: 0, at: Date.now() });
const full = () => Array.from({ length: 30 }, (_, i) => ({ slot: 100 + i, id: gear.id, count: 1 }));

function harness(roles, onlineIds = []) {
  const clients = new Set(onlineIds.map(id => ({ ready: true, role: roles.find(r => r.id === id) })));
  const refreshed = [];
  const send = () => {}, save = () => {};
  const ledger = createLedger({ settings: economyRules });
  ledger.watch(() => roles);
  const inventory = createInventory({ send, save });
  const mail = createMail({ send, clients, roles: () => roles, save, inventory });
  const stall = createStall({ send, clients, roles: () => roles, save, inventory, mail, ledger });
  const admin = createAdmin({
    local: true, roles: () => roles, scenes: new Map(), ledger, log: () => {}, save, flush: async () => {}, init: () => {},
    grant: (r, id, count, mint) => inventory.grant(r, id, count, false, mint),
    recall: (r, itemId) => stall.recall(r, itemId),
    online: r => [...clients].find(p => p.role === r) || null,
    refresh: ws => refreshed.push(ws.role.id),
    random: () => 0.5,
  });
  async function call(method, route, payload) {
    const req = Readable.from(payload ? [Buffer.from(JSON.stringify(payload))] : []);
    Object.assign(req, { method, url: '/admin-api/' + route, headers: { host: 'localhost', 'x-vlcm-admin': '1' } });
    let status, text;
    const res = { setHeader() {}, writeHead(s) { status = s; }, end(b) { text = b; } };
    await admin.handle(req, res, '/admin-api/' + route, '127.0.0.1');
    return { status, body: JSON.parse(text) };
  }
  return { admin, call, ledger, stall, clients, refreshed };
}
const units = (r, id) => r.inventory.slots.filter(it => it.id === id).reduce((n, it) => n + it.count, 0);

test('GET bots: only bot roles, with bag, stall, per-item aggregate and totals', async () => {
  const roles = [
    role(1, 'ltbot001', [{ slot: 100, id: POTION, count: 7, bind: true }], [row(POTION, 4, 400), row(POTION, 1, 50, 2)]),
    role(2, 'ltbot002', [{ slot: 100, id: POTION, count: 3 }]),
    role(3, 'ltuan', [{ slot: 100, id: POTION, count: 99 }], [row(POTION, 9, 9)]),
  ];
  const h = harness(roles, [2]);
  h.ledger.botSale(POTION, 6);
  const { status, body } = await h.call('GET', 'bots');
  assert.equal(status, 200);
  assert.deepEqual(body.bots.map(b => [b.id, b.account, b.online]), [[1, 'ltbot001', false], [2, 'ltbot002', true]]);
  assert.deepEqual([body.bots[0].level, body.bots[0].scene, body.bots[0].copper, body.bots[0].stall.name], [20, 20001, 1000, 'Quầy']);
  assert.deepEqual([body.bots[0].bag[0].id, body.bots[0].bag[0].count, body.bots[0].bag[0].bound], [POTION, 7, true]);
  assert.deepEqual([body.bots[0].stall.rows[0].count, body.bots[0].stall.rows[0].copper], [4, 400]);
  assert.ok(body.bots[0].stall.rows[0].listedAt > 0);
  const [p] = body.items;
  assert.deepEqual([p.id, p.held, p.listings, p.listed, p.averagePrice, p.soldToday, p.soldTotal], [POTION, 10, 2, 5, 90, 6, 6]);
  assert.deepEqual(body.totals, { bots: 2, online: 1, copper: 2000, listings: 2 });
});

test('a stall purchase from a bot by a real player is counted as sold', () => {
  const seller = role(1, 'ltbot001', [], [row(POTION, 3, 30)]), buyer = role(2, 'alice'), other = role(3, 'ltbot002');
  const h = harness([seller, buyer, other]);
  const buy = (who, listed) => {
    const w = new Writer();
    w.i32(1).i16(listed.slot).u32(listed.lot).i32(listed.item.id).i32(listed.copper).i32(listed.gold).i32(listed.item.count);
    h.stall.handle({ ready: true, role: who }, createStall.C.Buy, w.bytes());
  };
  buy(buyer, seller.stall.rows[0]);
  seller.stall.rows.push(row(POTION, 2, 20, 2));
  buy(other, seller.stall.rows[0]);
  assert.equal(seller.stall.rows.length, 0);
  assert.deepEqual(h.ledger.botSales(), { today: { [POTION]: 3 }, total: { [POTION]: 3 } });
});

test('market plan config validation', () => {
  const check = value => validate('bot-market', value, { paused: false, maxListingsPerBot: 8, items: [] }, { items });
  const plan = item => ({ paused: false, maxListingsPerBot: 8, items: [item] });
  const ok = check(plan({ id: POTION, target: 0, price: 1 }));
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.value.items[0].maxPerBot, 2);
  for (const bad of [{ id: 123456789, target: 1, price: 1 }, { id: POTION, target: -1, price: 1 }, { id: POTION, target: 1, price: 0 },
    { id: POTION, target: 1, price: 1.5 }, { id: POTION, target: 1, price: 1, maxPerBot: -1 }, { id: POTION, target: 1, price: 1, gold: 5 }])
    assert.ok(check(plan(bad)).errors.length, JSON.stringify(bad));
  assert.ok(check({ ...plan({ id: POTION, target: 1, price: 1 }), maxListingsPerBot: -1 }).errors.length);
  assert.ok(check({ paused: false, maxListingsPerBot: 8, items: [{ id: POTION, target: 1, price: 1 }, { id: POTION, target: 2, price: 2 }] }).errors.length);
});

test('seed spreads stock over bots, online first, skipping full bags, and books it as seed', async () => {
  const roles = [role(1, 'ltbot001', full()), role(2, 'ltbot002'), role(3, 'ltbot003'), role(4, 'ltbot004'), role(5, 'alice')];
  const h = harness(roles, [1, 4]);
  const { status, body } = await h.call('POST', 'bots/seed', { itemId: POTION, count: 7, bots: 3 });
  assert.equal(status, 200);
  assert.deepEqual(body.given.map(g => g.count), [3, 2, 2]);
  assert.equal(body.given[0].id, 4, 'the online bot with room comes first');
  assert.equal(body.missing, 0);
  assert.equal(roles.slice(1, 4).reduce((n, r) => n + units(r, POTION), 0), 7);
  assert.equal(units(roles[0], POTION) + units(roles[4], POTION), 0);
  assert.deepEqual(h.refreshed, [4]);
  assert.deepEqual(h.ledger.summary().days[0].items, { seed: 7 });

  const none = harness([role(1, 'ltbot001', full())]);
  assert.equal((await none.call('POST', 'bots/seed', { itemId: POTION, count: 1 })).status, 400);
  for (const bad of [{ itemId: 123456789, count: 1 }, { itemId: POTION, count: 0 }, { itemId: POTION, count: 1, quality: 3 }, { itemId: POTION, count: 1, bots: 0 }])
    assert.equal((await h.call('POST', 'bots/seed', bad)).status, 400, JSON.stringify(bad));
});

test('seeded equipment takes the chosen colour and its extra lines, one slot each', async () => {
  const bot = role(1, 'ltbot001');
  const h = harness([bot]);
  const { status } = await h.call('POST', 'bots/seed', { itemId: gear.id, count: 2, quality: 4 });
  assert.equal(status, 200);
  const pieces = bot.inventory.slots.filter(it => it.id === gear.id);
  assert.equal(pieces.length, 2);
  const lines = require('../src/gameplay/equip-quality.cjs').linesFor(4);
  for (const it of pieces) assert.deepEqual([it.count, it.quality, it.opts.length, !!it.bind], [1, 4, lines, false]);
});

test('recall returns stall stock to the bag, or by mail when the bag is full', async () => {
  const roles = [
    role(1, 'ltbot001', [], [row(POTION, 4, 40), row(gear.id, 1, 100, 2)]),
    role(2, 'ltbot002', full(), [row(POTION, 2, 20)]),
    role(3, 'alice', [], [row(POTION, 1, 10)]),
  ];
  const h = harness(roles);
  const one = await h.call('POST', 'bots/recall', { itemId: POTION });
  assert.equal(one.status, 200);
  assert.deepEqual([one.body.rows, one.body.mailed], [2, 1]);
  assert.equal(units(roles[0], POTION), 4);
  assert.deepEqual(roles[0].stall.rows.map(r => r.item.id), [gear.id]);
  assert.deepEqual(roles[1].mail.list[0].items.map(i => [i.id, i.count]), [[POTION, 2]]);
  assert.equal(roles[2].stall.rows.length, 1, 'players are left alone');
  const all = await h.call('POST', 'bots/recall', {});
  assert.equal(all.body.rows, 1);
  assert.equal(roles[0].stall.rows.length, 0);
});

test('market-plan endpoint needs the load-test key and counts bot listings per item', t => {
  const saved = structuredClone(planConfig);
  t.after(() => Object.assign(planConfig, saved));
  Object.assign(planConfig, { paused: true, maxListingsPerBot: 3, items: [{ id: POTION, target: 5, price: 12 }] });
  const h = harness([role(1, 'ltbot001', [], [row(POTION, 4, 40), row(POTION, 1, 10, 2)]), role(2, 'ltbot002', [], [row(POTION, 1, 10)]),
    role(3, 'alice', [], [row(POTION, 1, 10)])]);
  const key = 'k'.repeat(20), check = createLoadtestCheck(key);
  const ask = (method, header, using = check) => planReply(method, header, using, h.admin.marketPlan);
  assert.equal(ask('GET', undefined).status, 404);
  assert.equal(ask('GET', 'wrong'.repeat(5)).status, 404);
  assert.equal(ask('POST', key).status, 404);
  assert.equal(ask('GET', key, createLoadtestCheck(undefined)).status, 404);
  const { status, body } = ask('GET', key);
  assert.equal(status, 200);
  const { updatedAt, ...rest } = body;
  assert.ok(Number.isFinite(updatedAt));
  assert.deepEqual(rest, { paused: true, maxListingsPerBot: 3, items: [{ id: POTION, target: 5, price: 12, maxPerBot: 2 }], listed: { [POTION]: 3 } });
});

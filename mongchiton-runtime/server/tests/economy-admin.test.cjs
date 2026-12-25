const { test } = require('node:test'), assert = require('node:assert/strict');
const createAdmin = require('../src/admin/http.cjs');
const { createLedger } = require('../src/monitoring/economy.cjs');
const { validate } = require('../src/config/validate.cjs');
const defaults = require('../data/economy.json');

const role = (id, account, copper, extra = {}) => ({ id, account, name: 'R' + id, level: 10, copper, ...extra });
async function get(admin, route, headers = { host: 'localhost', 'x-vlcm-admin': '1' }) {
  let status, text;
  const res = { setHeader() {}, writeHead(s) { status = s; }, end(b) { text = b; } };
  await admin.handle({ method: 'GET', url: '/admin-api/' + route, headers }, res, '/admin-api/' + route, '127.0.0.1');
  return { status, body: JSON.parse(text) };
}

test('GET economy: daily buckets, totals, richest roles with bot flags, listed prices and alerts', async () => {
  const roles = [
    role(1, 'alice', 100, { depot: { copper: 50 }, guildData: { id: 1, copper: 999, members: [] },
      stall: { rows: [{ item: { id: 900001, count: 10 }, copper: 500, gold: 0 }, { item: { id: 900001, count: 1 }, copper: 100, gold: 0 },
        { item: { id: 900101, count: 1 }, copper: 0, gold: 5 }] } }),
    role(2, 'ltbot007', 5000000),
    ...Array.from({ length: 25 }, (_, i) => role(10 + i, 'user' + i, i)),
  ];
  const ledger = createLedger({ settings: defaults });
  ledger.watch(() => roles);
  roles[0].copper += 3000000;
  ledger.source(roles[0], 'quest', 3000000);
  const admin = createAdmin({ local: true, roles: () => roles, scenes: new Map(), ledger });

  const { status, body } = await get(admin, 'economy');
  assert.equal(status, 200);
  assert.deepEqual(body.days[0].created, { quest: 3000000 });
  assert.equal(body.days[0].createdTotal, 3000000);
  assert.equal(body.totals.roles, 27);
  assert.equal(body.totals.copper, 3000150 + 5000000 + 300);
  assert.equal(body.totals.botCopper, 5000000);
  assert.equal(body.totals.depot, 50);
  assert.equal(body.totals.guildFunds, 999);
  assert.equal(body.top.length, 20);
  assert.deepEqual(body.top.slice(0, 2).map(r => [r.id, r.bot, r.copper, r.depot, r.level]), [[2, true, 5000000, 0, 10], [1, false, 3000100, 50, 10]]);
  assert.equal(body.stall.length, 1, 'tpoint-only listings have no copper price');
  assert.deepEqual([body.stall[0].id, body.stall[0].listings, body.stall[0].count, body.stall[0].average], [900001, 2, 11, 75]);
  assert.deepEqual(body.tax, { stall: 0.05, trade: 0.05 });
  assert.deepEqual(body.alerts.hourly.map(r => [r.id, r.gained]), [[1, 3000000]]);
  assert.deepEqual(body.alerts.transfers, []);

  assert.equal((await get(admin, 'economy', { host: 'localhost' })).status, 403, 'the CSRF header is required');
});

test('economy config validation', () => {
  const check = change => { const v = structuredClone(defaults); change(v); return validate('economy', v, defaults, { items: new Map([[9318, {}]]) }).errors; };
  assert.deepEqual(check(() => {}), []);
  assert.deepEqual(check(v => { v.stallTax = 0; v.tradeTax = 1; v.alerts.transferCopper = 0; v.botAccountPrefixes = []; }), []);
  assert.ok(check(v => { v.stallTax = 1.5; }).length);
  assert.ok(check(v => { v.tradeTax = -0.1; }).length);
  assert.ok(check(v => { v.tradeTax = '5%'; }).length);
  assert.ok(check(v => { delete v.stallTax; }).length);
  assert.ok(check(v => { v.alerts.hourlyGainCopper = 1.5; }).length);
  assert.ok(check(v => { delete v.alerts.transferCopper; }).length);
  assert.ok(check(v => { v.botAccountPrefixes = ['.*']; }).length);
});

const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createLedger, taxOf, ledgerFile } = require('../src/monitoring/economy.cjs');

const settings = { alerts: { hourlyGainCopper: 100, transferCopper: 500 } };
const role = (id, copper, extra = {}) => ({ id, name: 'R' + id, copper, ...extra });
function setup(roles, start = new Date(2026, 11, 1, 12).getTime()) {
  const clock = { t: start };
  const ledger = createLedger({ now: () => clock.t, settings });
  ledger.watch(() => roles);
  return { ledger, clock };
}

test('tax is the floor of the rate and never exceeds the amount', () => {
  assert.equal(taxOf(300, 0.05), 15);
  assert.equal(taxOf(19, 0.05), 0);
  assert.equal(taxOf(100, 0.29), 29, 'no float rounding loss');
  assert.equal(taxOf(10, 5), 10);
  assert.equal(taxOf(10, 0), 0);
  assert.equal(taxOf(10, undefined), 0);
});

test('created, destroyed and moved copper are bucketed per local day; unreported changes are "other"', () => {
  const a = role(1, 1000), b = role(2, 1000, { depot: { copper: 50 } });
  const roles = [a, b], { ledger, clock } = setup(roles);
  a.copper += 30; ledger.source(a, 'monster', 30);
  a.copper -= 10; ledger.sink(a, 'npcBuy', 10);
  a.copper -= 200; b.copper += 190; ledger.transfer('trade', a, b, 200, 10);
  // A depot move is neither created nor destroyed; an unreported change is.
  b.copper -= 40; b.depot.copper += 40;
  a.copper += 7;
  ledger.sweep(); ledger.sweep();
  let [day] = ledger.summary().days;
  assert.equal(day.date, '2026-12-01');
  assert.deepEqual(day.created, { monster: 30, other: 7 });
  assert.deepEqual(day.destroyed, { npcBuy: 10, tax: 10 });
  assert.deepEqual(day.transfers, { trade: { count: 1, volume: 200, tax: 10 } });
  assert.deepEqual([day.createdTotal, day.destroyedTotal], [37, 20]);

  clock.t += 86400000;
  roles.splice(0, 1);                       // a deleted character takes its copper with it
  ledger.sweep();
  [day] = ledger.summary().days;
  assert.equal(day.date, '2026-12-02');
  assert.deepEqual(day.destroyed, { removed: a.copper });
});

test('only the last 30 days are kept', () => {
  const a = role(1, 0), { ledger, clock } = setup([a]);
  for (let i = 0; i < 40; i++) { a.copper++; ledger.source(a, 'quest', 1); clock.t += 86400000; }
  assert.equal(ledger.summary().days.length, 30);
});

test('hourly gains age out, admin grants are not gains, large transfers are listed', () => {
  const a = role(1, 10000), b = role(2, 0), { ledger, clock } = setup([a, b]);
  b.copper += 80; ledger.source(b, 'monster', 80);
  b.copper += 5000; ledger.source(b, 'admin', 5000);
  a.copper -= 499; b.copper += 499; ledger.transfer('stall', a, b, 499);
  assert.equal(ledger.summary().large.length, 0);
  a.copper -= 500; b.copper += 475; ledger.transfer('stall', a, b, 500, 25);
  assert.deepEqual(ledger.summary().large.map(t => [t.kind, t.from, t.to, t.amount]), [['stall', 1, 2, 500]]);
  assert.deepEqual(ledger.summary().hourly, [{ roleId: 2, gained: 80 + 499 + 475 }]);
  clock.t += 61 * 60000;
  assert.deepEqual(ledger.summary().hourly, []);
});

test('an escrowed gift is counted once and released without creating copper', () => {
  const guest = role(1, 1000), host = role(2, 0), { ledger } = setup([guest, host]);
  guest.copper -= 101; ledger.escrow('feast', guest, host, 101, 51, 'social');
  host.copper += 50; ledger.release(host, 50);
  ledger.sweep();
  const [day] = ledger.summary().days;
  assert.deepEqual(day.created, {});
  assert.deepEqual(day.destroyed, { social: 51 });
  assert.equal(day.transfers.feast.volume, 101);
});

test('the ledger is written next to the state file and read back', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mct-ledger-'));
  try {
    const file = ledgerFile(path.join(dir, 'state.json'));
    assert.equal(file, path.join(dir, 'economy-ledger.json'));
    const a = role(1, 100), roles = () => [a];
    const first = createLedger({ settings });
    first.start({ file, roles });
    a.copper += 25; first.source(a, 'quest', 25);
    a.copper += 5;                          // picked up by the final sweep
    await first.close();
    const second = createLedger({ settings });
    second.start({ file, roles });
    assert.deepEqual(second.summary().days[0].created, { quest: 25, other: 5 });
    await second.close();

    await fs.writeFile(file, '{broken');
    const errors = [], third = createLedger({ settings, onError: e => errors.push(e) });
    third.start({ file, roles });
    assert.equal(errors.length, 1);
    assert.deepEqual(third.summary().days, []);
    assert.equal(await fs.readFile(file + '.corrupt', 'utf8'), '{broken', 'the unreadable file is kept');
    await third.close();
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

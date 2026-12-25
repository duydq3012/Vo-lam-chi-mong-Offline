const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createEventLog } = require('../src/monitoring/event-log.cjs');

const tempDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mct-events-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const lines = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse);
const role = { id: 7, name: 'lt001', account: 'lt001', scene: 20001, x: 1, y: 2 };

test('disabled log does nothing', async () => {
  const log = createEventLog({ file: '' });
  assert.equal(log.enabled, false);
  const ws = { role };
  log.emit('login', ws, {});
  log.packet(ws, 3);
  log.startSampler(new Set());
  assert.equal(ws.packetCounts, undefined);
  await log.flush();
  await log.close();
});

test('lines are buffered, appended in order with the character context, and flushed on close', async (t) => {
  const file = path.join(tempDir(t), 'sub', 'events.jsonl');
  const log = createEventLog({ file, flushMs: 60000, now: () => 123 });
  log.emit('login', { role }, { ip: '1.2.3.4' });
  assert.equal(fs.existsSync(file), false, 'emit never writes synchronously');
  await log.flush();
  log.emit('level_up', role, { level: 2 });
  log.emit('metrics', null, { connections: 1 });
  await log.close();
  log.emit('late', role, {});
  await log.flush();
  const rows = lines(file);
  assert.deepEqual(rows.map((r) => r.ev), ['login', 'level_up', 'metrics']);
  assert.deepEqual(rows[0], { t: 123, ev: 'login', role: 7, name: 'lt001', account: 'lt001', scene: 20001, x: 1, y: 2, ip: '1.2.3.4' });
  assert.equal(rows[1].role, 7);
  assert.equal(rows[2].role, undefined);
});

test('the file rotates to .1 at the size limit', async (t) => {
  const file = path.join(tempDir(t), 'events.jsonl');
  fs.writeFileSync(file, 'x'.repeat(90) + '\n');
  const log = createEventLog({ file, maxBytes: 100, flushMs: 60000 });
  log.emit('first', null, {});
  await log.flush();
  assert.equal(fs.readFileSync(file + '.1', 'utf8').length, 91);
  assert.deepEqual(lines(file).map((r) => r.ev), ['first']);
  log.emit('second', null, { pad: 'y'.repeat(100) });
  await log.close();
  assert.deepEqual(lines(file + '.1').map((r) => r.ev), ['first']);
  assert.deepEqual(lines(file).map((r) => r.ev), ['second']);
});

test('a write failure is reported once and does not throw', async (t) => {
  const dir = tempDir(t);
  const errors = [];
  const log = createEventLog({ file: dir, flushMs: 60000, onError: (e) => errors.push(e) });
  log.emit('a', null, {});
  await log.flush();
  log.emit('b', null, {});
  await log.close();
  assert.equal(errors.length, 1);
});

test('the sampler reports metrics, packet counts and money changes', async (t) => {
  const file = path.join(tempDir(t), 'events.jsonl');
  const counters = { packetsIn: 0, packetsOut: 0, packetErrors: 0, rateLimited: 0, backpressure: 0 };
  const log = createEventLog({ file, sampleMs: 20, flushMs: 60000, metrics: counters });
  const ws = { ready: true, role: { ...role, copper: 10 } };
  t.after(() => log.close());
  log.startSampler(new Set([ws]));
  const rows = async () => { await log.flush(); return fs.existsSync(file) ? lines(file) : []; };
  const until = async (pick) => {
    for (let i = 0; i < 200; i++) {
      const found = (await rows()).find(pick);
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw Error('no matching line');
  };
  await until((r) => r.ev === 'metrics');
  counters.packetsIn += 2;
  log.packet(ws, 3);
  log.packet(ws, 3);
  log.tick(4);
  log.saved(12, 5);
  ws.role.copper = 25;
  const sample = await until((r) => r.ev === 'metrics' && r.ticks === 1);
  assert.equal(sample.connections, 1);
  assert.equal(sample.ready, 1);
  assert.equal(sample.tickMaxMs, 4);
  assert.equal(sample.saveMaxMs, 12);
  assert.equal(sample.serializeMaxMs, 5);
  assert.deepEqual(sample.topPackets, { 3: 2 });
  assert.ok(sample.packetsInPerSec > 0 && sample.rss > 0);
  assert.equal((await until((r) => r.ev === 'money')).dCopper, 15);
  assert.equal(ws.packetCounts.get(3), 2);
  // Before the temp directory is removed, so the last flush still has somewhere to go.
  await log.close();
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createNames, MAX_LENGTH } = require('../loadtest/names.cjs');
const { dailyShare, targetOnline, vnHour, sessionMs, breakMs } = require('../loadtest/live.cjs');
const { createRecorder } = require('../loadtest/recorder.cjs');
const { createRng } = require('../loadtest/rng.cjs');
const { readConfig } = require('../loadtest/run.cjs');
const chat = require('../loadtest/chat.cjs');

const accounts = Array.from({ length: 500 }, (_, i) => 'ltbot' + String(i + 1).padStart(3, '0'));

test('names are deterministic, unique and short enough for the client', () => {
  const names = createNames(7, accounts);
  assert.deepEqual([...createNames(7, accounts)], [...names]);
  assert.notEqual(createNames(8, accounts).get('ltbot001').candidates[0], names.get('ltbot001').candidates[0]);
  const all = [...names.values()].flatMap((n) => n.candidates);
  assert.equal(new Set(all.map((n) => n.toLowerCase())).size, all.length);
  for (const { candidates } of names.values()) assert.ok(candidates.length >= 2);
  for (const name of all) {
    assert.ok(name.length >= 2 && name.length <= MAX_LENGTH, name);
    assert.equal(name, name.normalize('NFC').trim());
    assert.doesNotMatch(name, /ltbot|[\x00-\x1f\x7f]/);
  }
  // A larger pool keeps the names of the accounts that were already there.
  assert.equal(createNames(7, accounts.slice(0, 20)).get('ltbot005').candidates[0], names.get('ltbot005').candidates[0]);
});

test('the online target follows the Vietnamese day', () => {
  assert.equal(vnHour(Date.UTC(2026, 0, 1, 13, 30)), 20.5);
  assert.equal(targetOnline(40, 20.5), 40);
  for (const hour of [2, 3, 4, 5, 6]) assert.ok(dailyShare(hour) >= 0.2 && dailyShare(hour) <= 0.3, `hour ${hour}`);
  for (const hour of [19, 20, 21, 22]) assert.ok(dailyShare(hour) >= 0.9, `hour ${hour}`);
  for (const hour of [10, 12, 15]) assert.ok(dailyShare(hour) > 0.4 && dailyShare(hour) < 0.8, `hour ${hour}`);
  assert.equal(dailyShare(24), dailyShare(0));
  assert.equal(targetOnline(1, 4), 1);
});

test('sessions and breaks stay in their ranges', () => {
  const rng = createRng(3);
  for (let i = 0; i < 2000; i++) {
    const session = sessionMs(rng) / 60000, pause = breakMs(rng) / 60000;
    assert.ok(session >= 20 && session <= 120);
    assert.ok(pause >= 10 && pause <= 240);
  }
});

test('live statistics and logs stay bounded', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mct-bots-stats-'));
  let clock = 0;
  const recorder = createRecorder({ out: dir, rolling: true, maxSamples: 100, maxBuckets: 6, rotateBytes: 100000, keep: 3, now: () => clock });
  try {
    for (let i = 0; i < 20000; i++) {
      clock += 100;
      recorder.latency('cast', i);
      recorder.action('ltbot001', 'walk', false, { reason: 'blocked for ' + i });
    }
    const sizes = recorder.sizes();
    assert.equal(sizes.samples, 100);
    assert.ok(sizes.reasons <= 51, String(sizes.reasons));
    assert.equal(sizes.buckets, 6);
    // The percentiles describe the recent window, the maximum the whole run.
    assert.ok(recorder.summary().latencyMs.cast.p50 > 19000);
    assert.equal(recorder.summary().latencyMs.cast.count, 20000);
  } finally {
    await recorder.close();
  }
  const logs = (await fs.readdir(dir)).filter((f) => f.startsWith('bots.log')).sort();
  assert.deepEqual(logs, ['bots.log', 'bots.log.1', 'bots.log.2']);
  for (const file of logs) assert.ok((await fs.stat(path.join(dir, file))).size <= 170000, file);
  await fs.rm(dir, { recursive: true, force: true });
});

test('live settings have their own defaults', () => {
  const env = { LOADTEST_PASSWORD: 'secret-pass' };
  const live = readConfig(['--live'], env);
  assert.equal(live.count, 40);
  assert.equal(live.accounts.length, 80);
  assert.equal(live.accounts[0], 'ltbot001');
  assert.equal(live.logPackets, 'none');
  assert.equal(live.names.size, 80);
  assert.ok(!live.mix.some((m) => m.name === 'churn'));
  assert.equal(readConfig(['--duration', '0'], env).live, true);
  const load = readConfig([], env);
  assert.equal(load.live, false);
  assert.equal(load.names, null);
});

test('a live bot keeps quiet between lines', async () => {
  const sent = [];
  const bot = {
    ready: true, me: { dead: false, level: 3, scene: 20001 }, config: { live: true, timeScale: 1 }, rng: createRng(5),
    data: { scene: () => ({ name: 'Chung Nam Sơn 2' }) }, progress() {},
    async request(action) { sent.push(action); return {}; },
  };
  assert.equal(await chat.say(bot, 'greet'), true);
  for (let i = 0; i < 50; i++) assert.equal(await chat.say(bot, 'party'), false);
  assert.equal(sent.length, 1);
  assert.ok(bot.talkAt - Date.now() > 60000);
});

test('live whispers and team lines wait out the same quiet time', async () => {
  const social = require('../loadtest/social.cjs');
  const sent = [];
  const bot = {
    ready: true, me: { id: 1, dead: false, level: 3, scene: 20001 }, config: { live: true, timeScale: 1 }, rng: createRng(5),
    model: { team: { members: [1, 2] } }, coordinator: { pick: () => ({ me: { name: 'Other' } }) },
    data: { scene: () => null }, progress() {}, async think() {},
    async request(action) { sent.push(action); return {}; },
  };
  for (let i = 0; i < 200; i++) await social.chat(bot);
  assert.equal(sent.length, 1);
});
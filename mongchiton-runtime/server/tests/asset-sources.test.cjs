// Asset enumeration sources (server/scripts/asset-sources.cjs), fetch-assets --from-misses and the
// server's runtime CDN miss log (server/src/assets/miss-log.cjs). See docs/ASSET-AUDIT.md.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFile } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const SRC = require('../scripts/asset-sources.cjs');
const { createMissLog, fromEnv } = require('../src/assets/miss-log.cjs');

const ROOT = path.resolve(__dirname, '../..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Preload that replaces global fetch: every outbound request is logged and answered 404 locally.
const SPY = `const fs=require('fs');globalThis.fetch=async(u,o)=>{fs.appendFileSync(process.env.FETCH_LOG,(o&&o.method||'GET')+' '+String(u)+'\\n');return new Response('',{status:404});};`;

test('tick files follow the client players: cap 120, cycle_stage 24, uncapped root of 18zhang/anqi movies', () => {
  const live = (ticks, extra = {}) => ({ id: 3, live: { ticks }, ...extra });
  assert.equal(SRC.tickCount('res/data/mc/gugu9jian/3.swf', live(32, { frames: 32 })), 32);
  assert.equal(SRC.tickCount('program526/skin/ui.tse', live(600, { name: 'ui.char.menu.btn.mc' })), 0);
  assert.equal(SRC.tickCount('program526/skin/ui.tse', live(1)), 0);
  assert.equal(SRC.tickCount('program526/skin/ui.tse', { id: 1 }), 0);
  assert.equal(SRC.tickCount('program526/skin/skin.tse', live(300, { name: 'cycle_stage', frames: 25 })), 24);
  assert.equal(SRC.tickCount('res/data/mc/18zhang/long3.swf', live(200, { id: 0 })), 200);
  assert.equal(SRC.tickCount('res/data/mc/18zhang/long3.swf', live(200, { id: 4 })), 0);
});

test('templated art families: escort carts by kind, login sect ids, nested leaves', () => {
  const files = SRC.artFiles();
  assert.ok(files.includes('res/data/mc/biaoche/yunbiao/1.swf'));
  assert.ok(files.includes('res/data/mc/biaoche/shengji/3.swf'));
  assert.ok(!files.some(f => /biaoche\/\d+\//.test(f)), 'cart directories are kinds, not numbers');
  assert.ok(files.includes('program526/skin/JingGaoJieMie/Group16.tse'));
  const gumu = SRC.artLeaves('res/data/mc/denglu2/gumu.swf', false);
  assert.equal(gumu.length, 15);
  assert.equal(gumu[0], 'art/res/data/mc/denglu2/gumu.swf/1.png');
  assert.equal(gumu[14], 'art/res/data/mc/denglu2/gumu.swf/29.png');
  assert.equal(SRC.artLeaves('res/data/mc/denglu2/shaolin.swf', false).length, 8);
  const cart = SRC.artLeaves('res/data/mc/biaoche/yunbiao/2.swf', false);
  assert.deepEqual([cart[0], cart.at(-1), cart.length], ['art/res/data/mc/biaoche/yunbiao/2.swf/0@2.png', 'art/res/data/mc/biaoche/yunbiao/2.swf/0@30.png', 29]);
  assert.deepEqual(SRC.artLeaves('res/data/mc/biaoche/yunbiao/2.swf', true), [], 'with an index the frames come from it');
  assert.deepEqual(SRC.artLeaves('program526/game/TGameLoader.swf', true), ['art/program526/game/TGameLoader.swf/LoadingUi_LoadingUI_dataClass/10.png']);
});

test('probe ranges cover the gaps inside each cluster of known ids, padded, and nothing far away', () => {
  assert.deepEqual(SRC.clusters([100, 150, 400, 10100, 10110], 150, 20), [[80, 170], [380, 420], [10080, 10130]]);
  assert.deepEqual(SRC.clusters([5, 0, -3, 1.5], 10, 20), [[1, 25]]);
  const r = SRC.probeRanges({ model: new Set([200]), gear: new Set([10111]), effect: new Set([2475, 2476]), icon: new Set([3000]), iconBig: new Set(), iconAny: new Set(), midf: [10131] });
  assert.deepEqual(r.mid, [[180, 220], [10091, 10131]]);
  assert.deepEqual(r.eid, [[2455, 2496]]);
  assert.deepEqual(r.icon, [[2970, 3030]]);
  assert.deepEqual(r.iconBig, []);
});

test('a probe range grows only while its edge still hits, and merges with its neighbour', () => {
  const have = new Set([95, 101, 118, 140, 205]);
  // Top: 111..120 holds 118 -> 130; 121..130 holds nothing -> stop. Bottom: 100..109 holds 101 -> 90;
  // 90..99 holds 95 -> 80; 80..89 holds nothing -> stop. 140 and 205 are never reached.
  assert.deepEqual(SRC.grow([[100, 120]], n => have.has(n), 10), [[80, 130]]);
  assert.deepEqual(SRC.grow([[100, 120], [125, 150]], n => have.has(n), 10), [[80, 150]]);
  assert.deepEqual(SRC.grow([[100, 120]], () => true, 10, 30), [[70, 150]], 'limit caps the walk per side');
  assert.deepEqual(SRC.grow([[1, 5]], () => true, 10, 20), [[1, 25]]);
});

test('runtime misses are read back with a category; unsafe paths are dropped', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mct-misses-'));
  const prev = process.env.CDN_MISS_LOG;
  try {
    const file = path.join(dir, 'm.json');
    await fs.writeFile(file, JSON.stringify({ paths: { 'art/a.swf/0@t3.png': {}, '/res/data/ico_jpg/icon_1.jpg': {}, 'rese/1/aa/bb.vres': {}, 'res/../../x': {}, 'v/7c1bebf98598/rese/1/aa/b.vres': {}, 'res/data/avatar/effect/eid1.tse': {} } }));
    process.env.CDN_MISS_LOG = file;
    assert.deepEqual(SRC.missEntries(ROOT), [['art/a.swf/0@t3.png', 'art'], ['res/data/ico_jpg/icon_1.jpg', 'ico'], ['rese/1/aa/bb.vres', 'avatar'], ['v/7c1bebf98598/rese/1/aa/b.vres', 'data'], ['res/data/avatar/effect/eid1.tse', 'avatar']]);
  } finally {
    if (prev === undefined) delete process.env.CDN_MISS_LOG; else process.env.CDN_MISS_LOG = prev;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('miss log: deduplicated, written in batches, flushed at close, disabled with 0', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mct-misslog-'));
  try {
    const file = path.join(dir, 'misses.json');
    const log = createMissLog({ file, flushMs: 60000 });
    for (let i = 0; i < 500; i++) log.record('/art/x.swf/0.png', 'miss');
    log.record('res/ui/1.jpg', 'fetched');
    await assert.rejects(fs.readFile(file), { code: 'ENOENT' }, 'record() never writes');
    assert.equal(log.pending(), 2);
    await log.flush();
    let j = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.deepEqual(Object.keys(j.paths), ['art/x.swf/0.png', 'res/ui/1.jpg']);
    assert.equal(j.paths['art/x.swf/0.png'].count, 500);
    assert.equal(j.paths['res/ui/1.jpg'].kind, 'fetched');
    log.record('art/x.swf/0.png', 'fetched');
    log.close();
    j = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.equal(j.paths['art/x.swf/0.png'].count, 501);
    assert.equal(j.paths['art/x.swf/0.png'].kind, 'fetched');
    // A new process merges into the existing file.
    const again = createMissLog({ file, flushMs: 60000 });
    again.record('res/ui/1.jpg', 'miss');
    await again.flush();
    again.close();
    j = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.equal(j.paths['res/ui/1.jpg'].count, 2);
    assert.equal(fromEnv({ CDN_MISS_LOG: '0' }).enabled, false);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('server logs OFFLINE misses to the miss file in batches and makes no outbound request', { timeout: 30000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mct-missrun-'));
  await fs.writeFile(path.join(dir, 'spy.cjs'), SPY);
  const log = path.join(dir, 'misses.json'), port = 42101;
  const child = spawn(process.execPath, ['--require', path.join(dir, 'spy.cjs'), 'server/index.cjs'], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, MYSQL_URL: '', REDIS_URL: '', OFFLINE: '1', PORT: String(port), STATE_FILE: path.join(dir, 'state.json'), FETCH_LOG: path.join(dir, 'fetch.log'), CDN_MISS_LOG: log, CDN_MISS_FLUSH_MS: '150' },
  });
  try {
    await once(child.stdout, 'data');
    const miss = `/cdn/art/res/data/mc/miss-log-test.swf/0@t3.png`;
    for (let i = 0; i < 3; i++) assert.equal((await fetch(`http://127.0.0.1:${port}${miss}`)).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${port}/cdn/res/data/sound/sound.tse`)).status, 200);
    let j = null;
    // The batch timer may write the first miss before the other two arrive, so wait for all three.
    const key = 'art/res/data/mc/miss-log-test.swf/0@t3.png';
    for (let i = 0; i < 40 && !(j?.paths?.[key]?.count >= 3); i++) { await sleep(100); try { j = JSON.parse(await fs.readFile(log, 'utf8')); } catch { /* not yet */ } }
    assert.ok(j, 'miss file written by the batch timer');
    assert.deepEqual(Object.keys(j.paths), ['art/res/data/mc/miss-log-test.swf/0@t3.png']);
    assert.equal(j.paths['art/res/data/mc/miss-log-test.swf/0@t3.png'].count, 3);
    assert.equal(j.paths['art/res/data/mc/miss-log-test.swf/0@t3.png'].kind, 'miss');
    await assert.rejects(fs.readFile(path.join(dir, 'fetch.log')), { code: 'ENOENT' });
  } finally {
    if (child.exitCode === null) { const e = once(child, 'exit'); child.kill(); await e; }
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('fetch-assets --from-misses lists only the logged paths still missing, and asks the CDN only for those', { timeout: 60000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mct-frommiss-'));
  try {
    await fs.writeFile(path.join(dir, 'spy.cjs'), SPY);
    const misses = path.join(dir, 'misses.json');
    const gone = 'art/res/data/mc/from-misses-test.swf/0@t7.png';
    await fs.writeFile(misses, JSON.stringify({ paths: { 'res/data/sound/sound.tse': { kind: 'fetched' }, [gone]: { kind: 'miss' } } }));
    const run = args => new Promise(resolve => execFile(process.execPath, ['--require', path.join(dir, 'spy.cjs'), 'server/scripts/fetch-assets.cjs', '--from-misses', ...args],
      { cwd: ROOT, env: { ...process.env, CDN_MISS_LOG: misses, FETCH_LOG: path.join(dir, 'fetch.log') } }, (err, stdout) => resolve({ code: err ? err.code : 0, stdout })));
    const v = await run(['--verify']);
    assert.equal(v.code, 1);
    assert.match(v.stdout, /enumerated 2 paths/);
    assert.match(v.stdout, new RegExp('MISSING art ' + gone.replace(/[.@]/g, '\\$&')));
    assert.doesNotMatch(v.stdout, /MISSING sfx/);
    await assert.rejects(fs.readFile(path.join(dir, 'fetch.log')), { code: 'ENOENT' }, '--verify makes no request');
    const d = await run(['--dry-run']);
    assert.equal(d.code, 0);
    assert.equal((await fs.readFile(path.join(dir, 'fetch.log'), 'utf8')).trim(), 'HEAD https://cdn-mct.tepaylink.vn/h5/' + gone);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

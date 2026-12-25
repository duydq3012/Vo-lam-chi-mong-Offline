const { test } = require('node:test');
const assert = require('node:assert/strict');
const { frame, frames, Writer } = require('../loadtest/codec.cjs');
const { out, parse, S } = require('../loadtest/protocol.cjs');
const { findPath, directions, sceneRoute, stepMs } = require('../loadtest/pathfinding.cjs');
const { createRng } = require('../loadtest/rng.cjs');
const { parseMix, assign } = require('../loadtest/scenarios/index.cjs');
const { createWorldData } = require('../loadtest/world-data.cjs');
const { readConfig } = require('../loadtest/run.cjs');
const { percentiles } = require('../loadtest/recorder.cjs');
const server = require('../src/network/codec.cjs');
const { canStep, route } = require('../src/movement/walk-guard.cjs');
const { Grid } = require('../src/map/collision.cjs');

function grid(rows) {
  const w = rows[0].length, h = rows.length;
  const b = Buffer.alloc(10 + w * h);
  b.write('VMAP');
  b[4] = 1;
  b.writeUInt16BE(w, 6);
  b.writeUInt16BE(h, 8);
  rows.forEach((row, y) => [...row].forEach((c, x) => { b[10 + y * w + x] = c === '#' ? 1 : 0; }));
  return new Grid(b);
}

test('frames round-trip and reject truncation', () => {
  const joined = Buffer.concat([frame(4, Buffer.from([1, 2])), frame(10002)]);
  assert.deepEqual(frames(joined).map((f) => [f.id, f.body.length]), [[4, 2], [10002, 0]]);
  assert.throws(() => frames(joined.subarray(0, joined.length - 1)), /frame/);
});

test('every packet a bot builds passes the server size checks', () => {
  const samples = {
    hello: ['a'.repeat(48), 100001], ready: [20001], stop: [1, 2, 3], walk: [85, 92, [3, 3, 4]],
    chat: [1, 'xin chào'], chat2: [2, 'lt002', 'chào'], attack: [5], cast: [51011, 5], leave: [2], use: [900001, 100],
    equip: [101], openShop: [1030], buy: [1030, 900001, 5], sell: [1030, 101111, 1, 102], pickup: [1900000001],
    talk: [1000], accept: [1000, 4020], taskTalk: [1010, 4020], complete: [1010, 4020], acceptable: [], sheet: [],
    friendAdd: [100002], friendAnswer: [100002, true], friendList: [], teamInvite: [100002], teamAnswer: [true, 100002],
    teamApplyAnswer: [true, 100002], teamLeave: [], teamInfo: [], teamList: [], rankList: [], rankOwn: [], mall: [1],
    look: [100002], revive: [0], pong: [Date.now()], portal: [145, 14], heartbeat: [], tradeRequest: [100002],
    tradeAnswer: [true, 100002], tradeCancel: [], tradeAddItem: [100], tradeCopper: [20], tradeLock: [], tradeConfirm: [],
    split: [100, 5], stallList: [100, 500, 0], stallRemove: [1], stallName: ['Bán đồ rẻ'], stallView: [100002],
    stallBuy: [100002, { slot: 1, lot: 1, id: 900001, copper: 500, gold: 0, count: 5 }], stallMarket: [1], mailClaimAll: [], mailDeleteRead: [],
    abandon: [501], catchStart: [5], catchEnd: [],
  };
  assert.deepEqual(Object.keys(samples).sort(), Object.keys(out).sort());
  for (const [name, args] of Object.entries(samples)) {
    const p = out[name](...args);
    assert.doesNotThrow(() => server.validate(p.id, p.body), name);
  }
});

test('walk packing matches the server route reader, odd and even step counts', () => {
  for (const dirs of [[3], [3, 4], [0, 1, 2, 5, 6]]) {
    const p = out.walk(10, 10, dirs);
    server.validate(p.id, p.body);
    assert.equal(route(p.body).length, dirs.length + 1);
  }
});

test('parsers read what the server writes', () => {
  const w = new server.Writer();
  w.u16(1).u32(7).u8(3).str('Sói').i32(10001).i32(143).u8(0).u16(2).i16(30).i16(40).u8(0).i32(90).i32(100).u8(0).u8(0).u16(0);
  assert.deepEqual(parse(S.entityEnter, w.bytes()).entity,
    { id: 7, type: 'monster', name: 'Sói', cfgId: 10001, level: 2, x: 30, y: 40, hp: 90, maxHp: 100, dead: false });
  const walk = new Writer().u32(9).u16(150).i16(5).i16(5).u8(3).u8(0x33).u8(0x40).bytes();
  assert.deepEqual([parse(S.entityWalk, walk).x, parse(S.entityWalk, walk).y], [8, 6]);
  assert.equal(parse(123456, Buffer.alloc(0)), null);
});

test('task definitions parse with the server writer', () => {
  const { writeInfo } = require('../src/gameplay/tasks.cjs');
  const catalog = require('../data/tasks.json');
  for (const def of catalog.slice(0, 60)) {
    const w = new server.Writer();
    writeInfo(w, def);
    const got = parse(S.taskInfo, w.bytes()).def;
    assert.equal(got.id, def.id);
    assert.equal(got.objectives.length, def.objectives.length);
    assert.equal(got.endNpc.id, def.endNpc.id);
  }
});

test('A* goes around walls without cutting corners', () => {
  const g = grid([
    '.....',
    '.###.',
    '...#.',
    '.#...',
    '.....',
  ]);
  const path = findPath(g, { x: 0, y: 0 }, { x: 4, y: 4 });
  assert.deepEqual(path.at(-1), { x: 4, y: 4 });
  for (let i = 1; i < path.length; i++)
    assert.ok(canStep(g, path[i - 1].x, path[i - 1].y, path[i].x, path[i].y), `step ${i}`);
  assert.equal(directions(path).length, path.length - 1);
  assert.ok(directions(path).every((d) => d >= 0 && d < 8));
  // A solid goal is reached from beside it; a walled-off one is not reached at all.
  assert.ok(findPath(g, { x: 0, y: 0 }, { x: 2, y: 1 }, 1));
  assert.equal(findPath(grid(['..#..', '..#..']), { x: 0, y: 0 }, { x: 4, y: 0 }), null);
});

test('paths on a real map connect the starter NPCs, and portal routes respect level limits', () => {
  const data = createWorldData();
  const g = data.grid(20001);
  const path = findPath(g, { x: 85, y: 92 }, { x: 124, y: 96 }, 3);
  assert.ok(path && path.length > 30);
  assert.equal(sceneRoute(data.scene, 20001, 20002, 1, data.levelLimit), null);
  assert.equal(sceneRoute(data.scene, 20001, 20002, 10, data.levelLimit)[0].target, 20002);
  assert.ok(data.spawns(20001).length > 0);
  assert.ok(data.hpDrugs().has(900001));
});

test('walking pace follows the server movement speed', () => {
  assert.equal(Math.round(stepMs(1, 0, 150)), 167);
  assert.equal(Math.round(stepMs(1, 1, 150)), 236);
});

test('a seed reproduces the run, and the mix is split exactly', () => {
  const draw = (seed) => { const r = createRng(seed); return [r.next(), r.int(1, 9), r.logNormal(100)]; };
  assert.deepEqual(draw('1:lt001'), draw('1:lt001'));
  assert.notDeepEqual(draw('1:lt001'), draw('2:lt001'));
  const mix = parseMix('newbie:35,farmer:25,wanderer:10,social:15,churn:10,idle:5');
  const list = assign(mix, 100, createRng(1));
  assert.equal(list.length, 100);
  assert.equal(list.filter((s) => s === 'newbie').length, 35);
  assert.equal(list.filter((s) => s === 'idle').length, 5);
  assert.throws(() => parseMix('nobody:1'), /unknown scenario/);
});

test('CLI settings are checked and secrets come from the environment', () => {
  const env = { LOADTEST_PASSWORD: 'secret-pass', LOADTEST_KEY: 'k' };
  const config = readConfig(['--count', '3', '--base', 'https://example.test/x'], env);
  assert.deepEqual(config.accounts, ['lt001', 'lt002', 'lt003']);
  assert.equal(config.base, 'https://example.test');
  assert.equal(config.loadtestKey, 'k');
  assert.throws(() => readConfig([], {}), /LOADTEST_PASSWORD/);
  assert.throws(() => readConfig(['--prefix', 'a'], { LOADTEST_PASSWORD: 'xxa001xx' }), /account name/);
  assert.equal(readConfig(['--auth', 'open'], {}).auth, 'open');
});

test('percentiles use nearest rank', () => {
  assert.deepEqual(percentiles(Array.from({ length: 100 }, (_, i) => i + 1)), { p50: 50, p95: 95, p99: 99 });
});

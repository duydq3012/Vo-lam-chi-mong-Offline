// The S1190 feature list (gameplay/unlocks.cjs), the Trưởng Lão quest gates that came back (508 Ám khí,
// 509 Cung, 510 Đan điền) and the serve-time client patch layer (client-patches.cjs), which is now
// empty so the client shows its original text. See docs/FEATURE-UNLOCKS.md.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises'), fsSync = require('node:fs'), os = require('node:os'), path = require('node:path');
const { WebSocket } = require('ws');
const { Writer } = require('../src/network/codec.cjs');
const Unlocks = require('../src/gameplay/unlocks.cjs');
const Weapon = require('../src/gameplay/weapon.cjs');
const { createPatcher, PATCHES, count } = require('../src/client-patches.cjs');

const CDN = path.join(__dirname, '../../client/cdn-mct.tepaylink.vn/h5');
const mirror = (file) => fsSync.readFileSync(path.join(CDN, file), 'utf8');

function readFeatures(body) {
  const ids = new Map();
  for (let i = 0, n = body.readUInt16BE(0), at = 2; i < n; i++, at += 9) ids.set(body.readInt32BE(at), { open: body[at + 4], request: body.readInt32BE(at + 5) });
  return ids;
}

function setup(level) {
  const sent = [];
  const send = (ws, id, fn) => { const w = new Writer(); fn(w); sent.push({ id, b: w.bytes() }); };
  const weapon = Weapon({ send, save() {}, inventory: { snapshot() {}, grant: () => true } });
  const unlocks = Unlocks({ send });
  const ws = { ready: true, role: { id: 1, name: 'Thử', level } };
  return { sent, weapon, unlocks, ws, last: (id) => sent.filter((p) => p.id === id).at(-1) };
}

test('login reports every quest-gated feature open in S1190', () => {
  const env = setup(1);
  env.unlocks.login(env.ws);
  const map = readFeatures(env.last(1190).b);
  assert.deepEqual([...map.keys()].sort(), [...Unlocks.OPEN].sort());
  for (const id of [2002, 2064, 2070, 2077, 2090, 2092, 3005]) assert.equal(map.get(id)?.open, 1, 'feature ' + id);
  // Operator switches with no server system behind them stay closed (absent from the list).
  for (const id of [1, 105, 107, 2099, 2221, 3004]) assert.equal(map.has(id), false, 'feature ' + id);
});

test('levels alone grant nothing: ám khí and the first bow are quest rewards (508 / 509)', () => {
  const env = setup(80);
  env.unlocks.login(env.ws);
  env.weapon.login(env.ws);
  assert.equal(env.ws.role.weapon.hidden.id, 0, 'level 80 without quest 508: no ám khí');
  assert.equal(env.ws.role.weapon.bow.id, 0, 'level 80 without quest 509: no bow');
  assert.equal(env.last(781).b[0], 0, 'S781 have = 0: the tab shows the client\'s own anqiTip');
  assert.equal(env.weapon.questDone(env.ws, 508), true);
  assert.equal(env.last(781).b[0], 1, 'S781 have = 1 opens the Binh khí tab');
  assert.equal(env.weapon.questDone(env.ws, 509), true);
  assert.equal(env.last(785).b.readInt32BE(0), 1, 'S785 bow id > 0 opens the Cung tab');
});

test('an owned weapon is never reset by the quest reward', () => {
  const env = setup(80);
  env.weapon.grant(env.ws.role, 'hidden', 9);
  env.weapon.grant(env.ws.role, 'bow', 5);
  assert.equal(env.weapon.questDone(env.ws, 508), false);
  assert.equal(env.weapon.questDone(env.ws, 509), false);
  assert.equal(env.ws.role.weapon.hidden.id, 9);
  assert.equal(env.ws.role.weapon.bow.id, 5);
});

// The original strings the removed patches used to replace; the mirror still carries their call sites.
const ORIGINAL_SITES = [
  ['v/7c1bebf98598/src/chunk-X7RXBXQZ.js', "'anqiTip':d(0x424)"],
  ['v/7c1bebf98598/src/chunk-X7RXBXQZ.js', "'bowTip':d(0x3b8)"],
  ['v/7c1bebf98598/src/chunk-X7RXBXQZ.js', "'viewNone':d(0x490)"],
  ['v/7c1bebf98598/src/chunk-3LTENEVM.js', ',e=c(0x1f4),'],
  ['v/7c1bebf98598/src/main.js', "'text':()=>b(0x2c83)"],
];
// The same sites in the readable client (client-readable/, served by default): the original texts.
const READABLE_SITES = [
  ['v/7c1bebf98598/src/chunk-X7RXBXQZ.js', 'anqiTip: "Hoàn thành nhiệm vụ phụ tuyến cấp 14 có thể nhận được Ám khí"'],
  ['v/7c1bebf98598/src/chunk-X7RXBXQZ.js', 'bowTip: "Hoàn thành nhiệm vụ phụ tuyến cấp 60 có thể nhận được Cung tên"'],
  ['v/7c1bebf98598/src/chunk-X7RXBXQZ.js', 'viewNone: "Đối phương chưa hoàn thành nhiệm vụ phụ tuyến cấp 14, không thể xem"'],
  ['v/7c1bebf98598/src/chunk-3LTENEVM.js', 'e = "Hoàn thành nhiệm vụ phụ tuyến cấp 65 có thể tu luyện cấp kế tiếp"'],
  ['v/7c1bebf98598/src/main.js', '"Đan điền: mở sau nhiệm vụ của Trưởng Lão ở Tương Dương;\\nnâng cấp tầng để tăng thuộc tính."'],
];
const readable = (file) => fsSync.readFileSync(path.join(__dirname, '../../client-readable', file), 'utf8');

test('the quest-gate sites are served as mirrored; only the full kungfu names are patched', () => {
  assert.deepEqual(PATCHES.map(p => p.id), ['kf-tab-dugu', 'kf-tab-gl18', 'gl18-title', 'power-gl18', 'power-dugu', 'selfplay-row-revive', 'selfplay-side-row', 'selfplay-side-kinds', 'selfplay-side-case', 'selfplay-side-pick', 'selfplay-side-done', 'selfplay-side-keep', 'selfplay-reach-step', 'selfplay-catch-step', 'selfplay-catch-act', 'trochien-train-fallback', 'trochien-quality-sell-labels', 'trochien-quality-report-labels', 'trochien-train-giveup', 'mount-savvy-unlearned-row', 'mount-savvy-unlearned-fill', 'kf-tab-wrap']);
  const patcher = createPatcher({ enabled: true, warn: (m) => assert.fail('no warning expected: ' + m) });
  // The quest-gate call sites survive the patching untouched.
  for (const [file, site] of READABLE_SITES) assert.equal(count(patcher.apply(file, readable(file), 'readable').text, site), 1, site);
  for (const [file, site] of ORIGINAL_SITES) assert.equal(count(patcher.apply(file, mirror(file), 'original').text, site), 1, site);
  // Every kungfu-name patch matches exactly once in the form it targets, and the full names are served.
  for (const file of patcher.files) {
    const css = file.endsWith('.css'), text = css ? mirror(file) : readable(file);
    const out = patcher.apply(file, text, css ? undefined : 'readable');
    assert.equal(out.applied.length, PATCHES.filter(p => p.file === file).length, file);
    assert.doesNotMatch(out.text, /GL 18 Chưởng|Độc Cô 9 Kiếm/, file);
  }
  assert.match(patcher.apply('v/7c1bebf98598/src/main.js', readable('v/7c1bebf98598/src/main.js'), 'readable').text, /label: "Giáng Long Thập Bát Chưởng"/);
  for (const [file, site] of ORIGINAL_SITES) {
    const text = mirror(file);
    assert.equal(count(text, site), 1, site);
    assert.deepEqual(patcher.apply(file, text, 'original'), { text, applied: [], etag: null }, file);
  }
  for (const [file, site] of READABLE_SITES) {
    const text = readable(file);
    assert.equal(count(text, site), 1, site);
    if (!patcher.files.includes(file)) assert.deepEqual(patcher.apply(file, text, 'readable'), { text, applied: [], etag: null }, file);
  }
});

test('a patch can target one form of a file (readable or obfuscated)', () => {
  const patches = [
    { id: 'r', file: 'a.js', find: '"x"', replace: '"y"', variant: 'readable' },
    { id: 'o', file: 'a.js', find: 'c(0x1)', replace: '"y"', variant: 'original' },
  ];
  const patcher = createPatcher({ enabled: true, patches, warn: () => assert.fail('no warning expected') });
  assert.deepEqual(patcher.apply('a.js', 'f("x")', 'readable').applied, ['r']);
  assert.deepEqual(patcher.apply('a.js', 'f(c(0x1))', 'original').applied, ['o']);
  assert.throws(() => createPatcher({ patches: [{ id: 'v', file: 'a.js', find: 'a', replace: 'b', variant: 'other' }] }), /unknown variant/);
});

test('a patch that stops matching falls back to the unpatched file with one warning', () => {
  const warnings = [];
  const patches = [
    { id: 'ok', file: 'a.js', find: 'alpha', replace: 'ALPHA' },
    { id: 'gone', file: 'a.js', find: 'missing', replace: 'X' },
    { id: 'twice', file: 'b.js', find: 'x', replace: 'y' },
  ];
  const patcher = createPatcher({ enabled: true, patches, warn: (m) => warnings.push(m) });
  const a = patcher.apply('a.js', 'alpha beta');
  assert.deepEqual(a, { text: 'alpha beta', applied: [], etag: null }, 'all-or-nothing per file');
  patcher.apply('a.js', 'alpha beta');
  assert.equal(warnings.length, 1, 'warned once per file content');
  assert.match(warnings[0], /a\.js: gone \(khớp 0 lần/);
  assert.equal(patcher.apply('b.js', 'x x').text, 'x x');
  assert.match(warnings[1], /twice \(khớp 2 lần/);
  assert.equal(patcher.apply('c.js', 'alpha').text, 'alpha', 'files without patches pass through');
  // A literal `$&` in a replacement must not be expanded.
  const dollar = createPatcher({ enabled: true, patches: [{ id: 'd', file: 'd.js', find: 'q', replace: '$&$1' }] });
  assert.equal(dollar.apply('d.js', 'aqb').text, 'a$&$1b');
});

test('CLIENT_PATCHES=0 disables the layer', () => {
  const env = process.env.CLIENT_PATCHES;
  process.env.CLIENT_PATCHES = '0';
  try {
    const patcher = createPatcher();
    assert.equal(patcher.enabled, false);
    const file = ORIGINAL_SITES[0][0], text = mirror(file);
    assert.deepEqual(patcher.apply(file, text), { text, applied: [], etag: null });
  } finally {
    if (env === undefined) delete process.env.CLIENT_PATCHES; else process.env.CLIENT_PATCHES = env;
  }
});

// --- black box: a real server on 41711 (patched) and 41712 (CLIENT_PATCHES=0) --------------------
function frame(id, body) { const b = Buffer.alloc(6 + body.length); b.writeUInt16BE(b.length); b.writeInt32BE(id, 2); body.copy(b, 6); return b; }
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn) { for (let i = 0; i < 300; i++) { const v = fn(); if (v) return v; await delay(10); } throw Error('timed out'); }

test('a real server reports the features at login and serves the client with only the kungfu-name patches', { timeout: 60000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mct-unlocks-'));
  const kids = [], sockets = [];
  const serve = async (port, extra) => {
    const child = spawn(process.execPath, ['server/index.cjs'], {
      cwd: path.join(__dirname, '../..'),
      env: { ...process.env, OPEN_LOGIN: '1', OFFLINE: '1', MYSQL_URL: '', REDIS_URL: '', PORT: String(port), STATE_FILE: path.join(dir, port + '.json'), SAVE_INTERVAL_MS: '60000', CLIENT_PATCHES: '', ...extra },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    kids.push(child);
    await once(child.stdout, 'data');
  };
  try {
    await serve(41711, {});
    await serve(41712, { CLIENT_PATCHES: '0' });
    // Login: S1190 lists the opened features; a level-1 character does not own an ám khí yet.
    const api = async (route, body) => (await fetch(`http://127.0.0.1:41711/api/${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    const { token } = await api('login', { account: 'mo-khoa' });
    const { role } = await api('role/create', { token, name: 'MoKhoa', party: 1, head: 10 });
    const ws = new WebSocket('ws://127.0.0.1:41711/ws'); sockets.push(ws);
    await once(ws, 'open');
    const messages = []; ws.on('message', (b) => messages.push(b));
    const hello = Buffer.alloc(8 + Buffer.byteLength(token)); hello.writeUInt16BE(3); hello.writeUInt16BE(Buffer.byteLength(token), 2); hello.write(token, 4); hello.writeInt32BE(role.id, 4 + Buffer.byteLength(token));
    ws.send(frame(1, hello));
    await until(() => messages.some((b) => b.readInt32BE(2) === 102));
    const ready = Buffer.alloc(4); ready.writeInt32BE(role.scene || 20001); ws.send(frame(2, ready));
    const features = await until(() => messages.find((b) => b.readInt32BE(2) === 1190));
    const map = readFeatures(features.subarray(6));
    for (const id of Unlocks.OPEN) assert.equal(map.get(id)?.open, 1, 'feature ' + id);
    const s781 = await until(() => messages.find((b) => b.readInt32BE(2) === 781));
    assert.equal(s781[6], 0, 'a new character owns no ám khí until quest 508');

    // The files the old patches touched are now served exactly as with the layer off, and still carry
    // the original call sites (anqiTip, bowTip, viewNone, the Đan điền tip and guide step).
    const get = (port, file, headers) => fetch(`http://127.0.0.1:${port}/cdn/${file}`, { headers });
    // Both serve the readable client (the default), whose ETag covers the served bytes.
    for (const file of new Set(READABLE_SITES.map(([f]) => f))) {
      const onRes = await get(41711, file), offRes = await get(41712, file);
      const on = await onRes.text(), off = await offRes.text();
      // main.js carries the kungfu-name patches (client-patches.cjs); the others are served as generated.
      if (PATCHES.some(p => p.file === file)) assert.notEqual(on, off, file + ' is patched');
      else assert.equal(on, off, file + ' is not patched');
      assert.equal(off, readable(file), file + ' is served as generated with the layer off');
      for (const [f, site] of READABLE_SITES) if (f === file) assert.equal(count(on, site), 1, site);
      assert.match(onRes.headers.get('etag'), /^"vlcm-r-[0-9a-f]{20}"$/);
      if (on === off) assert.equal(onRes.headers.get('etag'), offRes.headers.get('etag'), 'same bytes, same ETag');
      else assert.notEqual(onRes.headers.get('etag'), offRes.headers.get('etag'), 'other bytes, other ETag');
    }
    // An unpatched file is identical on both servers.
    const other = 'v/7c1bebf98598/src/chunk-BL6TMPPL.js';
    assert.equal(await (await get(41711, other)).text(), await (await get(41712, other)).text());
  } finally {
    for (const s of sockets) s.terminate();
    for (const c of kids) if (c.exitCode === null) { const e = once(c, 'exit'); c.kill(); await e; }
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('the mount savvy panel fills the "Kỹ năng chưa lãnh ngộ" row with the skills still learnable', () => {
  const { createPatcher } = require('../src/client-patches.cjs'), fs = require('fs'), path = require('path');
  const file = 'v/7c1bebf98598/src/main.js', text = fs.readFileSync(path.join(__dirname, '../../client-readable', file), 'utf8');
  const out = createPatcher({ warn: () => {} }).apply(file, text).text;
  assert.ok(out.includes('(al4.unlearned = afN(agG("div", "zq-skills"), 10, 192))'), 'the row container is created');
  assert.ok(out.includes(JSON.stringify(require('../src/gameplay/mounts.cjs').learnable) + '.filter((ala) => !al2.skills.includes(ala))'), 'filled from the learnable list');
});

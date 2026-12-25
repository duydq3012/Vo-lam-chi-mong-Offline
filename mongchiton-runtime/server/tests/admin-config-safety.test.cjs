// Admin-edited settings must never reach a module in a form it cannot use: the validator checks
// types and wire limits, a save that breaks a module's rebuild is rolled back, a bad override on disk
// cannot stop the boot, and a large Vietnamese body survives being split across TCP chunks.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const settings = require('../src/config/store.cjs');
const { validate } = require('../src/config/validate.cjs');
const items = new Map(require('../src/gameplay/inventory.cjs').itemDefinitions.map(d => [d.id, d]));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vlcm-config-safety-'));
settings.init(dir);
test.after(() => {
  for (const { name } of settings.registry.list) if (settings.overridden(name)) settings.reset(name);
  fs.rmSync(dir, { recursive: true, force: true });
});
const check = (name, value) => validate(name, value, settings.defaults(name), { items });
const newAdmin = () => require('../src/admin/http.cjs')({ local: true, roles: () => [], scenes: new Map(), save() {}, flush() {}, log() {} });
function post(admin, route, chunks) {
  const req = { method: 'POST', headers: { host: 'localhost:3100', 'x-vlcm-admin': '1' }, async *[Symbol.asyncIterator]() { yield* chunks; } };
  const out = { status: 0, body: '' };
  const res = { writeHead(s) { out.status = s; }, end(b) { out.body = String(b ?? ''); } };
  return admin.handle(req, res, `/admin-api/${route}`, '127.0.0.1').then(() => out);
}

test('a drop band or pool without its lists is refused', () => {
  const d = settings.defaults('drop-tables');
  d.bands.push({ name: 'Moi', minLevel: 1, maxLevel: 5, pools: [] });
  assert.ok(check('drop-tables', d).errors.some(e => e.includes(`bands[${d.bands.length - 1}].cfgIds`)));
  const p = settings.defaults('drop-tables');
  p.bands[0].pools = [{ name: 'x' }];
  assert.ok(check('drop-tables', p).errors.some(e => e.includes('bands[0].pools[0].items')));
});

test('a module that cannot rebuild from a saved value keeps the previous value and nothing is written', () => {
  const drops = require('../src/gameplay/drops.cjs');
  const d = drops({ send() {}, world: {}, save() {}, notice() {}, random: () => 0 });
  const before = JSON.stringify(settings.get('drop-tables'));
  const bad = settings.defaults('drop-tables');
  bad.bands.push({ name: 'Moi', minLevel: 1, maxLevel: 5, pools: [] }); // bypasses validate on purpose
  const errors = console.error; console.error = () => {};
  try { assert.throws(() => settings.set('drop-tables', bad, 'test'), /đã giữ bản cũ/); } finally { console.error = errors; }
  assert.equal(JSON.stringify(settings.get('drop-tables')), before, 'live value restored');
  assert.equal(settings.overridden('drop-tables'), false, 'no override file');
  assert.deepEqual(settings.history('drop-tables'), [], 'no history copy');
  // The drop index was rebuilt from the restored value: a band monster still rolls.
  const band = settings.get('drop-tables').bands.find(b => b.pools.length && b.cfgIds.length);
  assert.doesNotThrow(() => d.roll({ cfgId: band.cfgIds[0], level: band.minLevel }, null));
});

test('an override on disk that no longer fits the default is skipped at boot', () => {
  const bad = settings.defaults('drop-tables');
  delete bad.bands[0].cfgIds;
  fs.writeFileSync(path.join(dir, 'drop-tables.json'), JSON.stringify(bad));
  const old = settings.defaults('drop-rules');
  delete old.excludeCfgIds;
  fs.writeFileSync(path.join(dir, 'drop-rules.json'), JSON.stringify(old));
  const errors = console.error; console.error = () => {};
  try { assert.deepEqual(settings.init(dir), []); } finally { console.error = errors; }
  assert.ok(Array.isArray(settings.get('drop-tables').bands[0].cfgIds));
  assert.ok(Array.isArray(settings.get('drop-rules').excludeCfgIds));
  fs.rmSync(path.join(dir, 'drop-tables.json')); fs.rmSync(path.join(dir, 'drop-rules.json'));
});

test('counts take the form their module reads, within the wire limit', () => {
  const drops = require('../src/gameplay/drops.cjs');
  const r = settings.defaults('drop-rules');
  r.pools[0].items[0].count = 3;
  const { errors, value } = check('drop-rules', r);
  assert.deepEqual(errors, []);
  assert.deepEqual(value.pools[0].items[0].count, [3, 3], 'a plain number becomes [n, n]');
  settings.set('drop-rules', value, 'test');
  const d = drops({ send() {}, world: {}, save() {}, notice() {}, random: () => 0 });
  assert.doesNotThrow(() => d.roll({ cfgId: 999999, level: 20 }, null));
  settings.reset('drop-rules', 'test');
  r.pools[0].items[0].count = [1, 40000];
  assert.ok(check('drop-rules', r).errors.some(e => e.includes('pools[0].items[0].count')));
  const w = settings.defaults('welfare');
  w.sign.daily[0].count = [1, 3];
  assert.ok(check('welfare', w).errors.some(e => e.includes('sign.daily[0].count')));
  const s = settings.defaults('squirrel'), box = Object.keys(s.boxes)[0];
  s.boxes[box][0].count = 50000;
  assert.ok(check('squirrel', s).errors.some(e => e.includes(`boxes.${box}[0].count`)));
  const g = settings.defaults('giftcodes');
  g.codes.NEWCODE = { copper: 0, items: [{ id: 900001, count: [1, 2] }] };
  assert.ok(check('giftcodes', g).errors.some(e => e.includes('codes.NEWCODE.items[0].count')));
});

test('a nested value must keep the type of its default', () => {
  const r = settings.defaults('drop-rules');
  r.pickRange = null; r.maxPerScene = 'x'; r.normal.money.base = null;
  const re = check('drop-rules', r).errors;
  for (const k of ['pickRange', 'maxPerScene', 'normal.money.base']) assert.ok(re.some(e => e.startsWith(`${k}:`)), k);
  const w = settings.defaults('welfare');
  w.box.everyMinutes = null; w.sign.tiers[0].day = null; w.online.tiers = 'oops';
  const we = check('welfare', w).errors;
  for (const k of ['box.everyMinutes', 'sign.tiers[0].day', 'online.tiers']) assert.ok(we.some(e => e.startsWith(`${k}:`)), k);
  const m = settings.defaults('mount-rules');
  m.maxGrade = null; m.actionDelayMs = '500';
  const me = check('mount-rules', m).errors;
  for (const k of ['maxGrade', 'actionDelayMs']) assert.ok(me.some(e => e.startsWith(`${k}:`)), k);
  const nested = settings.defaults('drop-rules');
  delete nested.normal.money;
  assert.ok(check('drop-rules', nested).errors.some(e => e.startsWith('normal.money:')), 'a nested key cannot be dropped');
  const g = settings.defaults('giftcodes');
  g.codes.KHAC = { copper: 1 };
  delete g.codes[Object.keys(g.codes)[0]];
  assert.deepEqual(check('giftcodes', g).errors, [], 'giftcodes may be added and removed');
});

test('giftcode money fits the i32 packet and the expiry must be YYYY-MM-DD', () => {
  const g = settings.defaults('giftcodes');
  g.codes = { BIG: { copper: 3000000000, gold: 3000000000 } };
  const ge = check('giftcodes', g).errors;
  assert.ok(ge.some(e => e.includes('BIG".copper')) && ge.some(e => e.includes('BIG".gold')));
  for (const expires of ['2020/01/01', '31 Dec 2026', '2026-12-31T10:00', '2026-02-31']) {
    g.codes = { DATE: { copper: 1, expires } };
    assert.ok(check('giftcodes', g).errors.some(e => e.includes('expires')), expires);
  }
  g.codes = { DATE: { copper: 1, expires: '2026-12-31' } };
  assert.deepEqual(check('giftcodes', g).errors, []);
});

test('a config body split inside a Vietnamese character is decoded intact', async () => {
  const value = settings.defaults('drop-rules');
  value.source = 'Rơi đồ: luật chung. ' + 'Tục Mệnh Đơn '.repeat(500);
  const bytes = Buffer.from(JSON.stringify({ value }));
  const at = bytes.indexOf(Buffer.from('ơ')) + 1; // inside the two-byte sequence
  const out = await post(newAdmin(), 'config/drop-rules', [bytes.subarray(0, at), bytes.subarray(at)]);
  assert.equal(out.status, 200, out.body);
  assert.equal(settings.get('drop-rules').source, value.source);
  settings.reset('drop-rules');
});

test('a save that a module cannot apply answers with an error, not success', async () => {
  const off = settings.onChange('pk-rules', () => { throw new Error('hỏng'); });
  const errors = console.error; console.error = () => {};
  let out;
  try { out = await post(newAdmin(), 'config/pk-rules', [Buffer.from(JSON.stringify({ value: settings.defaults('pk-rules') }))]); }
  finally { console.error = errors; off(); }
  assert.equal(out.status, 400);
  assert.match(JSON.parse(out.body).error, /đã giữ bản cũ/);
  assert.equal(settings.overridden('pk-rules'), false);
});

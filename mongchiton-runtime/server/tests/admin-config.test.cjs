// Admin-editable server settings: overrides outside git, applied in place, validated, with history.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const settings = require('../src/config/store.cjs');
const { validate } = require('../src/config/validate.cjs');
const items = new Map(require('../src/gameplay/inventory.cjs').itemDefinitions.map(d => [d.id, d]));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vlcm-config-'));
settings.init(dir);
test.after(() => {
  // Leave the shared require() objects at their defaults for any test file that runs later.
  for (const { name } of settings.registry.list) if (settings.overridden(name)) settings.reset(name);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('every editable default passes its own validation', () => {
  for (const { name } of settings.registry.list) {
    const d = settings.defaults(name);
    assert.deepEqual(validate(name, d, d, { items }).errors, [], name);
  }
});

test('bad values are refused with Vietnamese reasons and nothing is written', () => {
  const d = settings.defaults('drop-rules'), bad = structuredClone(d);
  bad.pools[0].chance = 2; bad.pools[0].items[0].id = 123456789; bad.pools[0].items[1].count = [3, 1];
  delete bad.normal;
  const { errors } = validate('drop-rules', bad, d, { items });
  assert.ok(errors.some(e => e.includes('pools[0].chance')));
  assert.ok(errors.some(e => e.includes('123456789')));
  assert.ok(errors.some(e => e.includes('pools[0].items[1].count')));
  assert.ok(errors.some(e => e.includes('Thiếu mục "normal"')));
  const sq = settings.defaults('squirrel'); const few = structuredClone(sq);
  few.boxes[3100] = few.boxes[3100].slice(0, 5);
  assert.ok(validate('squirrel', few, sq, { items }).errors.some(e => e.includes('16 giải')));
  const gc = settings.defaults('giftcodes'); const dup = structuredClone(gc);
  dup.codes = { ABC1: { copper: 1 }, abc1: { copper: 2 }, X: { expires: 'mai' } };
  const ge = validate('giftcodes', dup, gc, { items }).errors;
  assert.ok(ge.some(e => e.includes('bị trùng')) && ge.some(e => e.includes('3–32')));
});

test('a saved drop rate applies to the running drops module at once, and reset restores it', () => {
  const drops = require('../src/gameplay/drops.cjs');
  const queue = () => 0.5; // every roll is 0.5: default chances (≤ 0.2) never hit, chance 1 always does
  const d = drops({ send() {}, world: {}, save() {}, notice() {}, random: queue });
  const kill = () => d.roll({ cfgId: 999999, level: 30 }, null).filter(x => x.itemId !== -1).length;
  assert.equal(kill(), 0, 'default chances are below 0.5');
  const v = settings.defaults('drop-rules');
  for (const p of v.pools) p.chance = 1;
  v.normal.money.chance = 0;
  settings.set('drop-rules', v, 'test');
  assert.ok(settings.overridden('drop-rules'));
  assert.ok(kill() > 0, 'chance 1 drops at once, no restart');
  assert.equal(settings.history('drop-rules').length, 1, 'the replaced version is kept');
  settings.reset('drop-rules', 'test');
  assert.equal(settings.overridden('drop-rules'), false);
  assert.equal(kill(), 0);
  const old = settings.version('drop-rules', settings.history('drop-rules')[0]);
  assert.equal(old.pools[0].chance, 1, 'reset keeps the override in history for a rollback');
  assert.ok(fs.readFileSync(path.join(dir, 'audit.log'), 'utf8').includes('"action":"reset"'));
});

test('an override on disk is applied by init() before modules read it', () => {
  const v = settings.defaults('squirrel');
  v.boxes[3100] = v.boxes[3100].map(e => ({ ...e, weight: 7 }));
  fs.writeFileSync(path.join(dir, 'squirrel.json'), JSON.stringify(v));
  assert.deepEqual(settings.init(dir), ['squirrel']);
  assert.ok(require('../data/squirrel.json').boxes[3100].every(e => e.weight === 7));
  settings.reset('squirrel');
});

test('giftcodes follow admin edits live, with an expiry date and a server-wide use limit', () => {
  const welfare = require('../src/gameplay/welfare.cjs');
  const notes = [], roles = [];
  const role = (id, account) => ({ id, account, level: 10, copper: 0, inventory: { pages: 10, slots: [] } });
  const w = welfare({ send: (ws, id, fn) => { if (id === 112) { const out = []; fn({ u8() { return this; }, str(s) { out.push(s); return this; } }); notes.push(out[0]); } },
    save() {}, grant: () => true, roles: () => roles, now: () => new Date('2026-12-25T12:00:00').getTime() });
  const redeem = (r, code) => {
    const s = Buffer.from(code), b = Buffer.alloc(2 + s.length + 4); b.writeUInt16BE(s.length, 0); s.copy(b, 2);
    w.handle({ role: r, ready: true }, w.C.CodeRedeem, b); return notes.at(-1);
  };
  const v = settings.defaults('giftcodes');
  v.codes = { MOI2026: { copper: 100, maxUses: 1 }, CU2025: { copper: 100, expires: '2025-12-31' } };
  settings.set('giftcodes', v, 'test');
  const a = role(1, 'a'), b = role(2, 'b'); roles.push(a, b);
  assert.match(redeem(a, 'moi2026'), /thành công/);
  assert.match(redeem(b, 'MOI2026'), /hết lượt/);
  assert.match(redeem(b, 'CU2025'), /hết hạn/);
  settings.reset('giftcodes');
});

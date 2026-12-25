// LOCAL leveling pace: the curve is derived from a play-time target and every EXP source can be scaled.
const { test } = require('node:test'), assert = require('node:assert/strict');
const progression = require('../src/gameplay/progression.cjs');
const { validate } = require('../src/config/validate.cjs');
const defaults = JSON.parse(JSON.stringify(require('../data/leveling.json')));

test('the default pace reaches level 120 after 30 days of 6 hours and level 200 much later', () => {
  const at = Object.fromEntries(progression.preview().map(r => [r.level, r]));
  assert.equal(at[120].hours, 180);
  assert.equal(at[120].days, 30);
  assert.ok(at[10].hours < 1, 'the first levels come within the first hour');
  assert.ok(at[200].days > 60);
  for (let l = 1; l < 200; l++) assert.ok(progression.requiredExp(l + 1) >= progression.requiredExp(l), `curve rises at ${l}`);
});

test('a candidate pace previews without changing the live curve', () => {
  const live = progression.requiredExp(50);
  const fast = progression.preview({ ...defaults.pace, days: 15 });
  assert.equal(fast.find(r => r.level === 120).hours, 90);
  assert.equal(progression.requiredExp(50), live);
});

test('the publisher quest EXP is capped at a few minutes of grinding at the quest level', () => {
  const cap = Math.floor(progression.expPerHour(70) * defaults.questCapMinutes / 60);
  assert.equal(progression.questExp(200_000_000, 70), cap);
  assert.equal(progression.questExp(500, 70), 500, 'small rewards are kept');
  // One whole 200M quest no longer jumps a level-70 character more than one level.
  assert.ok(cap < progression.requiredExp(70));
});

test('reward applies the source multiplier and levels up along the curve', () => {
  const m = progression.config.sourceMultiplier, before = m.afk;
  try {
    m.afk = 0.5;
    const role = { level: 1, exp: 0, copper: 0 };
    progression.reward(role, 100, 0, 'afk');
    assert.equal(role.exp, 50);
    progression.reward(role, progression.requiredExp(1), 0, 'monster');
    assert.equal(role.level, 2);
    assert.equal(role.free, 5);
  } finally { m.afk = before; }
});

test('the admin config rejects a broken pace', () => {
  const check = (edit) => { const v = JSON.parse(JSON.stringify(defaults)); edit(v); return validate('leveling', v, defaults).errors; };
  assert.deepEqual(check(() => {}), []);
  assert.ok(check(v => { v.pace.days = 0; }).some(e => e.startsWith('pace.days')));
  assert.ok(check(v => { v.pace.targetLevel = 250; }).length);
  assert.ok(check(v => { v.sourceMultiplier.quest = -1; }).length);
  assert.ok(check(v => { v.maxLevel = 300; }).length);
});
test('an EXP pill pays at most pillCapMinutes of grinding at the user level', () => {
  const capAt = l => Math.floor(progression.expPerHour(l) * defaults.pillCapMinutes / 60);
  assert.equal(progression.pillExp(10000, 50), 10000, 'a small pill keeps its value');
  assert.equal(progression.pillExp(1e9, 50), capAt(50), 'Hộp Kinh Nghiệm Cao no longer jumps levels');
  assert.ok(progression.pillExp(5e6, 120) < progression.requiredExp(120), 'Võ Tu Đơn is worth less than one level at 120');
  const bad = JSON.parse(JSON.stringify(defaults)); bad.pillCapMinutes = -1;
  assert.ok(validate('leveling', bad, defaults).errors.some(e => e.startsWith('pillCapMinutes')));
});

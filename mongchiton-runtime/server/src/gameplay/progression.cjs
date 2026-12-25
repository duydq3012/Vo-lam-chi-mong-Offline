const events = require('../monitoring/event-log.cjs');
const ledger = require('../monitoring/economy.cjs');
// LOCAL leveling pace (server/data/leveling.json, admin config `leveling`). The admin store applies an
// override in place on this object, so every value is read at call time.
const cfg = require('../../data/leveling.json');
const MAX_LEVEL = cfg.maxLevel || 200;

// Monster EXP per kill at a level: the same formula monsters.cjs gives field monsters.
const monsterExp = level => 35 + 15 * Math.max(1, level);
// EXP a player earns in one hour of play at `level`, all sources together.
function expPerHour(level, p = cfg.pace) {
  return monsterExp(level) * p.killsPerHour / p.monsterShare;
}
// Cumulative play hours to reach `level`.
function hoursTo(level, p = cfg.pace) {
  return p.days * p.hoursPerDay * (Math.max(1, level) - 1) ** p.shape / (p.targetLevel - 1) ** p.shape;
}

// requiredExp(L): EXP to go from L to L+1 = one hour's EXP at L times the hours that step takes.
// The table is rebuilt when the pace changes (an admin edit).
let table = [], key = '';
function build() {
  const p = cfg.pace, k = JSON.stringify(p);
  if (k === key) return table;
  table = [0];
  for (let l = 1; l <= MAX_LEVEL; l++) table[l] = Math.max(100, Math.round(expPerHour(l, p) * (hoursTo(l + 1, p) - hoursTo(l, p))));
  key = k;
  return table;
}
const requiredExp = level => build()[Math.min(MAX_LEVEL, Math.max(1, level | 0))];

// Scales EXP by its source (sourceMultiplier); unknown sources use `other`.
function scaled(exp, source) {
  const m = cfg.sourceMultiplier || {};
  return Math.max(0, Math.floor(exp * (m[source] ?? m.other ?? 1)));
}
// A quest pays at most questCapMinutes of grinding at the quest's level.
function questExp(exp, level) {
  const cap = Math.floor(expPerHour(level || 1) * (cfg.questCapMinutes ?? 6) / 60);
  return Math.min(exp || 0, cap);
}
// An EXP pill (Tu Đơn, Hộp Kinh Nghiệm, Lệnh Ân Sư) carries a fixed catalog value sized for the
// original curve (up to 1e9); one pill pays at most pillCapMinutes of grinding at the user's level.
function pillExp(exp, level) {
  const cap = Math.floor(expPerHour(level || 1) * (cfg.pillCapMinutes ?? 30) / 60);
  return Math.min(exp || 0, cap);
}

// `source` names where the EXP and copper come from (EXP multiplier, economy ledger).
function reward(role, exp, copper, source = 'other') {
  role.exp = Math.max(0, role.exp || 0) + scaled(exp, source);
  role.copper = (role.copper || 0) + copper;
  ledger.source(role, source, copper);
  const before = role.level;
  while (role.level < MAX_LEVEL && role.exp >= requiredExp(role.level)) {
    role.exp -= requiredExp(role.level);
    role.level++;
    role.free = (role.free || 0) + 5;
  }
  if (role.level >= MAX_LEVEL) role.exp = Math.min(role.exp, requiredExp(MAX_LEVEL));
  if (role.level > before) events.emit('level_up', role, { level: role.level, from: before });
  return role.level - before;
}

// Hours to reach each milestone under the current config, for the admin page.
// `p` is a candidate pace (an unsaved admin edit) or the live one.
function preview(p = cfg.pace, levels = [10, 30, 50, 80, 100, 120, 150, MAX_LEVEL]) {
  const step = l => Math.max(100, Math.round(expPerHour(l, p) * (hoursTo(l + 1, p) - hoursTo(l, p))));
  return levels.filter(l => l <= MAX_LEVEL).map(l => ({ level: l, hours: +hoursTo(l, p).toFixed(1), days: +(hoursTo(l, p) / p.hoursPerDay).toFixed(1), requiredExp: step(l), killsForLevel: Math.ceil(step(l) * p.monsterShare / monsterExp(l)) }));
}

module.exports = { MAX_LEVEL, requiredExp, reward, scaled, questExp, pillExp, expPerHour, hoursTo, preview, config: cfg };

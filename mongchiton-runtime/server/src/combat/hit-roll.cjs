// Crit and dodge rolls for one hit. The client draws CRIT ("Bạo -N") and MISS ("Né") from the S109 flags
// byte (attack-packet.cjs FLAG); the server decides them here from the crit/dodge that stats() computes.
//
// LOCAL balance rule: the original server's formulas were never captured. A rating R against an opponent
// of level L succeeds with chance R / (R + 100 + 10 * L), capped at 50% for crit and 30% for dodge, and a
// crit deals 1.5x. A rating of 0 never rolls, so a role with no points or passives behaves as before.
// Tu Di Sơn Lực (53009) resists the attacker's crit: its tooltip gives "+2% kháng" per level, read here as
// 2% of the crit chance per level (full immunity at level 50).
const { level } = require("./skill-stats.cjs");
const CRIT_CAP = 0.5, DODGE_CAP = 0.3, CRIT_MULTIPLIER = 1.5;
function chance(rating, opponentLevel, cap) {
  rating = Math.max(0, Number(rating) || 0);
  if (!rating) return 0;
  return Math.min(cap, rating / (rating + 100 + 10 * Math.max(1, Number(opponentLevel) || 1)));
}
function critChance(crit, defenderLevel, defender) {
  return chance(crit, defenderLevel, CRIT_CAP) * Math.max(0, 1 - level(defender || {}, 53009) * 0.02);
}
function dodged({ dodge, attackerLevel, random = Math.random }) {
  const c = chance(dodge, attackerLevel, DODGE_CAP);
  return c > 0 && random() < c;
}
function critical({ crit, defenderLevel, defender, random = Math.random }) {
  const c = critChance(crit, defenderLevel, defender);
  return c > 0 && random() < c;
}
module.exports = { chance, critChance, dodged, critical, CRIT_MULTIPLIER, CRIT_CAP, DODGE_CAP };

const distance = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
// A quest spawn (quest-spawns.cjs) is shown to its owner only, so nobody else may hit it.
const mayHit = (caster, d) => !d.questOwner || d.questOwner.role === caster;
// Offensive area skills (mode 0/scope 2) are centered on the caster in this client.
function selectTargets(caster, primary, def, actors) {
  const area = def.mode === 0 && def.scope === 2 && def.maxTargets > 1;
  if (!area) return primary && primary.hp > 0 ? [primary] : [];
  const limit = Math.min(255, Math.max(1, def.maxTargets | 0));
  return [...actors]
    .filter(
      (d) =>
        d.hp > 0 &&
        !d.respawning &&
        mayHit(caster, d) &&
        d.entity?.scene === caster.scene &&
        distance(caster, d) <= def.range,
    )
    .sort((a, b) =>
      a.id === primary?.id
        ? -1
        : b.id === primary?.id
          ? 1
          : distance(caster, a) - distance(caster, b) || a.id - b.id,
    )
    .slice(0, limit);
}
module.exports = { selectTargets, mayHit };

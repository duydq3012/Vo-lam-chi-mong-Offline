// Grinding spot for the client's self-play ("tìm bãi quái hợp cấp", C1140 -> S1141): a real field
// spawn of a monster near the role's level, on a map the role can walk to through the portals.
// Monsters and tiles come from monsters.cjs (captured data); the level band below is a LOCAL rule.
const BELOW = 10, ABOVE = 2;   // LOCAL: "level-appropriate" is [level - BELOW, level + ABOVE]
const NEARBY = 10;             // tiles: the spot with the most monsters of the same kind around it wins

module.exports = function autoSpot({ collision, isBoss = () => false,
  world = require('../../../resolved-data/world.json').scenes,
  spawns = require('./monsters.cjs').spawns }) {
  const meta = new Map(world.map((s) => [s.id, s]));
  const cache = new Map();
  const distance = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  const open = (id, level) => meta.has(id) && !meta.get(id).isFuben && (meta.get(id).levelLimit || 0) <= level;
  function monsters(scene) {
    if (!cache.has(scene))
      cache.set(scene, spawns(scene, collision?.maps?.get(scene)).filter((m) => m.exp > 0 && !isBoss(m)));
    return cache.get(scene);
  }
  // Maps reachable from the role's own, nearest (fewest portals) first; every map on the way is open.
  function reachable(from, level) {
    if (!meta.has(from) || meta.get(from).isFuben) return [];
    const out = [{ id: from, hops: 0 }], seen = new Set([from]);
    for (let i = 0; i < out.length; i++)
      for (const t of meta.get(out[i].id).trans || [])
        if (!seen.has(t.target) && open(t.target, level)) {
          seen.add(t.target);
          out.push({ id: t.target, hops: out[i].hops + 1 });
        }
    return out;
  }
  function densest(list, role, scene) {
    const crowd = (m) => list.filter((o) => o.cfgId === m.cfgId && distance(m, o) <= NEARBY).length;
    const far = (m) => (scene === role.scene ? distance(role, m) : 0);
    const top = Math.max(...list.map((m) => m.level));
    return list.filter((m) => m.level === top)
      .map((m) => ({ m, n: crowd(m) }))
      .sort((a, b) => b.n - a.n || far(a.m) - far(b.m))[0].m;
  }
  const answer = (scene, m) => ({ sceneId: scene, x: m.x, y: m.y, monsterId: m.cfgId, level: m.level, name: m.name });

  // Returns null when nothing in reach is safe to fight (the client then fights where it stands).
  function find(role) {
    const level = role.level || 1, maps = reachable(role.scene, level);
    for (const { id } of maps) {
      const fit = monsters(id).filter((m) => m.level >= level - BELOW && m.level <= level + ABOVE);
      if (fit.length) return answer(id, densest(fit, role, id));
    }
    // Nothing in the band: the strongest monsters below it, the nearest map winning a tie.
    let best = null;
    for (const { id } of maps) {
      const weaker = monsters(id).filter((m) => m.level <= level + ABOVE);
      if (!weaker.length) continue;
      const m = densest(weaker, role, id);
      if (!best || m.level > best.m.level) best = { id, m };
    }
    return best ? answer(best.id, best.m) : null;
  }
  find.open = open;
  return find;
};

// Quái theo nhiệm vụ (quest spawns). When a player holds a kill (kind 1) or collect (kind 3, with a
// `drop.monsters` source) objective whose target monster is NOT already live on the current scene,
// spawn that monster at the objective's point (next to the player when it has none) on a walkable
// tile, visible to that player only, and clean it
// up when the quest ends, is handed in, the player leaves the scene, or logs out.
//
// This is NOT a wire feature — the client has no quest-spawn packet. It reuses the ordinary monster
// actor (the same S103 row and combat path gameplay.dummy uses), so killing a quest spawn progresses
// the quest and rolls its drop through the EXISTING pipeline (gameplay.killed → tasks.event → drops):
// nothing new is added to the kill path.
//
// Data fidelity: only monsters with captured data (name/model/maxHp from resolved-data/
// original-monsters.json) are ever spawned. A target with no verified data is skipped (reported).
// Per-player visibility uses the entity.private field added to world.cjs (an entity with
// `private` set to a player entity is shown to that observer alone), so normal spawning, AOI and the
// entity.place dungeon model are untouched. See docs/PROTOCOL-QUEST-SPAWNS.md.
const DEFAULT_VERIFY = (() => {
  const orig = require('../../../resolved-data/original-monsters.json');
  const byCfg = new Map();
  for (const row of Object.values(orig.scenes).flat())
    if (row.cfgId && row.model > 0 && row.maxHp > 0 && !byCfg.has(row.cfgId))
      byCfg.set(row.cfgId, { cfgId: row.cfgId, name: row.name, level: row.level || 1, model: row.model, maxHp: row.maxHp, direction: row.direction || 0 });
  // Fallback for quest-target monsters with no captured open-world data — the elite/instance variants
  // that neither the training catalog nor volamcm place in the field, so they never spawn naturally and
  // their quests could be accepted but never finished. Take name/model/HP from the operator-supplied
  // play.volamcm.com reference models (resolved-data/volamcm/monster-models.json; provenance kept in
  // its source.json), and the level from the quest that targets the monster (tasks.json kind-1
  // objectives). Only the spawn position is local. Absent on a bare checkout → original coverage only.
  try {
    const models = require('../../../resolved-data/volamcm/monster-models.json');
    const questLevel = new Map();
    for (const d of require('../../data/tasks.json'))
      for (const o of d.objectives || [])
        if (o.kind === 1 && o.id && !questLevel.has(o.id)) questLevel.set(o.id, d.level || d.endLevel || 1);
    for (const [key, c] of Object.entries(models)) {
      const cfgId = Number(key);
      if (byCfg.has(cfgId) || !c || !(c.avatarId > 0) || !(c.hp > 0)) continue;
      byCfg.set(cfgId, { cfgId, name: c.name || ('Quái ' + cfgId), level: questLevel.get(cfgId) || 1,
        model: c.avatarId, maxHp: c.hp, direction: 0, modelSource: 'play.volamcm.com' });
    }
  } catch { /* volamcm reference models absent: original-monsters coverage still applies */ }
  return cfgId => byCfg.get(cfgId) || null;
})();
const FIRST_ID = 1_800_000_000, LAST_ID = 1_899_999_999;
// LOCAL (user decision): a quest spawn is fought alone by the player who holds the quest, but many of
// its source HP values are dungeon or group bosses (Quách Phù 1,476,001 at a level-60 quest, against
// about 8,000 for field monsters of that level), so self-play gave up on them. Its HP is capped at
// HP_CAP_FACTOR times the median HP of the field monsters within LEVEL_WINDOW levels (the window keeps a
// lone field boss from setting the median). Field monsters and world bosses keep their observed HP.
const HP_CAP_FACTOR = 10, LEVEL_WINDOW = 5;
const fieldCache = new WeakMap();     // collision maps -> distinct field monsters [{ level, maxHp }]
function fieldHp(level, collision) {
  let fieldRows = collision && fieldCache.get(collision);
  if (!fieldRows) {
    const seen = new Map(), { spawns } = require('./monsters.cjs');
    for (const [sceneId, grid] of collision?.maps || []) {
      let list = [];
      try { list = spawns(sceneId, grid); } catch { /* a partial test grid: no field data from it */ }
      for (const m of list) if (m.exp > 0 && m.maxHp > 0 && !seen.has(m.cfgId)) seen.set(m.cfgId, m);
    }
    fieldRows = [...seen.values()].map(m => ({ level: m.level, maxHp: m.maxHp }));
    if (collision) fieldCache.set(collision, fieldRows);
  }
  if (!fieldRows.length) return Infinity;
  let span = LEVEL_WINDOW, near = [];
  while (!near.length && span < 200) { near = fieldRows.filter(r => Math.abs(r.level - level) <= span); span *= 2; }
  const hps = near.map(r => r.maxHp).sort((a, b) => a - b);
  return hps[hps.length >> 1];
}
const questHp = (maxHp, level, collision) => Math.max(1, Math.min(maxHp, HP_CAP_FACTOR * fieldHp(level || 1, collision)));

module.exports = Object.assign(function questSpawns({ send, world, collision, save = () => {}, actors, placeKey,
  definitions = [], verify = DEFAULT_VERIFY, rewards = require('./monsters.cjs').rewards, effects = null,
  now = Date.now }) {
  const byId = new Map(definitions.map(d => [d.id, d]));
  const removed = [];                 // despawned entities to re-sweep if a respawn timer re-adds them
  const NONE = Object.freeze({});     // a private marker no observer can ever equal
  let nextId = FIRST_ID;
  const held = (r, id) => (r.inventory?.slots || []).filter(it => it.id === id && it.slot >= 100).reduce((n, it) => n + it.count, 0);

  // The cfgIds this player still needs a monster for, gated to the current scene like the objective is.
  function wanted(ws) {
    const r = ws.role, active = r.tasks?.active || {}, out = new Map();
    for (const [tid, t] of Object.entries(active)) {
      const d = byId.get(Number(tid)); if (!d) continue;
      d.objectives.forEach((o, i) => {
        if (o.sceneId && o.sceneId !== r.scene) return;
        // Two quests may want one monster; the objective that names a point decides where it stands.
        const want = c => { if (!point(out.get(c), r.scene)) out.set(c, o); };
        if (o.kind === 1) { if ((t.counts?.[i] || 0) < o.need) want(o.id); }
        else if (o.kind === 3 && o.drop?.monsters?.length) { if (held(r, o.id) < o.need) o.drop.monsters.forEach(want); }
      });
    }
    return out;
  }
  // A quest spawn is only needed when the target is not already a normal (non-quest) live monster here.
  // A field elite above the quest HP cap (Hào Khách Tinh Anh: 5,000,000 HP against ~19,000 for the
  // field monsters of its level, and a quest wants 30 of them) does not count: the quest holder gets a
  // private capped copy instead, while the field elite keeps its observed HP and boss loot (LOCAL, user
  // decision, the same cap as any other quest spawn).
  const capped = new Map();           // "level:maxHp" -> whether that field monster is within the cap
  function withinCap(a) {
    if (!(a.maxHp > 0)) return true;
    const k = a.level + ':' + a.maxHp;
    if (!capped.has(k)) capped.set(k, questHp(a.maxHp, a.level, collision) >= a.maxHp);
    return capped.get(k);
  }
  function normallyPresent(key, cfgId) {
    for (const a of actors(key)?.values() || []) if (a.cfgId === cfgId && !a.questOwner && withinCap(a)) return true;
    return false;
  }
  // The objective's own point on this scene, where the client's self-play walks to and fights.
  const point = (o, scene) => o && o.sceneId === scene && (o.x > 0 || o.y > 0) ? { x: o.x, y: o.y } : null;
  // Nearest walkable, unoccupied tile from `first` to `last` tiles away from (x, y).
  function freeTile(key, scene, x, y, first, last) {
    const grid = collision?.maps?.get(scene); if (!grid) return null;
    const taken = new Set([...(actors(key)?.values() || [])].map(a => a.x + ':' + a.y));
    for (let radius = first; radius <= last; radius++)
      for (let dy = -radius; dy <= radius; dy++)
        for (let dx = -radius; dx <= radius; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
          const px = x + dx, py = y + dy;
          if (px < 1 || py < 1 || px >= grid.w - 1 || py >= grid.h - 1) continue;
          if (grid.solid(px, py) || taken.has(px + ':' + py)) continue;
          return { x: px, y: py };
        }
    return null;
  }
  function allocId(key) {
    for (let i = 0; i < LAST_ID - FIRST_ID; i++) {
      const id = nextId; nextId = nextId >= LAST_ID ? FIRST_ID : nextId + 1;
      if (!actors(key)?.has(id) && !world.instances?.get(key)?.entities.has(id)) return id;
    }
    return nextId++;
  }
  function spawnOne(ws, cfgId, objective) {
    const key = placeKey(ws), r = ws.role, template = verify(cfgId);
    if (!template) return null;                                   // no verified data → skip (reported)
    const map = actors(key); if (!map) return null;
    // At the objective point when there is one; beside the player otherwise.
    const at = point(objective, r.scene);
    const spot = (at && freeTile(key, r.scene, at.x, at.y, 0, 12)) || freeTile(key, r.scene, r.x, r.y, 1, 7);
    if (!spot) return null;
    const d = rewards({ ...template, maxHp: questHp(template.maxHp, template.level, collision), x: spot.x, y: spot.y, placement: 'quest-spawn' });
    d.anchor = at ? at.x + ':' + at.y : '';
    d.id = allocId(key); d.spawnX = spot.x; d.spawnY = spot.y; d.hp = d.maxHp; d.questOwner = ws;
    d.entity = { id: d.id, actor: d, scene: r.scene, place: key, x: spot.x, y: spot.y, private: ws.entity,
      write: w => w.u32(d.id).u8(3).str(d.name).i32(d.cfgId || 0).i32(d.model || 143).u8(0).u16(d.level ?? 1)
        .i16(d.x).i16(d.y).u8(d.direction || 0).i32(d.hp).i32(d.maxHp).u8(d.hp <= 0 ? 1 : 0).u8(0).u16(0) };
    map.set(d.id, d); world.add(d.entity);
    return d;
  }
  function despawn(m) {
    const key = m.entity.place;
    actors(key)?.delete(m.id);
    effects?.clear?.(m.entity);
    m.entity.private = NONE;                    // a respawn timer re-add stays invisible to everyone
    try { world.remove(m.entity); } catch { /* already gone */ }
    removed.push({ m, until: now() + 7000 });
  }

  function reconcile(ws) {
    if (!ws.ready || !ws.role || !ws.entity) { clear(ws); return; }
    const key = placeKey(ws), mobs = (ws.questMobs ||= new Map()), need = wanted(ws);
    // Drop spawns that are no longer wanted, in a different place, or whose owner entity changed.
    for (const [cfgId, m] of [...mobs]) {
      const at = point(need.get(cfgId), ws.role.scene);
      if (!need.has(cfgId) || m.entity.place !== key || normallyPresent(key, cfgId) || m.anchor !== (at ? at.x + ':' + at.y : '')) { despawn(m); mobs.delete(cfgId); }
      else m.entity.private = ws.entity;        // keep bound to the current player entity
    }
    for (const [cfgId, objective] of need) {
      if (mobs.has(cfgId) || normallyPresent(key, cfgId)) continue;
      const m = spawnOne(ws, cfgId, objective); if (m) mobs.set(cfgId, m);
    }
  }
  function clear(ws) {
    for (const m of ws.questMobs?.values() || []) despawn(m);
    ws.questMobs?.clear();
  }
  // If a death-respawn timer in gameplay re-adds a despawned quest mob, take it back out.
  function sweep() {
    const t = now();
    for (let i = removed.length - 1; i >= 0; i--) {
      const { m, until } = removed[i];
      const inst = world.instances?.get(m.entity.place);
      if (inst?.entities.get(m.entity.id) === m.entity) { try { world.remove(m.entity); } catch { /* */ } }
      if (t >= until) removed.splice(i, 1);
    }
  }
  function tick(ws) { reconcile(ws); sweep(); }
  function logout(ws) { clear(ws); sweep(); }

  return { tick, logout, reconcile, clear, wanted, spawnOne, despawn, mobs: ws => ws.questMobs };
}, { questHp, HP_CAP_FACTOR });
// The default monster-template lookup (captured data + play.volamcm.com reference-model fallback),
// exposed so tests can assert coverage of quest-only monsters.
module.exports.DEFAULT_VERIFY = DEFAULT_VERIFY;

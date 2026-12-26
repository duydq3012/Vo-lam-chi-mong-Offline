// Monster drops as ground items.
//
// Wire format, read out of the original client (build 7c1bebf98598):
//   chunk-QG56HPWB.js, the item packet tables: S→C GroundAdd 0xfa (250), GroundRemove 0xfb (251),
//   GroundGo 0xfc (252), Treasure 0xfd (253), Gain 0xf4 (244); C→S Pickup 0x10e (270). The money
//   pseudo item id is -1 and the "rare" flag bit is 0x1.
//   main.js, class `Yg` (items.ground) and its reader `$9`:
//     S250  u16 n, then n × { u32 id, u8 fresh, i16 tx, i16 ty, i32 item, i32 count, u8 quality,
//                             i32 avatar, str label, u8 flags }
//           item -1 is money: the client swaps in its own coin-pile avatar and the "<count> đồng"
//           label. `fresh` + flags&1 shows "Phát hiện đạo cụ cao cấp [ label ]". quality picks
//           the label colour (0/1 white, 2 blue, 3 green, 4 purple). avatar is an effect id drawn
//           as "eid<avatar>"; ≤ 0 draws the label only.
//     S251  u16 n, then n × u32 id.
//     S252  u32 id: the client walks onto the item and then sends C270 (unused here, see autoPick).
//     C270  i32 id. The client only sends it while standing on the item's tile, and sends -1 when
//           Space finds nothing. The client has no owner field: protection is enforced here only.
//   chunk-LTSCT4IL.js, ItemStore: S244 Gain { i32 id, i32 count, u8 source }; source 1 animates the
//   icon from the player into the bag and prints "Nhận được N [tên]" (money prints nothing).
//   S253 Treasure has an empty body and floats "Nhận được bảo vật!".
//
// Drop tables, rates, protection and despawn timers are LOCAL rules: server/data/drop-rules.json
// holds the generic (rarity) pools; server/data/drop-tables.json holds the per-band and per-boss
// pools layered on top. Both are documented as local in their own `source` string.
const events = require('../monitoring/event-log.cjs');
const ledger = require('../monitoring/economy.cjs');
const rules = require('../../data/drop-rules.json');
const tables = require('../../data/drop-tables.json');
const equipQuality = require('./equip-quality.cjs');
const MONEY = -1, FIRST_ID = 1_900_000_000, LAST_ID = 2_100_000_000;
const RARE_COLOUR = 3;   // green and up
const bossIds = (() => {
  const ids = new Set(require('../../../resolved-data/client-data/mobs.json').types?.['2'] || []);
  for (const [id, m] of Object.entries(require('../../../resolved-data/volamcm/monster-models.json'))) if (m.type === 2) ids.add(+id);
  return ids;
})();
// A monster's cfgId (captured in resolved-data/original-monsters.json) picks its band. A cfgId that
// is in no band keeps the generic pools only; the newbie band is intentionally empty of extra pools.
const bandByCfg = new Map(), excluded = new Set();
function rebuild() {
  bandByCfg.clear(); excluded.clear();
  for (const band of tables.bands) for (const cfg of band.cfgIds) bandByCfg.set(cfg, band);
  for (const cfg of rules.excludeCfgIds) excluded.add(cfg);
}
rebuild();
// An admin edit (server/src/config/store.cjs) replaces rules/tables in place; only these indexes are derived.
require('../config/store.cjs').onChange('drop-tables', rebuild);
require('../config/store.cjs').onChange('drop-rules', rebuild);

module.exports = function drops({ send, world, save, collision, notice, changed = () => {},
  members = ws => [ws.role.id], random = Math.random, now = Date.now,
  itemDefs = require('./inventory.cjs').itemDefinitions, grant, questDrops = [], wants = () => true, picked = () => {} }) {
  const defs = new Map(itemDefs.map(d => [d.id, d]));
  // Publisher quest drops (resolved-data/publisher/quest-drops.json, wired in gameplay.cjs): a monster
  // cfgId on a scene drops a specific quest item. It reuses this pipeline — the item spawns as a normal
  // ground drop on the kill and is picked up through the same C270 path, so no parallel path is added.
  // A cfgId with no spawn simply never fires. Items absent from the catalog are skipped.
  const questByScene = new Map();           // scene -> Map(cfgId -> [itemId,...])
  for (const q of questDrops) {
    if (!defs.has(q.item)) continue;
    let m = questByScene.get(q.sceneId); if (!m) questByScene.set(q.sceneId, m = new Map());
    (m.get(q.cfgId) || m.set(q.cfgId, []).get(q.cfgId)).push(q.item);
  }
  const ground = new Map();
  let nextId = FIRST_ID, lastSweep = 0;
  const distance = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  // A private quest copy (quest-spawns.cjs) has its HP capped for one player and respawns while the
  // quest wants it, so it drops on the normal tier even when its cfgId is a boss.
  const isBoss = d => !d.questOwner && bossIds.has(d.cfgId);

  function write(w, item, fresh) {
    w.u32(item.id).u8(fresh ? 1 : 0).i16(item.x).i16(item.y).i32(item.itemId).i32(item.count)
      .u8(item.quality).i32(groundAvatar(item.itemId)).str(item.label).u8(item.rare ? 1 : 0);
  }
  // The client ignores the avatar for money and draws its own pile (main.js K9, eid2828-2830).
  // For an item it draws eid<avatar>: the catalog's ground model when one is known
  // (server/data/item-assets.json `ground`), else the local default (label only).
  function groundAvatar(itemId) {
    if (itemId === MONEY) return 0;
    return defs.get(itemId)?.ground || require('../data/items.cjs').groundAvatar(itemId) || rules.itemAvatar;
  }
  function category(itemId, entryCategory) {
    if (itemId === MONEY) return 'money';
    return entryCategory || (defs.get(itemId)?.kind === 2 ? 'equip' : 'other');
  }

  // Everything one kill drops, before placement. Exported for the tests through `roll`.
  // The generic rarity pools apply to every monster; the band pools (matched by cfgId) and, for a
  // type-2 boss, the boss bonus pools are layered on top. The kill is still capped at the
  // tier's maxPerKill, so a boss drops more and better and each band pulls level-appropriate loot.
  // The cap cuts from the end, so the boss bonus and band pools are rolled before the generic ones,
  // and a guaranteed money drop (chance 1, the boss tier) keeps its slot: the generic pools are the
  // ones trimmed. Money that only might drop (the normal tier) is still cut when the items fill the cap.
  function roll(d, role) {
    const boss = isBoss(d), tier = boss ? rules.boss : rules.normal, level = d.level || 1, out = [];
    const band = bandByCfg.get(d.cfgId);
    const pools = [...(boss ? tables.boss.bonus : []), ...(band?.pools || []), ...rules.pools];
    for (const pool of pools) {
      const chance = boss ? pool.bossChance : pool.chance, rolls = boss ? pool.bossRolls || 1 : 1;
      const eligible = pool.items.filter(e => {
        const def = defs.get(e.id);
        return def && level >= (e.minLevel || 0) && level <= (e.maxLevel ?? Infinity) && (!e.bossOnly || boss)
          && !(def.party && role?.party && def.party !== role.party);
      });
      const total = eligible.reduce((n, e) => n + (e.weight || 1), 0);
      for (let i = 0; i < rolls && total; i++) {
        if (random() >= chance) continue;
        let pick = random() * total, entry = eligible[eligible.length - 1];
        for (const e of eligible) if ((pick -= e.weight || 1) < 0) { entry = e; break; }
        const [lo, hi] = entry.count || [1, 1];
        out.push({ itemId: entry.id, count: lo + Math.floor(random() * (hi - lo + 1)),
          quality: entry.quality ?? (defs.get(entry.id).quality || pool.quality) ?? 1, rare: !!(entry.rare ?? pool.rare), category: pool.category });
      }
    }
    const money = tier.money;
    let kept = out;
    if (money && random() < money.chance) {
      const coin = { itemId: MONEY, count: Math.max(1, Math.floor((money.base + money.perLevel * level) * money.multiplier * (0.5 + random()))),
        quality: 1, rare: false, category: 'money' };
      if (money.chance >= 1 && tier.maxPerKill > 0) kept = [...out.slice(0, tier.maxPerKill - 1), coin];
      else out.push(coin);
    }
    // Coloured only after the cap, so a drop that is cut rolls nothing.
    return kept.slice(0, tier.maxPerKill).map(drop => colour(drop, boss));
  }

  // Equipment rolls its colour here (equip-quality.cjs; a catalog colour is the floor): the label shows
  // it and `instance` carries it into the bag, so the ground and the bag always agree. Green and purple
  // raise the rare-drop alert when they beat the catalog colour (LOCAL), so green-floor gear is no spam.
  function colour(drop, boss) {
    const def = defs.get(drop.itemId);
    if (def?.kind !== 2) return drop;
    const rolled = equipQuality.roll(def, { boss, random });
    if (!rolled) return { ...drop, quality: equipQuality.catalogColour(def) || 1 };
    return { ...drop, quality: rolled.quality, rare: drop.rare || (rolled.quality >= RARE_COLOUR && rolled.quality > equipQuality.floorOf(def)), instance: rolled.state };
  }

  // Tiles around the corpse, nearest first, that are walkable and free of other drops.
  function places(scene, x, y, n, place = scene) {
    const grid = collision?.maps?.get(scene), taken = new Set([...ground.values()].filter(i => i.place === place).map(i => i.x + ':' + i.y));
    const out = [];
    for (let r = 0; r <= 3 && out.length < n; r++)
      for (let dy = -r; dy <= r && out.length < n; dy++)
        for (let dx = -r; dx <= r && out.length < n; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const px = x + dx, py = y + dy, key = px + ':' + py;
          if (px < 0 || py < 0 || taken.has(key) || (grid && grid.solid(px, py))) continue;
          taken.add(key); out.push({ x: px, y: py });
        }
    return out;
  }

  // `place` is the world key: the scene id, or a private dungeon copy's key (world.key, instances.cjs).
  function spawn(scene, at, drop, owners, place = scene) {
    while (ground.has(nextId) || world.instances?.get(place)?.entities.has(nextId)) nextId = nextId >= LAST_ID ? FIRST_ID : nextId + 1;
    const id = nextId; nextId = nextId >= LAST_ID ? FIRST_ID : nextId + 1;
    const t = now(), def = defs.get(drop.itemId);
    const item = { id, scene, place, x: at.x, y: at.y, itemId: drop.itemId, count: drop.count, quality: drop.quality, rare: drop.rare,
      category: category(drop.itemId, drop.category), owners: new Set(owners), protectUntil: t + rules.protectMs,
      expires: t + rules.despawnMs, fresh: true, instance: drop.instance,
      label: drop.itemId === MONEY ? drop.count + ' đồng' : (def?.name || String(drop.itemId)) + (drop.count > 1 ? ' x' + drop.count : '') };
    // Ground items share the AOI grid but have their own packets, so the entity carries them.
    item.entity = { id, scene, place, x: at.x, y: at.y, ground: item,
      show: peer => { if (now() < item.expires) send(peer, 250, w => { w.u16(1); write(w, item, item.fresh); }); },
      hide: peer => send(peer, 251, w => w.u16(1).u32(id)) };
    ground.set(id, item);
    world.add(item.entity);
    item.fresh = false;
    return item;
  }

  function remove(item) {
    if (!ground.delete(item.id)) return;
    world.remove(item.entity);
  }

  function sweep(t = now()) {
    for (const item of ground.values()) if (t >= item.expires) remove(item);
    // The cap is per place: each dungeon copy of a scene keeps its own drops.
    for (const place of new Set([...ground.values()].map(i => i.place))) {
      const list = [...ground.values()].filter(i => i.place === place);
      for (const item of list.slice(0, Math.max(0, list.length - rules.maxPerScene))) remove(item);
    }
  }

  // Called from gameplay.killed() for the player who landed the kill, after EXP and copper.
  function killed(ws, d) {
    if (!ws?.role || !d?.entity || !d.exp || excluded.has(d.cfgId) || d.id === 500001) return [];
    sweep();
    const scene = d.entity.scene, place = d.entity.place ?? scene;
    const list = roll(d, ws.role);
    // Publisher quest items this monster drops on this scene, added to the rolled loot: guaranteed, but
    // only while the killer holds a quest that still needs the item. Without that check every kill of
    // the monster dropped one and treo máy filled bags with quest items nobody could use.
    // They go first: when the tiles around the corpse are full, the rolled loot is what gets cut.
    const quest = [];
    for (const itemId of questByScene.get(scene)?.get(d.cfgId) || [])
      if (wants(ws, itemId)) quest.push({ itemId, count: 1, quality: defs.get(itemId)?.quality || 1, rare: false, category: 'task' });
    list.unshift(...quest);
    if (!list.length) return [];
    const owners = members(ws), spots = places(scene, d.x, d.y, list.length, place);
    return list.slice(0, spots.length).map((drop, i) => spawn(scene, spots[i], drop, owners, place));
  }

  function protectedFor(ws, item, t = now()) {
    return t < item.protectUntil && !item.owners.has(ws.role.id);
  }

  // Returns null on success, or the Vietnamese reason it failed.
  const LOOT_RETRY_MS = 15000;   // LOCAL: how long auto-pickup leaves a drop it could not reach
  const BAG_FULL = 'Túi đồ đã đầy, không thể nhặt thêm.';
  const bagUsed = (r) => (r.inventory?.slots || []).filter((it) => it.slot >= 100).length;
  function pickup(ws, id) {
    const r = ws.role, item = ground.get(id), t = now();
    if (!item || t >= item.expires || item.place !== (ws.entity?.place ?? r.scene)) {
      if (item && t >= item.expires) remove(item);
      send(ws, 251, w => w.u16(1).u32(id >>> 0));
      return 'Vật phẩm đã biến mất.';
    }
    if (ws.entity?.visible && !ws.entity.visible.has(item.entity)) return 'Vật phẩm đã biến mất.';
    if (distance(r, item) > rules.pickRange) return 'Bạn đứng quá xa vật phẩm.';
    if (protectedFor(ws, item, t))
      return `Vật phẩm đang được bảo hộ cho người hạ quái, còn ${Math.ceil((item.protectUntil - t) / 1000)} giây nữa mới nhặt được.`;
    if (item.itemId === MONEY) {
      if (!Number.isSafeInteger((r.copper || 0) + item.count)) return 'Không thể nhận thêm đồng.';
      r.copper = (r.copper || 0) + item.count;
      ledger.source(r, 'monster', item.count);
    } else if (!grant(r, item.itemId, item.count, item.instance ? () => item.instance : null)) return BAG_FULL;
    events.emit('item', ws, { action: 'pickup', item: item.itemId, count: item.count, source: 'drop', money: item.itemId === MONEY });
    remove(item);
    picked(ws, item);
    send(ws, 244, w => w.i32(item.itemId).i32(item.count).u8(1));
    if (item.itemId === MONEY) notice(ws, `Nhặt được ${item.count} đồng.`);
    else if (item.rare) send(ws, 253, () => {});
    changed(ws);
    save();
    return null;
  }

  function handle(ws, id, b) {
    if (id !== 270) return false;
    if (b.length !== 4) throw Error('pickup length');
    if (!ws.ready || !ws.role || (ws.role.combat?.hp ?? 1) <= 0) return true;
    const target = b.readInt32BE(0);
    if (target === -1) { notice(ws, 'Xung quanh không có vật phẩm để nhặt.'); return true; }
    const error = pickup(ws, target);
    if (error) notice(ws, error);
    return true;
  }

  // Auto-pickup during AFK, following the client's auto config (auto.cjs field order). Walking
  // uses the auto Move packet S1135, which the client runs without stopping AFK; S252 would go
  // through the normal walk path and stop it. Returns true when it used this auto tick.
  function wanted(c, item, role) {
    if (item.category === 'money') return !!c.isAutoPickUpMoney;
    if (item.category === 'equip') {
      const def = defs.get(item.itemId) || {};
      return !!c.isAutoPickUpEquip && (!c.equipLevel || (def.limitGrade || 0) >= c.equipLevel)
        && (!c.equipMenpai || !def.party || def.party === c.equipMenpai) && item.quality >= (c.equipPinZhi || 0);
    }
    if (item.category === 'drug') return !!c.isAutoPickUpDrug;
    if (item.category === 'material') return !!c.isAutoPickUpCaiLiao;
    if (item.category === 'task') return !!c.isAutoPickUpTask;
    return !!c.isAutoPickUpOther;
  }
  // Quest items are picked up as far out as auto hunts quest monsters (auto.cjs QUEST_RANGE, LOCAL 30):
  // a quest kill outside the chosen range must not leave its quest drop behind.
  const TASK_PICK_RANGE = 30;
  function autoPick(ws, c, a, t = now()) {
    const r = ws.role;
    // A drop given up is set aside for LOOT_RETRY_MS, not for good: the walk can fail for a moment (a cast,
    // a monster in the way) and a rare drop must not be left behind for that.
    const skip = ws.lootSkip ||= new Map();
    for (const [id, until] of skip) if (!ground.has(id) || t >= until) skip.delete(id);
    // Drops refused for a full bag wait until the bag has fewer items (sold, used, stored), then are tried again.
    const used = bagUsed(r);
    if (ws.lootFull && used < ws.lootFull.used) ws.lootFull = null;
    const list = [...ground.values()].filter(item => item.place === (ws.entity?.place ?? r.scene) && t < item.expires && !skip.has(item.id)
      && !protectedFor(ws, item, t) && (!ws.entity?.visible || ws.entity.visible.has(item.entity))
      && distance(a, item) <= (item.category === 'task' ? Math.max(c.afkRangeCount, TASK_PICK_RANGE) : c.afkRangeCount) && !ws.lootFull?.ids.has(item.id) && wanted(c, item, r))
      .sort((x, y) => (y.rare ? 1 : 0) - (x.rare ? 1 : 0) || distance(r, x) - distance(r, y));
    const item = list[0];
    if (!item) { ws.loot = null; return false; }
    if (distance(r, item) <= rules.pickRange) {
      const error = pickup(ws, item.id);
      if (error === BAG_FULL) {
        const full = ws.lootFull ||= { used, ids: new Set() };
        full.used = used; full.ids.add(item.id);
        notice(ws, item.rare ? 'Túi đồ đã đầy, chưa nhặt được đồ hiếm: hãy bán hoặc cất bớt, tự chơi sẽ quay lại nhặt.' : error);
      } else if (error) { skip.set(item.id, t + LOOT_RETRY_MS); notice(ws, error); }
      ws.loot = null; a.next = t + 300;
      return true;
    }
    // Auto-combat walks to the drop with S1135 and waits for the client's walk to bring it in range.
    // LOCAL timing: at most 2 tries of up to 3 s each, and a try during which the player did not move
    // at all (the client could not path there) gives the item up at once, so fighting resumes quickly.
    const same = ws.loot?.id === item.id;
    if (same && t < ws.loot.until) return true;
    const stuck = same && r.x === ws.loot.x && r.y === ws.loot.y;
    const tries = same ? ws.loot.tries + 1 : 1;
    if (stuck || tries > 2) { skip.set(item.id, t + LOOT_RETRY_MS); ws.loot = null; return false; }
    ws.loot = { id: item.id, tries, x: r.x, y: r.y, until: t + Math.min(3000, 500 + distance(r, item) * 170) };
    send(ws, 1135, w => w.i16(item.x).i16(item.y));
    return true;
  }

  function tick() {
    const t = now();
    if (t - lastSweep < 500) return;
    lastSweep = t; sweep(t);
  }

  return { handle, killed, pickup, autoPick, tick, sweep, roll, items: ground, isBoss, rules, tables, bandFor: d => bandByCfg.get(d.cfgId) };
};
module.exports.rules = rules;
module.exports.tables = tables;
module.exports.bossIds = bossIds;

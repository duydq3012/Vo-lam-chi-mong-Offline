// Player versus player, following the original client's pk module (decoded main.js `a97({name:'pk'})`) and
// its rule table in chunk-RULH24N7.js (`fu` modes, `mu` who a mode may hit, `bu` the no-PK map check).
//   C800 (0x320) u8 mode               0 Hòa bình, 1 Tổ đội, 2 Bang hội, 3 Toàn thể
//   S810 (0x32a) u8 mode, u8 locked     locked = 1 shows "Bản đồ này cố định chế độ PK, không đổi được"
//   S811 (0x32b) u8 kind, u32 id, str name   kind 1 "Bạn tấn công [name]", 2 "Bạn bị [name] tấn công"
//   S812 (0x32c) u32 id                 attack refused: the client drops auto-attack and its target lock
//   C802 (0x322) empty                  ask the enemy (Thù) list   -> S816 (0x330) u8 n, n × enemy
//   C803 (0x323) u32 id                 delete an enemy            -> S818 (0x332) u32 id
//   C804 (0x324) u8 mode, u32 token, u16 offset, u8 count, str query   (paged list, chunk-UJGHBMCD.js `Gt`)
//                                       -> S805 (0x325) u32 token, u8 flags, str query, u16 total, u16 offset,
//                                          u8 n, n × enemy (`Ht`)
//   S817 (0x331) enemy                  one row changed
//   enemy (`Gx`) = u32 id, str name, i32 hate, u16 level, u8 online
//   C804b Avenge (0x79b) i32 target     Báo thù: pursue a killer (chunk-BL6TMPPL.js `Ht.Avenge`)
//   C804c Reward (0x799) u8 op          claim a Thích Khách/Báo Thù reward (op 0 cisha, 1 fuchou, 2 refresh)
// Rules read out of the client: only the attacker's mode matters (peace can still be hit), Tổ đội spares the
// team, Bang hội spares the guild, a scene with permitPvp === false forbids PK ("Bản đồ này cấm PK"), and
// players below level 30 are protected (PK guide text). Hate: the victim's hate towards the killer +1, the
// killer's towards the victim −1 (client tooltip `Au`). Death and revive go through death.cjs.
//
// Advanced PK (decoded, see docs/PROTOCOL-PK.md):
// - pkExempt (main.js `al2.canHitPlayer = pkExempt(t) || (mu(mode,t) && !blockReason(t))`): a duel
//   opponent (Tỷ võ), an assassination target (Ám sát / cisha) or a revenge target (Báo thù / fuchou)
//   may be hit regardless of mode, map or level — so reason() returns '' for them first.
// - Guild-flag buff (chunk `ku`/`bu`): on a permitPvp===false map, PK opens if the VICTIM carries
//   buff 80005 (always) or 80002/80003 (when the attacker is in a guild). A hard-locked hub never opens.
// - Death-notice mode (death.cjs S813 last byte): 1 cisha, 3 tyvo, 0 field (client `alo.left>0` reader).
// Local, not from a captured table: damage = skill damage − 20% of the victim's defence (the same defence
// factor monsters use), at least 1; the 10 s PK window that blocks recovery potions and town scrolls;
// the hard-locked hubs, revenge/assassination rewards and duel timings in server/data/pk-rules.json.
const PK_RULES = require("../../data/pk-rules.json");
const { reward: progress } = require("./progression.cjs");
const { writeAttack, FLAG: HIT } = require("../combat/attack-packet.cjs");
const AVENGE = 0x79b, REWARD = 0x799;
const MODES = [
  "[Hòa bình] Bạn không thể PK với bất kỳ ai.",
  "[Tổ đội] Bạn không thể PK với người cùng nhóm.",
  "[Bang hội] Bạn không thể PK với người cùng bang.",
  "[Toàn thể] Bạn có thể PK với tất cả người chơi khác.",
];
const NO_PK_MAP = "Bản đồ này cấm PK", PROTECTED = "Người dưới cấp 30 được bảo vệ, không thể PK.";
const AUTO_ON = "Đang Tự Đánh, không thể PK người chơi";
const SAME_SIDE = "Không thể tấn công người cùng phe trong Liên Đấu.";
const PROTECT_LEVEL = PK_RULES.protectLevel, WINDOW_MS = 10000, PAGE_MAX = 64;
const HARD_LOCKED = new Set(PK_RULES.hardLockedScenes.ids);
const FLAG = PK_RULES.guildFlagBuffs;

module.exports = function pvp({ send, clients, world, scenes, roles, save, notice, members = () => [],
  hp, maxHp, def, flying = () => false, died, refresh, now = Date.now, locked = () => false,
  duelOpp = () => false, arenaMatch = () => false, duelMatch = () => false, onDuelDeath = () => {},
  arenaFoe = () => null }) {
  const role = id => roles().find(r => r.id === id);
  const guildOf = id => roles().map(r => r.guildData).filter(Boolean).find(g => g.members.some(m => m.id === id))?.id || 0;
  const online = id => [...clients].find(p => p.ready && p.role?.id === id);
  const mode = r => (r.pkMode >= 0 && r.pkMode <= 3 ? r.pkMode : 0);
  const engaged = new Map();

  // A hard-locked hub (respawn town, mall) fixes the PK mode to peace and PK can never open there.
  const hardLocked = scene => HARD_LOCKED.has(scene);
  // S810 locked: an activity (the arena) OR a hard-locked hub has fixed the mode; the client refuses C800.
  const lockedFor = ws => (locked(ws) ? true : hardLocked(ws.role.scene));
  // pkExempt kind: a target a PK rule lets the attacker hit regardless of mode/map/level.
  function exemptKind(ws, id) {
    const r = ws.role;
    if (duelOpp(ws, id)) return "duel";                                    // Tỷ võ opponent
    if (r.cishaTarget && r.cishaTarget.id === id && (r.cishaTarget.until || Infinity) > now()) return "cisha";
    if (Array.isArray(r.pkPursue) && r.pkPursue.includes(id)) return "revenge"; // Truy kích / Báo thù
    return "";
  }
  // The guild-flag buff (80005 / 80002 / 80003) is read off the VICTIM, as the client does (`al9`).
  function flagOpensPk(ws, victim) {
    if (hardLocked(ws.role.scene)) return false;
    const eff = victim.role.combat?.effects || {}, has = id => (eff[id]?.until || 0) > now();
    if (has(FLAG.always)) return true;
    return FLAG.withGuild.some(has) && !!guildOf(ws.role.id);
  }
  // Bug fix: arena matches and duels (and only those) clear the under-level-30 protection, so admitted
  // players can fight; the open world keeps it. (Duel opponents are already pkExempt above.)
  const clearProtect = (ws, victim) => arenaMatch(ws, victim) || duelMatch(ws, victim);
  const deathMode = kind => (kind === "duel" ? 3 : kind === "cisha" ? 1 : 0);

  function sendMode(ws) { send(ws, 0x32a, w => w.u8(mode(ws.role)).u8(lockedFor(ws) ? 1 : 0)); }
  function enemy(w, id, hate) { const r = role(id); w.u32(id).str(r?.name || "").i32(hate).u16(r?.level || 0).u8(online(id) ? 1 : 0); }
  function enemies(r) { r.pkEnemies ||= {}; return Object.entries(r.pkEnemies).map(([id, hate]) => [+id, hate]).filter(([id]) => role(id)); }

  // '' when `ws` may hit `victim` now, otherwise the reason shown to the attacker.
  // `opts.ignoreAuto` lets an already-landed effect (poison DoT) keep ticking while the caster auto-attacks.
  function reason(ws, victim, opts = {}) {
    const a = ws.role, v = victim?.role;
    if (!v || victim === ws || !victim.ready || !victim.entity || v.scene !== a.scene || (victim.entity.place ?? v.scene) !== (ws.entity?.place ?? a.scene) || hp(v) <= 0) return "Mục tiêu không hợp lệ.";
    // pkExempt: a duel opponent, an assassination target or a revenge target is hit regardless of the rest.
    if (exemptKind(ws, v.id)) return "";
    // Inside an arena match the arena side, not the party, decides who is a teammate: the mode is
    // forced to "Tổ đội" there while sides are seated by the arena (arenaFoe: true/false/null).
    const side = arenaFoe(ws, victim);
    if (side === false) return SAME_SIDE;
    if (scenes.get(a.scene)?.permitPvp === false && !flagOpensPk(ws, victim)) return NO_PK_MAP;
    const m = mode(a);
    if (m === 0) return MODES[0];
    if (m === 1 && side !== true && members(a.id).includes(v.id)) return MODES[1];
    if (m === 2 && guildOf(a.id) && guildOf(a.id) === guildOf(v.id)) return MODES[2];
    if (v.level < PROTECT_LEVEL && !clearProtect(ws, victim)) return PROTECTED;
    // Server auto-combat only hunts monsters; the client says the same while its own auto is on (main.js `x9`).
    if (!opts.ignoreAuto && ws.auto && !ws.auto.paused) return AUTO_ON;
    return "";
  }
  // A player as a combat target, shaped like a monster actor for selectTargets and the cast loop.
  function target(peer) {
    const r = peer.role;
    return { id: r.id, x: r.x, y: r.y, hp: hp(r), maxHp: maxHp(r), entity: peer.entity, player: peer };
  }
  function victim(ws, id) {
    if (!id || id === ws.role.id) return undefined;
    const peer = online(id);
    return peer && peer.entity && peer.role.scene === ws.role.scene && (peer.entity.place ?? peer.role.scene) === (ws.entity?.place ?? ws.role.scene) ? target(peer) : undefined;
  }
  // Players an area skill may also catch: visible to the caster and allowed by the caster's mode and the map.
  function candidates(ws) {
    if (!ws.entity) return [];
    return world.observers(ws.entity).filter(p => p !== ws && p.role && !reason(ws, p)
      && (!ws.entity.visible || ws.entity.visible.has(p.entity))).map(target);
  }
  function refuse(ws, peer, text) {
    send(ws, 0x32c, w => w.u32(peer?.role?.id || 0));
    if (text) notice(ws, text);
  }
  function engage(ws, peer) {
    const t = now(), key = ws.role.id + ":" + peer.role.id;
    ws.role.combat.pvpUntil = peer.role.combat.pvpUntil = t + WINDOW_MS;
    ws.role.combat.inCombatUntil = peer.role.combat.inCombatUntil = t + WINDOW_MS;
    if ((engaged.get(key) || 0) > t) { engaged.set(key, t + WINDOW_MS); return; }
    engaged.set(key, t + WINDOW_MS);
    send(ws, 0x32b, w => w.u8(1).u32(peer.role.id).str(peer.role.name));
    send(peer, 0x32b, w => w.u8(2).u32(ws.role.id).str(ws.role.name));
  }
  function hate(r, id, delta) {
    r.pkEnemies ||= {};
    const value = (r.pkEnemies[id] || 0) + delta;
    r.pkEnemies[id] = value;
    const peer = online(r.id);
    if (peer) send(peer, 0x331, w => enemy(w, id, value));
  }
  // A player died to `ws`'s PK: record the hate swing, fire the right death-notice mode, and run the
  // revenge / assassination / duel aftermath for the kind of kill it was.
  function fell(ws, peer) {
    const v = peer.role, kind = exemptKind(ws, v.id);
    hate(v, ws.role.id, 1);
    hate(ws.role, v.id, -1);
    died(peer, { id: ws.role.id, name: ws.role.name }, deathMode(kind));
    if (kind === "duel") onDuelDeath(peer);
    else if (kind === "cisha") { delete ws.role.cishaTarget; grantReward(ws, PK_RULES.cishaReward, `Ám sát thành công! Đã hạ ${v.name}.`); }
    else if (kind === "revenge") revengeDone(ws, peer);
  }
  function revengeDone(ws, peer) {
    const r = ws.role, id = peer.role.id;
    r.pkPursue = (r.pkPursue || []).filter(x => x !== id);
    r.pkAvenged = (r.pkAvenged || 0) + 1;
    grantReward(ws, PK_RULES.revengeReward, `BÁO THÙ THÀNH CÔNG! Đã báo thù ${peer.role.name} (lần báo thù thứ ${r.pkAvenged}).`);
  }
  // Rewards for a completed Ám sát / Báo thù are LOCAL: the client's reward table is on the cross-server
  // Thích Khách Mật Lệnh backend, which this local server does not host (see docs/PROTOCOL-PK.md).
  function grantReward(ws, rw, text) {
    if (rw.exp || rw.copper) progress(ws.role, rw.exp || 0, rw.copper || 0, 'activity');
    notice(ws, text);
    refresh(ws);
  }
  // Applies one hit of `raw` skill damage; returns the HP actually removed. `pure` skips the defence
  // term: an ám khí hit is "N% lực tấn công của nhân vật" on the panel, a share of the attacker's
  // attack, so it lands as computed (weapon.fire).
  function hit(ws, peer, raw, skill, { pure = false } = {}) {
    const v = peer.role;
    if (flying(peer) || hp(v) <= 0) return 0;
    engage(ws, peer);
    const damage = Math.max(1, Math.floor(pure ? raw : raw - def(v) * 0.2)), before = hp(v), left = Math.max(0, before - damage);
    v.combat.hp = left;
    const viewers = new Set(world.observers(peer.entity));
    viewers.add(ws); viewers.add(peer);
    for (const p of viewers) {
      send(p, 109, w => writeAttack(w, { attacker: ws.role.id, target: v.id, skill, dmg: before - left, hp: left }));
      send(p, 110, w => w.u32(v.id).i32(left).i32(maxHp(v)));
      if (left === 0) send(p, 111, w => w.u32(v.id).u32(ws.role.id));
    }
    if (left === 0) fell(ws, peer);
    refresh(peer);
    save();
    return before - left;
  }
  // Bug fix: a damage-over-time effect (poison 53012, etc.) ticking on a PLAYER victim. The effect
  // pipeline (effects.onPulse) only hurt monster actors; this lands the same tick on a player, through
  // the normal PK hit broadcast, but only while the source may still hit the victim (PvP rules).
  // `e.perSecond` is a share of max HP per second; an ám khí effect carries `e.dps` (HP per second,
  // from the shot) and its tick goes out with the DOT flag, which the client draws through landDot.
  // Returns true when the tick killed the victim.
  function dot(entity, e, elapsed) {
    const peer = entity.peer;
    if (!peer || !peer.role || flying(peer) || hp(peer.role) <= 0) return;
    const by = online(e.sourceId);
    if (!by || reason(by, peer, { ignoreAuto: true }) !== "") return; // source gone or can no longer reach
    const v = peer.role, max = maxHp(v);
    const exact = (e.fractionalDamage || 0) + (e.dps ? e.dps : max * (e.perSecond || 0)) * elapsed / 1000;
    const damage = Math.min(hp(v), Math.floor(exact));
    e.fractionalDamage = exact - Math.floor(exact);
    if (damage <= 0) return;
    const left = hp(v) - damage;
    v.combat.hp = left;
    v.combat.inCombatUntil = now() + WINDOW_MS;
    const viewers = new Set(world.observers(peer.entity));
    viewers.add(by); viewers.add(peer);
    for (const p of viewers) {
      send(p, 109, w => writeAttack(w, { attacker: by.role.id, target: v.id, skill: e.id || 0, dmg: damage, flags: e.anqiDot ? HIT.DOT : 0, hp: left }));
      send(p, 110, w => w.u32(v.id).i32(left).i32(max));
      if (left === 0) send(p, 111, w => w.u32(v.id).u32(by.role.id));
    }
    if (left === 0) fell(by, peer);
    refresh(peer);
    save();
    return left === 0;
  }
  // Báo thù (Avenge, C 0x79b): pursue a player who has beaten you, which makes them pkExempt.
  function avenge(ws, targetId) {
    const r = ws.role;
    if (!targetId || targetId === r.id) return;
    r.pkEnemies ||= {};
    if (!((r.pkEnemies[targetId] || 0) > 0)) { notice(ws, "Chỉ có thể truy kích kẻ đã đánh bại bạn."); return; }
    r.pkPursue ||= [];
    if (!r.pkPursue.includes(targetId)) r.pkPursue.push(targetId);
    save();
    notice(ws, `Đã đưa ${role(targetId)?.name || "kẻ thù"} vào danh sách Truy kích. Hãy báo thù!`);
  }
  function read(b) {
    let p = 0;
    const take = n => { if (p + n > b.length) throw Error("pk length"); const at = p; p += n; return at; };
    return { u8: () => b[take(1)], u16: () => b.readUInt16BE(take(2)), u32: () => b.readUInt32BE(take(4)),
      str: () => { const n = b.readUInt16BE(take(2)), at = take(n); return b.toString("utf8", at, at + n); },
      end: () => { if (p !== b.length) throw Error("pk length"); } };
  }
  function handle(ws, id, b) {
    if (![0x320, 0x322, 0x323, 0x324, AVENGE, REWARD].includes(id)) return false;
    if (!ws.ready) return true;
    const r = ws.role;
    if (id === AVENGE) { if (b.length !== 4) throw Error("pk length"); avenge(ws, b.readInt32BE(0)); return true; }
    // The cross-server Thích Khách reward UI is not hosted locally; rewards are granted on the kill itself.
    if (id === REWARD) { if (b.length !== 1) throw Error("pk length"); return true; }
    const q = read(b);
    if (id === 0x320) {
      const m = q.u8(); q.end();
      if (m <= 3 && m !== mode(r) && !lockedFor(ws)) { r.pkMode = m; save(); }
      sendMode(ws);
    } else if (id === 0x322) {
      q.end();
      const rows = enemies(r).slice(0, 255);
      send(ws, 0x330, w => { w.u8(rows.length); for (const [eid, h] of rows) enemy(w, eid, h); });
    } else if (id === 0x323) {
      const eid = q.u32(); q.end();
      if (r.pkEnemies && eid in r.pkEnemies) { delete r.pkEnemies[eid]; save(); }
      send(ws, 0x332, w => w.u32(eid));
    } else {
      q.u8(); // request kind (refresh / fill a page): both get the same answer
      const token = q.u32(), offset = q.u16(), count = q.u8(), query = q.str(); q.end();
      const all = enemies(r).filter(([eid]) => role(eid).name.includes(query));
      const rows = all.slice(offset, offset + Math.min(count, PAGE_MAX));
      send(ws, 0x325, w => { w.u32(token || 1).u8(0).str(query).u16(all.length).u16(offset).u8(rows.length); for (const [eid, h] of rows) enemy(w, eid, h); });
    }
    return true;
  }
  // Re-send S810 when the mode or the locked flag changes (entering/leaving a hard-locked hub or an
  // arena match), so the client's PK button matches the map without a C800 round-trip.
  function tick(ws) {
    if (!ws.ready || !ws.role) return;
    const m = mode(ws.role), l = lockedFor(ws) ? 1 : 0;
    if (ws._pkSent && ws._pkSent.m === m && ws._pkSent.l === l) return;
    ws._pkSent = { m, l };
    sendMode(ws);
  }
  // Ám sát targeting: assign an assassination target so the client/server treat them as pkExempt and a
  // kill fires death-notice mode 1. The full Thích Khách Mật Lệnh contract flow is not hosted here
  // (see docs/PROTOCOL-PK.md); this is the targeting the PK layer drives.
  function setCisha(role, targetId, ms) {
    if (!targetId) { delete role.cishaTarget; return; }
    role.cishaTarget = { id: targetId, until: ms ? now() + ms : 0 };
    save();
  }
  function login(ws) { delete ws._pkSent; sendMode(ws); }
  return { handle, login, tick, mode, reason, victim, candidates, refuse, hit, dot, avenge, setCisha,
    exemptKind, lockedFor, hardLocked, vitals: r => [hp(r), maxHp(r)], PROTECT_LEVEL, MODES, NO_PK_MAP };
};
module.exports.packets = { sizes: { [AVENGE]: 4, [REWARD]: 1 } };

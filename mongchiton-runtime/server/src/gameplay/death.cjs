// Player death and revive, following the original client's pk module (decoded main.js `Q4`):
//   S813 (0x32d) death notice: u8 0, u32 killerId, str killerName, u8 secs, u16 roses, u8 free, u8 mode
//     mode (client reader `alo.left>0`): 0 field, 1 cisha (Ám sát), 3 tyvo (Tỷ võ). Mode 1/3 change the
//     revive UI's item icon and the "Về thành" button label; the revive choice itself is the same.
//   C801 (0x321) choice: u8 0 = revive here, 1 = return to town
//   S115 EntityRevive: u32 id, i16 x, i16 y, i32 hp
// Local rules (no captured table): reviving here is free below level 30 and otherwise costs one Hoa Hồng
// (items 1201-1206, the range the client counts). After AUTO_TOWN_SECS the player is revived in town.
const events = require('../monitoring/event-log.cjs');
const ROSES = [1201, 1202, 1203, 1204, 1205, 1206];
const FREE_LEVEL = 30, AUTO_TOWN_SECS = 30, TOWN = 20002; // Tương Dương

// `stay(ws)`: the player is inside an activity (a live arena match) that must not send them to town,
// so any choice, and the countdown, revives them in place for free.
module.exports = ({ send, world, stats, save, transfer, landing, refresh, notice, schedule = setTimeout, cancel = clearTimeout,
  stay = () => false }) => {
  const timers = new Map();
  const dead = ws => !!ws.role && (ws.role.combat?.hp ?? 1) <= 0;
  const bagRoses = r => (r.inventory?.slots || []).filter(it => it.slot >= 100 && ROSES.includes(it.id));
  const roses = r => bagRoses(r).reduce((n, it) => n + it.count, 0);

  function takeRose(r) {
    const it = bagRoses(r).sort((a, b) => a.id - b.id)[0];
    if (!it) return false;
    if (--it.count <= 0) r.inventory.slots.splice(r.inventory.slots.indexOf(it), 1);
    return true;
  }
  function restore(r) {
    const s = stats(r);
    r.combat ||= {};
    r.combat.hp = s.hp; r.combat.mp = s.mp;
    delete r.combat.inCombatUntil;
  }
  function stop(ws) { if (timers.has(ws)) { cancel(timers.get(ws)); timers.delete(ws); } }
  function arm(ws) {
    stop(ws);
    // A bare timer: a throw here would be uncaught and end the whole process, so it is logged instead.
    const timer = schedule(() => {
      timers.delete(ws);
      try { if (ws.readyState === 1 && dead(ws)) stay(ws) ? revive(ws, 0, true) : revive(ws, 1); }
      catch (e) { console.error('auto revive', e?.stack || e); }
    }, AUTO_TOWN_SECS * 1000);
    timer?.unref?.();
    timers.set(ws, timer);
  }
  function prompt(ws, killer = {}, mode = 0) {
    const r = ws.role;
    send(ws, 0x32d, w => w.u8(0).u32(killer.id || 0).str(String(killer.name || '')).u8(AUTO_TOWN_SECS)
      .u16(Math.min(65535, roses(r))).u8(r.level < FREE_LEVEL ? 1 : 0).u8(mode));
    arm(ws);
  }
  function died(ws, killer, mode = 0) {
    ws.role.combat.hp = 0;
    events.emit('death', ws, { killer: killer?.id || 0, killerName: killer?.name, mode });
    prompt(ws, killer, mode);
  }

  function announce(ws) {
    const r = ws.role;
    const peers = ws.entity ? world.observers(ws.entity) : [ws];
    if (!peers.includes(ws)) peers.push(ws);
    for (const peer of peers) send(peer, 115, w => w.u32(r.id).i16(r.x).i16(r.y).i32(r.combat.hp));
  }
  // `free`: an activity (the arena) stands the player up in place without the rose.
  function revive(ws, mode, free = false) {
    const r = ws.role;
    if (!dead(ws)) return false;
    if (mode === 0) {
      const paid = !free && r.level >= FREE_LEVEL;
      if (paid && !takeRose(r)) { notice(ws, 'Cần Hoa Hồng Đỏ để hồi sinh tại chỗ. Hãy chọn Về thành.'); prompt(ws); return false; }
      stop(ws); restore(r); announce(ws); refresh(ws, paid); save();
      events.emit('revive', ws, { mode: 'here', paid });
      return true;
    }
    stop(ws); restore(r); announce(ws);
    // Town revive moves the player to Tương Dương; if a transfer is impossible right now, stay revived in place.
    if (r.scene !== TOWN || !ws.entity) transfer(ws, TOWN);
    refresh(ws, false); save();
    events.emit('revive', ws, { mode: 'town', paid: false });
    return true;
  }
  // A character saved while dead (crash, logout during the countdown) wakes up in town.
  function login(r) {
    if ((r.combat?.hp ?? 1) > 0) return;
    const point = landing(TOWN);
    restore(r);
    if (point) Object.assign(r, { scene: TOWN, x: point.x, y: point.y });
  }
  function handle(ws, id, b) {
    if (id !== 0x321) return false;
    if (dead(ws)) stay(ws) ? revive(ws, 0, true) : revive(ws, b[0] === 0 ? 0 : 1);
    return true;
  }
  return { died, revive, handle, login, stop, dead, restore, announce, FREE_LEVEL, AUTO_TOWN_SECS, TOWN };
};

// Skill bar item keys and the Tâm pháp pick (skill packet family, chunk-YK442HTZ `wt` / `Ct`):
//   C1403 QuickItem  i16 bag slot · u8 bar position (1-10; 0 takes that item off the bar)
//   C1402 Mental     i32 skill id
//   S1404 QuickBar   u8 n · n×(u8 kind, i32 id): kind 1 = skill (sets its slot), 2 = item, 3 = couple
//                    skill, 0 = empty. The client only changes its item keys on this packet.
//   S1405 Mental     i32 skill id
// Skill keys stay on `known[id].slot` (C201 / S211); items live in `role.quickItems`, one per position.
const C_MENTAL = 1402, C_QUICK_ITEM = 1403, S_QUICK_BAR = 1404, S_MENTAL = 1405;
const SIZES = { [C_MENTAL]: 4, [C_QUICK_ITEM]: 3 };
const BAR = 10, KIND_SKILL = 1, KIND_ITEM = 2;
const MODE_PASSIVE = 2; // the Tâm pháp list holds known passive skills of tabs 1-4 up to id 600000 (main.js Wg.list)

module.exports = function createQuickbar({ send, save, skill = () => null }) {
  function items(r) {
    if (!Array.isArray(r.quickItems) || r.quickItems.length !== BAR)
      r.quickItems = Array.from({ length: BAR }, (_, i) => Number(r.quickItems?.[i]) || 0);
    return r.quickItems;
  }
  function bar(ws) {
    const r = ws.role, list = items(r), known = Object.entries(r.known || {});
    send(ws, S_QUICK_BAR, (w) => {
      w.u8(BAR);
      for (let i = 0; i < BAR; i++) {
        const sk = list[i] ? 0 : +(known.find(([, k]) => k.slot === i + 1)?.[0] || 0);
        w.u8(list[i] ? KIND_ITEM : sk ? KIND_SKILL : 0).i32(list[i] || sk);
      }
    });
  }
  const mental = (ws) => send(ws, S_MENTAL, (w) => w.i32(ws.role.mental || 0));
  // A skill put on a position (C201) replaces any item there.
  function clear(r, pos) {
    if (pos >= 1 && pos <= BAR) items(r)[pos - 1] = 0;
  }
  function pickable(r, id) {
    const d = skill(id);
    return !!r.known?.[id] && !!d && d.mode === MODE_PASSIVE && d.tab >= 1 && d.tab <= 4 && id <= 600000;
  }
  function handle(ws, id, b) {
    if (id !== C_MENTAL && id !== C_QUICK_ITEM) return false;
    if (b.length !== SIZES[id]) throw Error("quickbar length");
    if (!ws.ready || !ws.role) return true;
    const r = ws.role;
    if (id === C_MENTAL) {
      const pick = b.readInt32BE(0);
      if (pick === 0 || pickable(r, pick)) { r.mental = pick; save(); }
      mental(ws);
      return true;
    }
    const slot = b.readInt16BE(0), pos = b[2];
    const it = slot >= 100 && pos <= BAR ? r.inventory?.slots?.find((x) => x.slot === slot && x.count > 0) : null;
    if (it) {
      const list = items(r);
      for (let i = 0; i < BAR; i++) if (list[i] === it.id) list[i] = 0;
      if (pos) {
        list[pos - 1] = it.id;
        for (const k of Object.values(r.known || {})) if (k.slot === pos) k.slot = 0;
      }
      save();
    }
    bar(ws);
    return true;
  }
  // Sent with the skill state (S211), so the bar is whole after login and after every skill change.
  function state(ws) {
    bar(ws);
    if (ws.role.mental) mental(ws);
  }
  return { handle, state, clear };
};
module.exports.packets = { C_MENTAL, C_QUICK_ITEM, S_QUICK_BAR, S_MENTAL, sizes: SIZES };

// Thiết lập (settings panel) and tân thủ guide progress. The client keeps both only in memory and
// restores them from the server at login, so the server stores them on the role.
//   C590 Set        u8 key · i32 value              -> S596 Set   u8 key · i32 value · u8 status
//   C592 GuideSave  u8 type · u8 done · u8 id · u8 count
//   S595 List       u8 n · n×(u8 key, i32 value)        (login)
//   S598 GuideList  u8 n · n×(u8 type, u8 done, u8 id, u8 count)   (login)
//   S599 GuideState u8 type · u8 done · u8 id · u8 count             (one step)
// Packet ids: main.js `Lf` / `ko`. The key table is chunk-BKTFZTJR.js `m`; values outside it are
// refused the same way the client's store refuses them.
const guide = require("../../../resolved-data/client-data/guide.json");

const C_SET = 590, C_GUIDE_SAVE = 592, S_LIST = 595, S_SET = 596, S_GUIDE_LIST = 598, S_GUIDE_STATE = 599;
const SIZES = { [C_SET]: 5, [C_GUIDE_SAVE]: 4 };

const BIN = [0, 1];
const range = (min, max) => ({ min, max });
const RULES = new Map([
  ...[0, 1, 2, 3, 4, 5, 8, 9, 10, 11, 12, 100, 104, 110, 111, 113, 114, 119, 121, 122, 123, 124, 125, 126, 127, 128, 143, 144, 175].map((k) => [k, BIN]),
  [101, [0, 30, 60]], [102, [75, 100, 150, 200]], [103, [0, 1, 2]], [112, range(6, 20)],
  [116, [0, 1, 2]], [117, [0, 1, 2]], [118, [0, 1, 2]], [120, [100, 115, 130, 150]], [130, [0, 1, 2, 3]],
  ...Array.from({ length: 10 }, (_, i) => [131 + i, range(0, 999999)]),
  [141, range(0, 999999999)], [142, range(0, 999999999)],
  ...Array.from({ length: 24 }, (_, i) => [150 + i, range(0, 999999)]),
  [174, [0, 1, 2, 3]], [176, [60, 65, 70, 75, 80, 85, 90, 95, 100, 105, 110, 115, 120]],
  ...Array.from({ length: 16 }, (_, i) => [177 + i, range(0, 999999)]),
  ...Array.from({ length: 4 }, (_, i) => [193 + i, range(0, 999)]),
  ...Array.from({ length: 4 }, (_, i) => [197 + i, range(0, 10)]),
  [201, range(3, 4)],
]);
function valid(key, value) {
  const rule = RULES.get(key);
  if (!rule) return false;
  return Array.isArray(rule) ? rule.includes(value) : Number.isInteger(value) && value >= rule.min && value <= rule.max;
}
// The "refuse ..." checkboxes the server has to enforce.
const REFUSE = Object.freeze({ whisper: 8, friend: 9, trade: 10, guild: 11, team: 12 });

// Guide steps: data/guide.json plus the client's built-in steps 101-117 (chunk-YK442HTZ `R`). The
// client shows a tip only after S598 arrives, and counts the built-in ones only when they are listed.
const GUIDE_STEPS = [...guide.steps.map((s) => s.id), ...Array.from({ length: 17 }, (_, i) => 101 + i)];
// LOCAL: players found the guide nagging. The NPC-dialog arrows (steps 2 and 3) say "the first 3 times"
// but carry max 46 and 24, so they are treated as done after GUIDE_SHOWN showings. The feature tours
// (106-117, main.js `kx`) start one after another every 2 s on an older character; they are sent as
// already seen so none starts by itself, and the Cẩm nang book still replays them. The client derives
// `done` from count >= max, so a finished step is sent with its full count.
const GUIDE_SHOWN = 3, TOURS = new Set(Array.from({ length: 12 }, (_, i) => 106 + i));
const guideMax = new Map(guide.steps.map((s) => [s.id, s.max]));
function guideRow(id, g = {}) {
  if (TOURS.has(id)) return { type: 0, done: true, count: 1 };
  const max = guideMax.get(id), count = g.count || 0;
  if (max > GUIDE_SHOWN && count >= GUIDE_SHOWN) return { type: g.type || 0, done: true, count: max };
  return { type: g.type || 0, done: !!g.done, count };
}

module.exports = function createSettings({ send, save }) {
  function login(ws) {
    const r = ws.role, rows = Object.entries(r.settings || {}).filter(([k, v]) => valid(+k, v)).slice(0, 255);
    send(ws, S_LIST, (w) => { w.u8(rows.length); for (const [k, v] of rows) w.u8(+k).i32(v); });
    sendGuide(ws);
  }
  function sendGuide(ws) {
    const saved = ws.role.guide || {};
    send(ws, S_GUIDE_LIST, (w) => {
      w.u8(GUIDE_STEPS.length);
      for (const id of GUIDE_STEPS) { const g = guideRow(id, saved[id]); w.u8(g.type).u8(g.done ? 1 : 0).u8(id).u8(g.count); }
    });
  }
  function handle(ws, id, b) {
    if (id !== C_SET && id !== C_GUIDE_SAVE) return false;
    if (b.length !== SIZES[id]) throw Error("settings length");
    if (!ws.ready || !ws.role) return true;
    const r = ws.role;
    if (id === C_SET) {
      const key = b[0], value = b.readInt32BE(1);
      if (!valid(key, value)) return true;
      (r.settings ||= {})[key] = value;
      save();
      send(ws, S_SET, (w) => w.u8(key).i32(value).u8(0));
      return true;
    }
    const step = b[2];
    if (!GUIDE_STEPS.includes(step)) return true;
    (r.guide ||= {})[step] = { type: b[0], done: b[1] === 1, count: b[3] };
    save();
    // An arrow on its last showing is ended now (S599 updates one step and leaves the open tip alone).
    if (guideMax.get(step) > GUIDE_SHOWN && b[3] >= GUIDE_SHOWN) {
      const g = guideRow(step, r.guide[step]);
      send(ws, S_GUIDE_STATE, (w) => w.u8(g.type).u8(1).u8(step).u8(g.count));
    }
    return true;
  }
  return { handle, login };
};

// Whether `role` has ticked the "refuse ..." setting `key` (one of REFUSE).
module.exports.refuses = (role, key) => role?.settings?.[key] === 1;
module.exports.REFUSE = REFUSE;
module.exports.valid = valid;
module.exports.guideRow = guideRow;
module.exports.packets = { C_SET, C_GUIDE_SAVE, S_LIST, S_SET, S_GUIDE_LIST, S_GUIDE_STATE, sizes: SIZES };

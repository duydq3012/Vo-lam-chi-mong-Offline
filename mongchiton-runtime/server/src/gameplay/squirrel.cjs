// Sóc Báu / Tầm Bảo (treasure squirrel) — client module `twitchgift`, build 7c1bebf98598.
//   Panel/readers: src/chunk-I7TJOWW2.js (H = Award, bt = S1300, mt = S1304), src/chunk-2STCAOLI.js (panel),
//   store + opcodes: src/main.js. The NPC opens the panel client-side (npc func 18).
// Thông Lam/Lục/Tím (3100/3200/3300) plus the five gold nuts 3011-3015, earned through daily friendship points. The prize is decided on open (S1300 carries the 16 cells and the
// winning one); the client animation is cosmetic. Pending state r.squirrel.pending = { box, awards, hit } survives
// closing the panel and relogin, so a spent Thông is never lost. LOCAL reward table: server/data/squirrel.json.
const data = require('../../data/squirrel.json');
const equipQuality = require('./equip-quality.cjs');

const BOXES = [3100, 3200, 3300];
const GOLD = [3011, 3012, 3013, 3014, 3015];
const ALL = [...BOXES, ...GOLD];
// Friendship points (reset 24:00 UTC+7): +1/+2/+3 per Lam/Luc/Tim opened; one gold nut per tier per day.
const POINTS = { 3100: 1, 3200: 2, 3300: 3 };
const TIERS = [100, 300, 600, 1000, 1500];
const DAY_OFFSET_MS = 7 * 3600 * 1000;
const CELLS = 16;
const C_OPEN = 1108, C_ROLL = 1109, C_RECEIVE = 1110, C_MISSED = 1111, C_CHECK = 1112, C_FRIEND = 1113,
  C_CLAIM = 1114, C_TAKE = 1115, C_HAMMER_OPEN = 1116, C_PREVIEW = 1117, C_FORGE = 1118, C_CHOOSE = 1119;
const S_PANEL = 1300, S_CLEAR = 1302, S_NEXT = 1303, S_FRIEND = 1304, S_GOLD_OPEN = 1305, S_UNCLAIMED = 1306, S_USE = 1308;
// Fixed inbound body sizes (client writers in main.js `twitchgift`).
const sizes = {
  [C_OPEN]: 4, [C_ROLL]: 4, [C_RECEIVE]: 5, [C_MISSED]: 4, [C_CHECK]: 0, [C_FRIEND]: 0, [C_CLAIM]: 0,
  [C_TAKE]: 6, [C_HAMMER_OPEN]: 4, [C_PREVIEW]: 11, [C_FORGE]: 11, [C_CHOOSE]: 7,
};

// Keep only entries whose item exists in the catalog; warn about the rest.
function loadPools(defIds = new Set(require('./inventory.cjs').itemDefinitions.map((d) => d.id))) {
  const pools = {};
  for (const box of ALL) {
    const rows = Array.isArray(data.boxes?.[box]) ? data.boxes[box] : [];
    const seen = new Set();
    pools[box] = rows.filter((e) => {
      const key = e.itemId + ':' + e.count;
      const ok = defIds.has(e.itemId) && e.count > 0 && e.weight > 0 && !seen.has(key);
      if (!ok) console.warn(`squirrel: skipping entry ${e.itemId} in box ${box}`);
      else seen.add(key);
      return ok;
    });
    if (pools[box].length < CELLS) console.warn(`squirrel: box ${box} has fewer than ${CELLS} usable entries`);
  }
  return pools;
}

// Pick one index by weight.
function pickIndex(list, rnd) {
  const total = list.reduce((s, e) => s + e.weight, 0);
  let n = rnd() * total;
  for (let i = 0; i < list.length; i++) { n -= list[i].weight; if (n < 0) return i; }
  return list.length - 1;
}

const bag = (r) => (r.inventory?.slots || []).filter((it) => (it.slot || 0) >= 100);
const count = (r, id) => bag(r).reduce((n, it) => (it.id === id ? n + (it.count || 0) : n), 0);
function spend(r, id, n) {
  if (count(r, id) < n) return false;
  let left = n;
  for (const it of bag(r)) if (it.id === id && left > 0) { const t = Math.min(left, it.count || 0); it.count -= t; left -= t; }
  r.inventory.slots = r.inventory.slots.filter((it) => it.count > 0);
  return true;
}

module.exports = function createSquirrel({ send, save = () => {}, grant = () => false, onChange = () => {}, defs = () => {}, now = Date.now, pools: givenPools, random = Math.random }) {
  // The live table follows admin edits (server/src/config/store.cjs); a test may pass its own pools.
  let pools = givenPools || loadPools();
  if (!givenPools) require('../config/store.cjs').onChange('squirrel', () => { pools = loadPools(); });
  const notice = (ws, text) => send(ws, 112, (w) => w.u8(1).str(text));
  // r.squirrel = { pending: {box,awards,hit}|null, friend: {day,points,claimed[5]} }; day rolls over lazily.
  const today = () => new Date(now() + DAY_OFFSET_MS).toISOString().slice(0, 10);
  function state(r) {
    const old = r.squirrel;
    if (!old || typeof old !== 'object') r.squirrel = { pending: null, friend: null };
    else if (old.box !== undefined) r.squirrel = { pending: old, friend: null };
    const q = r.squirrel;
    const p = q.pending;
    q.pending = p && ALL.includes(p.box) && Array.isArray(p.awards) && p.awards.some((a) => a.pos === p.hit) ? p : null;
    const day = today();
    if (!q.friend || q.friend.day !== day) q.friend = { day, points: 0, claimed: TIERS.map(() => false) };
    return q;
  }
  const pending = (r) => state(r).pending;
  function friendInfo(ws) {
    const f = state(ws.role).friend;
    defs(ws, GOLD);
    send(ws, S_FRIEND, (w) => {
      w.i32(f.points).u8(TIERS.length);
      TIERS.forEach((t, i) => w.i16(f.points >= t && !f.claimed[i] ? 1 : 0));
    });
  }

  function writeAward(w, a) {
    w.i32(a.itemId).i32(a.pos).u8(0).i16(a.count).u8(a.hot ? 1 : 0).u8(0).u8(0).u8(0);
  }
  function panel(ws, st, resume) {
    defs(ws, [st.box, ...st.awards.map((a) => a.itemId)]);
    send(ws, S_PANEL, (w) => {
      w.u8(0).u8(resume ? 2 : 0).u8(st.awards.length);
      for (const a of st.awards) writeAward(w, a);
      writeAward(w, st.awards.find((a) => a.pos === st.hit));
      w.i32(st.box);
    });
  }
  function open(ws, box) {
    const r = ws.role;
    if (!ALL.includes(box)) return;
    const st = pending(r);
    if (st) { panel(ws, st, true); return; }
    const pool = pools[box] || [];
    if (pool.length < CELLS) { notice(ws, 'Bảo vật chưa sẵn sàng'); return; }
    if (!spend(r, box, 1)) { notice(ws, 'Không đủ Thông để tầm bảo'); return; }
    const left = pool.slice(), picked = [];
    while (picked.length < CELLS) picked.push(left.splice(pickIndex(left, random), 1)[0]);
    const cells = Array.from({ length: CELLS }, (_, i) => i + 1);
    for (let i = CELLS - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [cells[i], cells[j]] = [cells[j], cells[i]]; }
    const awards = picked.map((e, i) => ({ itemId: e.itemId, count: e.count, hot: !!e.hot, pos: cells[i] }));
    const q = state(r);
    q.pending = { box, awards, hit: awards[pickIndex(picked, random)].pos };
    if (POINTS[box]) q.friend.points = Math.min(TIERS.at(-1), q.friend.points + POINTS[box]);
    save();
    onChange(ws);
    panel(ws, q.pending, false);
    if (POINTS[box]) friendInfo(ws);
  }
  function receive(ws, box) {
    const r = ws.role, st = pending(r);
    if (!st || st.box !== box) return;
    const prize = st.awards.find((a) => a.pos === st.hit);
    // A chest prize is a random drop: its equipment rolls a colour (equip-quality.cjs, normal weights).
    const mint = d => equipQuality.roll(d, { random })?.state;
    if (!prize || !grant(r, prize.itemId, prize.count, undefined, mint)) { notice(ws, 'Túi đầy, hãy dọn chỗ rồi lĩnh bảo'); return; }
    state(r).pending = null;
    save();
    // Only S1303 after a receive: the client's S1302 clear() runs stopTimers(), which resets the panel's
    // `sent` flag, and onNext() then skips setLingjiang() — the panel would stay stuck on the old board
    // and the player would have to close and reopen it before the next exchange.
    send(ws, S_NEXT, (w) => w.i32(box));
    onChange(ws);
  }
  function claim(ws) {
    const f = state(ws.role).friend;
    const due = TIERS.map((t, i) => i).filter((i) => f.points >= TIERS[i] && !f.claimed[i]);
    if (!due.length) { notice(ws, 'Chưa có Thông vàng để nhận'); return; }
    defs(ws, GOLD);
    let full = false;
    for (const i of due) { if (grant(ws.role, GOLD[i], 1)) f.claimed[i] = true; else full = true; }
    save();
    if (full) notice(ws, 'Túi đầy, hãy dọn chỗ rồi nhận Thông vàng');
    friendInfo(ws);
    onChange(ws);
  }
  const unclaimed = (ws) => { const st = pending(ws.role); if (st) send(ws, S_UNCLAIMED, (w) => w.i32(st.box)); };

  function handle(ws, id, b) {
    if (!(id in sizes)) return false;
    if (b.length !== sizes[id]) throw Error(`squirrel ${id} length`);
    if (!ws.ready) return true;
    if (id === C_OPEN) open(ws, b.readInt32BE(0));
    else if (id === C_RECEIVE) receive(ws, b.readInt32BE(0));
    else if (id === C_CHECK) unclaimed(ws);
    else if (id === C_FRIEND) friendInfo(ws);
    else if (id === C_CLAIM) claim(ws);
    return true;
  }
  // Double-click on a Thông opens the panel; nothing is spent until "Hiện bảo vật".
  function use(ws, item) {
    if (!ALL.includes(item?.id)) return false;
    defs(ws, [item.id]);
    send(ws, GOLD.includes(item.id) ? S_GOLD_OPEN : S_USE, (w) => w.i32(item.id));
    return true;
  }
  return { handle, login: unclaimed, use, packets: { sizes } };
};
module.exports.packets = { sizes };
module.exports.loadPools = loadPools;
module.exports.BOXES = BOXES;
module.exports.GOLD = GOLD;

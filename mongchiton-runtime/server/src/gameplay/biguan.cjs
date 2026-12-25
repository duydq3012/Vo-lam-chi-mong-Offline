// Bế Quan (biguan / 闭关) — passive seclusion cultivation. Decoded from the original client,
// build 7c1bebf98598. It is NOT an enter/leave feature in this build: the character accrues
// cultivation reward (nhân vật kinh nghiệm + chân khí) over time up to a 12h cap, and the player
// claims it (x1, or x2 by spending one Bùa Bế Quan). Claiming resets the accumulator and the next
// seclusion "session" starts immediately — the client's own copy: "Máy chủ luôn tự mở đợt bế quan
// kế tiếp sau khi nhận thưởng." There is no movement/fight lock: nothing in the client gates the
// character while accruing (the "auto" toggle is server-side and shown locked).
//
// Wire layout (chunk-R36NKMCD opcode tables p/x/f, biguan store chunk-VBLOGMJZ `_`, dispatch in
// main.js). See docs/PROTOCOL-BE-QUAN.md.
//   C 740 Open   u8 system=4, i32 counter          -> request biguan state (shared with Mạch/Đan điền/Cảnh giới)
//   C 744 Biguan u8 op (1 Claim, 2 ClaimDouble)
//   S 756 BiguanState  i32 sec, i32 exp, i32 zhenqi
//   S 758 Result       u8 system=4, u8 op, u8 status, i32 expGained, i32 zhenqiGained
//   S 759 BiguanTip    (server push to flash the panel; not sent by this server)
// Balance with no captured value is LOCAL, in server/data/biguan-rules.json.
const rules = require("../../data/biguan-rules.json");
const itemBuffs = require("./item-buffs.cjs");

const SYSTEM = 4; // x.Biguan, the discriminator byte of the shared Open packet 740
const C_OPEN = 740; // p.Open
const C_ACT = 744; // p.Biguan
const S_STATE = 756; // f.BiguanState
const S_RESULT = 758; // f.Result (shared by the whole Mạch family)
const S_TIP = 759; // f.BiguanTip (unused here)
const OP = { Claim: 1, ClaimDouble: 2 }; // R36 export n (O)
const STATUS = { Fail: 0, OK: 1, Refused: 2 }; // R36 export i (M)

const MAX_SECONDS = Math.max(0, rules.maxSeconds | 0);
const DOUBLE_ITEM = rules.doubleItem | 0;
const DOUBLE_MULT = Math.max(1, rules.doubleMultiplier | 0);
const EXP_PER_HOUR = Math.max(0, rules.expPerHour | 0);
const ZHENQI_PER_HOUR = Math.max(0, rules.zhenqiPerHour | 0);

function init(r, now = Date.now()) {
  r.zhenqi ||= { now: 1000, max: 1000000 };
  r.biguan ||= { startAt: now };
  if (!Number.isFinite(r.biguan.startAt) || r.biguan.startAt > now) r.biguan.startAt = now;
  return r.biguan;
}

// Seconds accrued, capped at the client's 12h ceiling.
function seconds(r, now) {
  const b = init(r, now);
  return Math.min(MAX_SECONDS, Math.max(0, Math.floor((now - b.startAt) / 1000)));
}
const expFor = (sec) => Math.floor((sec * EXP_PER_HOUR) / 3600);
const zhenqiFor = (sec) => Math.floor((sec * ZHENQI_PER_HOUR) / 3600);

// Extra chân khí from a Chân Khí pill (item 1102, "trong vòng 1 giờ"): only the part of the accrual
// interval [from, to] (ms) that overlaps the pill's effect window earns the bonus factor, so a pill
// drunk right before claiming boosts at most its own hour, not the whole 12h. The window is
// [until - duration, until] of the effect the pill left on role.combat.effects.
function pillZhenqi(r, from, to) {
  let best = 0;
  for (const [id, rule] of Object.entries(itemBuffs.rules)) {
    if (!(rule.zhenqiMult > 1)) continue;
    const e = r.combat?.effects?.[id];
    if (!e || !Number.isFinite(e.until)) continue;
    const start = e.until - (Number(e.duration) || rule.duration);
    const lo = Math.max(from, start), hi = Math.min(to, e.until);
    if (hi <= lo) continue;
    // Strongest pill wins, as in item-buffs.cjs: pills of the same kind never stack.
    best = Math.max(best, zhenqiFor(Math.floor((hi - lo) / 1000)) * (rule.zhenqiMult - 1));
  }
  return best;
}

// Bag slots only (slot >= 100); worn gear sits below 100 (inventory.cjs / dugu.cjs).
const bag = (r) => (r.inventory?.slots || []).filter((it) => (it.slot || 0) >= 100);
const countItem = (r, id) =>
  bag(r).reduce((n, it) => (it.id === id ? n + (it.count || 0) : n), 0);
function spendItem(r, id, n) {
  if (countItem(r, id) < n) return false;
  let left = n;
  for (const it of bag(r))
    if (it.id === id && left > 0) {
      const take = Math.min(left, it.count || 0);
      it.count -= take;
      left -= take;
    }
  if (r.inventory) r.inventory.slots = r.inventory.slots.filter((it) => it.count > 0);
  return true;
}

module.exports = function createBiguan({
  send,
  save,
  reward, // progression.reward(role, exp, copper) -> levels gained
  onChange = () => {}, // sheet + self + inventory snapshot
  onZhenqi = () => {}, // meridian.qi(ws), the chân khí packet (751)
  now = Date.now,
}) {
  const notice = (ws, text) => send(ws, 112, (w) => w.u8(1).str(text));

  function state(ws) {
    const r = ws.role,
      t = now(),
      sec = seconds(r, t);
    send(ws, S_STATE, (w) => w.i32(sec).i32(expFor(sec)).i32(zhenqiFor(sec)));
  }
  function result(ws, op, status, exp = 0, zhenqi = 0) {
    send(ws, S_RESULT, (w) =>
      w.u8(SYSTEM).u8(op).u8(status).i32(exp).i32(zhenqi),
    );
  }

  function claim(ws, op) {
    const r = ws.role,
      t = now(),
      sec = seconds(r, t);
    const base = { exp: expFor(sec), zhenqi: zhenqiFor(sec) };
    if (base.exp <= 0 && base.zhenqi <= 0) {
      // Nothing to claim; the client disables the button but refuse defensively.
      result(ws, op, STATUS.Refused);
      state(ws);
      return;
    }
    const mult = op === OP.ClaimDouble ? DOUBLE_MULT : 1;
    if (op === OP.ClaimDouble) {
      if (!spendItem(r, DOUBLE_ITEM, 1)) {
        notice(ws, "Trong túi không có Bùa Bế Quan.");
        result(ws, op, STATUS.Refused);
        state(ws);
        return;
      }
    }
    // The accrual interval: it stops growing at the 12h cap, so it ends at startAt + sec.
    const from = r.biguan.startAt,
      to = from + sec * 1000;
    const exp = base.exp * mult,
      zhenqi = (base.zhenqi + pillZhenqi(r, from, to)) * mult;
    // Cultivation reward goes through the existing paths: exp via progression.reward (handles
    // leveling), chân khí into r.zhenqi.now the way meridian/weapon spend and refill it.
    if (exp > 0) reward(r, exp, 0, 'afk');
    if (zhenqi > 0)
      r.zhenqi.now = Math.min(r.zhenqi.max, (r.zhenqi.now || 0) + zhenqi);
    // Reset the accumulator: the next seclusion session starts now.
    r.biguan.startAt = t;
    result(ws, op, STATUS.OK, exp, zhenqi);
    save();
    state(ws);
    onZhenqi(ws);
    onChange(ws);
  }

  function handle(ws, id, b) {
    if (id === C_OPEN) {
      if (b.length !== 5) throw Error("biguan open length");
      if (b[0] !== SYSTEM) return false; // belongs to Mạch/Đan điền/Cảnh giới
      if (!ws.ready) return true;
      init(ws.role, now());
      state(ws);
      return true;
    }
    if (id !== C_ACT) return false;
    if (b.length !== 1) throw Error("biguan action length");
    if (!ws.ready) return true;
    init(ws.role, now());
    const op = b[0];
    if (op === OP.Claim || op === OP.ClaimDouble) claim(ws, op);
    else {
      result(ws, op, STATUS.Refused);
      state(ws);
    }
    return true;
  }

  return {
    init,
    handle,
    state,
    seconds,
    // Request-driven like dck/gl18: nothing is pushed unasked, so a role that never opens the panel
    // stays dormant. Exposed for the admin refresh / tests, but not wired into app.cjs's login push.
    login: (ws) => state(ws),
    // Trợ Chiến "tự nhận thưởng Bế Quan": claim once the 12h cap is reached, so nothing accrues in vain.
    full: (r) => seconds(r, now()) >= MAX_SECONDS && MAX_SECONDS > 0,
    hasDouble: (r) => countItem(r, DOUBLE_ITEM) > 0,
  };
};
module.exports.init = init;
module.exports.seconds = seconds;
module.exports.packets = {
  SYSTEM,
  C_OPEN,
  C_ACT,
  S_STATE,
  S_RESULT,
  S_TIP,
  OP,
  STATUS,
  MAX_SECONDS,
  DOUBLE_ITEM,
  DOUBLE_MULT,
  EXP_PER_HOUR,
  ZHENQI_PER_HOUR,
  sizes: { [C_OPEN]: 5, [C_ACT]: 1 },
};

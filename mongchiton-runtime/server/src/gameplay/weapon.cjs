// Binh khí: Ám khí (780), Cung + tên (784), Ống Tiêu (788).
// Opcodes come from the store methods in main.js; body layouts from the reader functions in
// chunk-X7RXBXQZ (xe/be/ve/Te/ke/ye/Oe/Be/Ae/Se/Ie/_e/Nt/Et), build 7c1bebf98598.
// Balance rows are read from resolved-data/client-data/weapon.json, never invented.
// See docs/PROTOCOL-BINH-KHI.md for the recovered wire format and the local-formula notes.
const table = require('../../../resolved-data/client-data/weapon.json');
const ledger = require('../monitoring/economy.cjs');
const props = table.props;
const HIDDEN = new Map(table.hidden.map((row) => [row.id, row]));
const BOW = new Map(table.bow.map((row) => [row.id, row]));
const XIAO = new Map(table.dongxiao.map((row) => [row.id, row]));
const ARROWS = new Map(table.arrows.map((row) => [row.id, row]));
const BOW_SKILLS = new Map(table.bowSkills.map((row) => [row.id, row]));

// Object.freeze({hiddenStone:0x2391,advanced:0x2452,godTendon:0x24b1,xiaoStone:0x23b5}) in chunk-X7RXBXQZ.
const ITEM = Object.freeze({ hiddenStone: 9105, advanced: 9298, godTendon: 9393, xiaoStone: 9141 });
// se = {anqi:0xe,bow:0x3c} in chunk-X7RXBXQZ; the flute reads props.xiaoLevel (68).
const NEED_LEVEL = Object.freeze({ hidden: 14, bow: 60, xiao: props.xiaoLevel || 68 });
// The original hands the first ám khí and the first bow out through Trưởng Lão's side quests (the
// panel's anqiTip / bowTip: "Hoàn thành nhiệm vụ phụ tuyến cấp 14 / cấp 60 ..."): quest 508
// "Sát thủ bóng tối" (level 14) and quest 509 "Thần Tiễn Xạ Nhật" (level 60) of the publisher
// catalog, both with rewards:[] because the reward is the weapon itself.
const QUEST = Object.freeze({ hidden: 508, bow: 509 });
// jt/Tn = 7 in the client: below step 7 "Nguyên liệu cao cấp" substitutes for the upgrade material.
const BOW_PURE_STEP = 7;
// The client's auto-upgrade loop re-sends 500 ms after a result ($t = 0x1f4 in chunk-X7RXBXQZ), so the
// throttle has to stay under that.
const ACTION_MS = 400;
// The client's own translation of the original server's refusal ('很抱歉，只有14级以上玩家才可以获得暗器',
// chunk-TSEFZ7XH string 0x32c), the only ám khí refusal text the client carries.
const HIDDEN_TOO_LOW = 'Người chơi cấp 14 trở lên mới có thể nhận được Ám Khí';
// The client's attrOk: "Ám khí đã kích hoạt thành công thuộc tính tấn công ẩn +1000". The +1000 is
// added to the character attack the proc damage is computed from.
const HIDDEN_ATTR_ATK = 1000;
// Bia Thần Kỳ (9107): "Khi nâng cấp ám khí tầng 3 trở lên, chỉ cần 1 [Bia Thần Kỳ] là có thể thay thế
// rất nhiều Bia thường" (captured item text). LOCAL reading: one piece replaces the whole Bia cost of
// one attempt from grade 3 up, spent only when Bia Ám Khí + Nguyên liệu cao cấp are short. The client
// panel counts only upGoodsId + 9298 when it colours the cost, so it still shows red in that case.
const BIA_THAN_KY = 9107, BIA_THAN_KY_GRADE = 3;
// Đá Mở Khóa Ám Khí (9654): "Người chơi có ám khí đạt cấp 7 (Khổng Tước Linh) có thể dùng [Đá Mở Khóa
// Ám Khí] kích hoạt Khổng Tước Linh, tăng thuộc tính Cuồng Phong!" (captured item text). The size of
// "Cuồng Phong" was never captured: LOCAL +10% ám khí damage.
const UNSEAL_ITEM = 9654, UNSEAL_GRADE = 7, UNSEAL_SCALE = 1.1;
// Luck, as the upgrade window draws it: luckBar.set(min(luck, upMaxCnt*5), upMaxCnt*5). INFERRED
// count-based reading (no capture of the original server): every failed attempt adds 5 luck, so the bar
// counts failures; no attempt succeeds before upMinCnt failures, the one after upMaxCnt failures (a full
// bar) always does, and the ones in between roll upRate / 10000. The bow page says the same of its own
// bar ("May mắn đạt 2500 sẽ thành công"). Luck is kept across sessions (the window's luckKept text).
const HIDDEN_LUCK_STEP = 5;
// Original server notices for ám khí. The Mộng Chí Tôn client carries none of them (only the level
// refusal above and its own upOk/attrOk), so they come from the closest original source, Võ Lâm Chi
// Mệnh's notice table (resolved-data/volamcm-licensed/raw/bdb3a6e6/assets/notice-table.json, id in
// brackets).
const HIDDEN_NOTICE = Object.freeze({
  top: 'Ám khí đã đạt cấp cao nhất không thể nâng cấp', // [62]
  trainFull: 'Độ luyện đã đạt tối đa không thể tăng tốc', // [63]
  trained: (name, points, stones) => `Tiến độ luyện ám khí [${name}] đã tăng ${points} điểm, tiêu hao ${stones} Đá Ám khí`, // [65]
  copper: 'Đồng của bạn không đủ', // [66]
  zhenqi: 'Chân Khí của bạn không đủ', // [67]
  item: (name) => `Số lượng [${name}] của bạn không đủ`, // [68]
  acquired: (who, name) => `[${who}] đã tu luyện ám khí thành công, sử dụng được [${name}]`, // [70]
  failed: 'Thất bại nhưng điểm may mắn nâng cấp tăng, tỷ lệ thành công cũng tăng', // [71]
  notFull: 'Ám khí chưa luyện đến giới hạn, không thể nâng cấp', // [72]
  bottleneck: 'Ám khí đã đạt giới hạn, hãy mở giao diện ám khí lên nâng cấp!', // [170]
  levelUp: 'Cấp luyện của ám khí đã tăng, uy lực sẽ mạnh hơn.', // [171]
});
// Bow notices. notArrow is the client's own (chunk-X7RXBXQZ notArrow, also notice-table [1747]); the
// rest come from the same notice table, id in brackets. The client prints its own upOk ("Thăng cấp cung
// tiễn thành công!") for an upgrade's status 1, so the server sends no success notice for it.
const BOW_NOTICE = Object.freeze({
  none: 'Bạn không có cung tiễn', // [1739]
  top: 'Cung này đã đạt cấp cao nhất', // [1742]
  notArrow: 'Vật phẩm này không phải cung tiễn', // client notArrow, [1747]
  bagFull: 'Thêm vật phẩm thất bại. Hãy kiểm tra túi.', // [1738]
  noBowBook: 'Bạn không có Cung, không thể dùng bí kíp tiễn thuật', // [1463]
  bookKnown: 'Tiễn thuật này đã mở rộng, không thể mở rộng tiếp', // [1465]
  bookOk: 'Mở rộng tiễn thuật thành công, bỏ cung tiễn vào có thể bắn tiễn', // [1466]
  bowTooLow: 'Cấp Cung Tiễn quá thấp không thể học tiễn thuật này, hãy tăng cấp trước', // [3785]
  received: (name) => `Bạn nhận được ${name}`, // [1746]
});
// Ám khí status effects (weapon.json buffs 5001-5006: name, icon and text are captured; the client says
// "thời gian duy trì tương đối dài" and "tỉ lệ mất máu liên quan đến lực tấn công" but gives no
// numbers). Durations, the slow factors (applied in gameplay.movementSpeed / combat/timing.cjs) and the
// damage-over-time share of the proc damage per second are LOCAL constants.
const HIDDEN_BUFF_RULES = Object.freeze({
  5001: { duration: 4000 }, // Ám Khí Trì: movement x0.7
  5002: { duration: 4000 }, // Ám Khí Ma Mộc: attack speed / 1.3
  5003: { duration: 5000, dot: 0.05 },
  5004: { duration: 5000, dot: 0.07 },
  5005: { duration: 5000, dot: 0.09 },
  5006: { duration: 5000, dot: 0.11 },
});
const HIDDEN_BUFFS = new Map(table.buffs.map((row) => [row.id, row]));
// How often the panel state is re-sent while firing only moves the progress counter.
const HIDDEN_STATE_MS = 2000;
// Item ids packet 794 reports counts for, so the panel can grey out costs it cannot pay.
const BAG_IDS = [
  ...new Set([
    1201, 1227, 9104, 9105, 9107, 9141, 9142, 9298, 9393, 9654,
    ...table.hidden.map((row) => row.upGoodsId),
    ...table.bow.map((row) => row.goodsId),
    ...table.dongxiao.map((row) => row.goodsId),
    ...table.arrows.map((row) => row.id),
    ...table.bowSkills.map((row) => row.id),
  ]),
].filter((id) => id > 0);

function init(r) {
  r.weapon ||= {};
  const s = r.weapon;
  // Ám khí comes from quest 508, the first bow from quest 509 (questDone), the flute from its own
  // items: id 0 means "not owned". kills / pvpKills feed achievements childKind 61 / 62.
  s.hidden ||= { id: 0, progress: 0, luck: 0, use: false, attr: false, unsealed: false };
  s.hidden.kills ||= 0;
  s.hidden.pvpKills ||= 0;
  s.bow ||= { id: 0, use: false, visible: true, lucky: 0, books: [], slots: [] };
  s.xiao ||= { id: 0, progress: 0, luck: 0, use: false, visible: true };
  for (const part of [s.hidden, s.bow, s.xiao]) part.nextActionAt ??= 0;
  s.hidden.progress ||= 0;
  s.hidden.luck ||= 0;
  s.xiao.progress ||= 0;
  s.xiao.luck ||= 0;
  s.bow.lucky ||= 0;
  s.bow.books = (s.bow.books || []).filter((id) => BOW_SKILLS.has(id));
  s.bow.slots = (s.bow.slots || []).slice(0, 2).map((slot) => ({
    item: ARROWS.has(slot?.item) ? slot.item : 0,
    count: ARROWS.has(slot?.item) ? Math.max(0, slot.count | 0) : 0,
  }));
  while (s.bow.slots.length < 2) s.bow.slots.push({ item: 0, count: 0 });
  if (!HIDDEN.has(s.hidden.id)) s.hidden.id = 0;
  normaliseHidden(s);
  if (!BOW.has(s.bow.id)) s.bow.id = 0;
  if (!XIAO.has(s.xiao.id)) s.xiao.id = 0;
  return s;
}

function itemName(id) {
  return (
    require('./inventory.cjs').itemDefinitions.find((d) => d.id === id)?.name ||
    table.items.find((it) => it.id === id)?.name ||
    'nguyên liệu'
  );
}

// What pay() would refuse, or null: { why: 'copper' | 'zhenqi' | 'item', id, text }. `text` is the
// original notice [66] / [67] / [68] (HIDDEN_NOTICE), shown by all three pages.
function shortOf(r, copper, zhenqi, needs) {
  if ((r.copper || 0) < copper) return { why: 'copper', id: 0, text: HIDDEN_NOTICE.copper };
  if (zhenqi > 0 && r.zhenqi && r.zhenqi.now < zhenqi)
    return { why: 'zhenqi', id: 0, text: HIDDEN_NOTICE.zhenqi };
  for (const [ids, count] of needs)
    if (ids.reduce((n, id) => n + bagCount(r, id), 0) < count)
      return { why: 'item', id: ids[0], text: HIDDEN_NOTICE.item(itemName(ids[0])) };
  return null;
}

// Follows mount-growth.pay: bag slots only (slot >= 100), all-or-nothing, empty stacks compacted.
// `needs` entries are [acceptedItemIds, count]; the client counts the upgrade material plus
// "Nguyên liệu cao cấp" together, so each need can be met from more than one id. Returns null when
// paid, else the shortOf() record (its `text` is what the bow and flute pages show).
function pay(r, copper, zhenqi, needs) {
  const short = shortOf(r, copper, zhenqi, needs);
  if (short) return short;
  const bag = r.inventory?.slots || [];
  r.copper -= copper;
  ledger.sink(r, 'upgrade', copper);
  if (zhenqi > 0 && r.zhenqi) r.zhenqi.now -= zhenqi;
  for (const [ids, count] of needs) {
    let left = count;
    for (const id of ids)
      for (const it of bag)
        if (left > 0 && it.slot >= 100 && it.id === id) {
          const used = Math.min(left, it.count);
          it.count -= used;
          left -= used;
        }
  }
  if (r.inventory) r.inventory.slots = bag.filter((it) => it.count > 0);
  return null;
}

function bagCount(r, id) {
  return (r.inventory?.slots || [])
    .filter((it) => it.slot >= 100 && it.id === id)
    .reduce((n, it) => n + it.count, 0);
}

// Bow and flute luck. The captured rows give the numbers but not the formula, so this is a local
// reading of them, documented in docs/PROTOCOL-BINH-KHI.md: luck is a straight bonus to the
// per-ten-thousand success rate, grows on every failed attempt and is kept until the upgrade lands.
//   Cung     rate rate      gain upMin      cap upMax
//   Ống Tiêu rate realRate  gain minLucky   cap maxLucky      (successRate * 100 is only displayed)
// Ám khí follows its own luck bar instead, see HIDDEN_LUCK_STEP and hiddenRoll.
const luckRules = {
  bow: (row) => ({ rate: row.rate, gain: row.upMin, cap: row.upMax }),
  xiao: (row) => ({ rate: row.realRate, gain: row.minLucky, cap: row.maxLucky }),
};
const chanceOf = (rule, luck) => Math.min(10000, rule.rate + Math.min(luck, rule.cap));
const nextLuck = (rule, luck) => Math.min(rule.cap, luck + Math.max(1, rule.gain));

// One ám khí upgrade attempt under the count-based luck reading (HIDDEN_LUCK_STEP).
function hiddenRoll(row, luck, random) {
  const failures = Math.floor((luck || 0) / HIDDEN_LUCK_STEP);
  if (failures < row.upMinCnt) return false;
  if (failures >= row.upMaxCnt) return true;
  return random() * 10000 < row.upRate;
}

const hiddenRow = (s) => HIDDEN.get(s.hidden.id) || null;
const bowRow = (s) => BOW.get(s.bow.id) || null;
const xiaoRow = (s) => XIAO.get(s.xiao.id) || null;
// The ám khí table is 7 grades × 4 rows (the name changes with the grade; the client's hiddenGrades
// keeps the first row of each name). Training walks the rows of one grade; the grade's last row is
// the bottleneck the "Nâng cấp" window breaks through.
const gradeLast = (row) =>
  row ? table.hidden.reduce((last, v) => (v.grade === row.grade ? Math.max(last, v.id) : last), row.id) : 0;
// The client's hiddenNext (chunk-X7RXBXQZ class Bt): the FIRST row of grade + 1, not id + 1.
const firstOfGrade = (grade) => table.hidden.find((v) => v.grade === grade) || null;
const hiddenNextRow = (row) => (row ? firstOfGrade(row.grade + 1) : null);
const hiddenNext = (s) => hiddenNextRow(hiddenRow(s));
// S781 needUpgrade: the grade's last row is fully trained and a next grade exists.
const hiddenNeedsUpgrade = (s) => {
  const row = hiddenRow(s);
  return !!row && row.id === gradeLast(row) && s.hidden.progress >= row.mastery && !!hiddenNextRow(row);
};
const hiddenFull = (s) => {
  const row = hiddenRow(s);
  return !!row && row.id === gradeLast(row) && s.hidden.progress >= row.mastery;
};
// Training points left until the grade's bottleneck.
function hiddenRoom(s) {
  const row = hiddenRow(s);
  if (!row) return 0;
  let room = Math.max(0, row.mastery - s.hidden.progress);
  for (let id = row.id + 1; id <= gradeLast(row); id++) room += HIDDEN.get(id)?.mastery || 0;
  return room;
}
// Adds training points with carry-over: a filled row moves on to the next row of the same grade with
// the rest; at the grade's last row the progress stops at mastery (the bottleneck).
function addHiddenProgress(s, points) {
  let row = hiddenRow(s);
  const out = { added: 0, levelUp: false, full: false };
  if (!row) return out;
  const last = gradeLast(row);
  let left = Math.max(0, points | 0);
  for (;;) {
    if (s.hidden.progress >= row.mastery && row.id < last) {
      s.hidden.progress -= row.mastery;
      s.hidden.id = row.id + 1;
      row = HIDDEN.get(s.hidden.id);
      out.levelUp = true;
      continue;
    }
    const room = row.mastery - s.hidden.progress;
    if (left <= 0 || room <= 0) break;
    const step = Math.min(room, left);
    s.hidden.progress += step;
    left -= step;
    out.added += step;
  }
  out.full = row.id === last && s.hidden.progress >= row.mastery;
  return out;
}
// Older saves: progress clamped to the row's mastery, a filled non-last row carried forward.
function normaliseHidden(s) {
  const row = hiddenRow(s);
  if (!row) {
    s.hidden.progress = 0;
    return;
  }
  s.hidden.progress = Math.max(0, Math.min(row.mastery, s.hidden.progress | 0));
  s.hidden.luck = Math.max(0, s.hidden.luck | 0);
  addHiddenProgress(s, 0);
}
const xiaoFull = (s) => {
  const row = xiaoRow(s);
  return !!row && s.xiao.progress >= row.mastery;
};
const xiaoNext = (s) => {
  const row = xiaoRow(s);
  return row && row.realRate > 0 ? XIAO.get(row.id + 1) || null : null;
};
const bowNext = (s) => {
  const row = bowRow(s);
  return row && row.rate > 0 ? BOW.get(row.id + 1) || null : null;
};

// The proc damage the panel promises: At(atk, coef) = Math.round(atk * coef / 0x2710) in
// chunk-X7RXBXQZ, "N% lực tấn công của nhân vật" with N = coef / 100.
const hiddenDamage = (atk, coef) => Math.round((atk * coef) / 10000);

// Pure grant, shared with the admin panel. A first ám khí starts in use: the page says it fires on
// its own ("Ám khí sẽ tự động thi triển.").
function grantPart(r, kind, id) {
  const s = init(r);
  const rows = { hidden: HIDDEN, bow: BOW, xiao: XIAO }[kind];
  if (!rows || !rows.has(id)) return false;
  const first = !s[kind].id;
  s[kind].id = id;
  if (kind === 'bow') s.bow.lucky = 0;
  else {
    s[kind].progress = 0;
    s[kind].luck = 0;
  }
  if (kind === 'hidden' && first) s.hidden.use = true;
  return true;
}
// The reward of quest 508 (ám khí) / 509 (bow), given once. A weapon the character already owns (the
// older level-14/60 grant, an admin grant) is kept as it is. questDone marks it handled, so an admin who
// later removes the weapon is not overruled at the next login.
function questReward(r, kind) {
  const part = init(r)[kind];
  if (part.questDone) return false;
  part.questDone = true;
  if (part.id) return false;
  return grantPart(r, kind, 1);
}
// One ám khí status effect for effects.apply (HIDDEN_BUFF_RULES); dps is per second, from the shot.
function buffSpec(id, damage, sourceId) {
  const def = HIDDEN_BUFFS.get(id),
    rule = HIDDEN_BUFF_RULES[id];
  if (!def || !rule) return null;
  const spec = { id, icon: def.icon, name: def.name, desc: def.des, duration: rule.duration, status: 0, sourceId, anqi: true };
  if (rule.dot) Object.assign(spec, { tickMs: 1000, dps: Math.max(1, Math.round(damage * rule.dot)), anqiDot: true });
  return spec;
}

function bonuses(r) {
  const s = init(r);
  const out = { atk: 0, def: 0, hp: 0, mp: 0, sp: 0, crit: 0, attackSpeed: 0, atkScale: 0, defScale: 0 };
  const bow = bowRow(s);
  if (s.bow.use && bow) {
    out.atk += bow.atk;
    out.def += bow.def;
    out.hp += bow.hp;
    out.crit += bow.crit;
    out.attackSpeed += bow.atkSpeed;
    out.atkScale += bow.atkScale;
    out.defScale += bow.defScale;
  }
  const xiao = xiaoRow(s);
  if (s.xiao.use && xiao) {
    out.atk += xiao.atk;
    out.def += xiao.def;
    out.hp += xiao.hp;
    out.mp += xiao.mp;
    out.sp += xiao.sp;
  }
  return out;
}

module.exports = function createWeapon({
  send,
  save,
  onChange = () => {},
  inventory,
  world,
  roleById,
  // The inspected character's stats, for S783's atk (the inspect page renders At(atk, coef)).
  statsOf = () => ({ atk: 0 }),
  random = Math.random,
  now = Date.now,
}) {
  const notice = (ws, text) => send(ws, 112, (w) => w.u8(1).str(text));

  function features(ws) {
    send(ws, 795, (w) => w.u8(1).u8(1).u8(1));
  }
  function bag(ws) {
    send(ws, 794, (w) => {
      w.u8(BAG_IDS.length);
      for (const id of BAG_IDS) w.i32(id).i32(bagCount(ws.role, id));
    });
  }
  // S781/S783 level and levelMax. The page draws "Cấp luyện: level/levelMax" and enables "Nâng cấp"
  // only when level === levelMax, progress === mastery and level < data.hidden.length (28); the
  // upgrade window itself then needs needUpgrade and hiddenNext (chunk-X7RXBXQZ nt.renderLevel / et).
  // That guard only makes sense with level = the row id and levelMax = the last row id of the grade
  // (INFERRED: the train window labels the same pair "Độ luyện", and no capture exists).
  const levelPair = (s, row) => (row ? [row.id, gradeLast(row)] : [0, 0]);
  function hiddenState(ws) {
    const s = init(ws.role),
      row = hiddenRow(s),
      [level, levelMax] = levelPair(s, row);
    ws.hiddenStateAt = now();
    send(ws, 781, (w) =>
      w
        .u8(row ? 1 : 0)
        .i32(s.hidden.id)
        .i32(s.hidden.progress)
        .i32(level)
        .i32(levelMax)
        .i32(s.hidden.luck)
        .u8(s.hidden.use ? 1 : 0)
        .u8(s.hidden.attr ? 1 : 0)
        .u8(s.hidden.unsealed ? 1 : 0)
        .u8(0) // nowKf: no khí công state for ám khí on this server
        .i32(row ? row.skillId : 0)
        .u8(hiddenNeedsUpgrade(s) ? 1 : 0),
    );
  }
  function hiddenResult(ws, op, status, next = 0, value = 0) {
    send(ws, 782, (w) => w.u8(op).u8(status).u8(next).i32(value));
  }
  function bowState(ws) {
    const s = init(ws.role);
    send(ws, 785, (w) => {
      w.i32(s.bow.id)
        .u8(s.bow.use ? 1 : 0)
        .u8(s.bow.visible ? 1 : 0)
        .i32(s.bow.lucky)
        .u8(s.bow.books.length);
      for (const id of s.bow.books) w.i32(id);
      for (const slot of s.bow.slots) w.i32(slot.item).i32(slot.count);
    });
  }
  function bowResult(ws, op, status, value = 0) {
    send(ws, 786, (w) => w.u8(op).u8(status).i32(value));
  }
  function xiaoState(ws) {
    const s = init(ws.role),
      row = xiaoRow(s);
    send(ws, 789, (w) =>
      w
        .u8(s.xiao.id)
        .i32(s.xiao.progress)
        .i32(s.xiao.luck)
        .u8(s.xiao.use ? 1 : 0)
        .u8(s.xiao.visible ? 1 : 0)
        // 0 none, 1 đang tu luyện, 2 độ luyện đã đầy (the panel only opens the upgrade window on 2)
        .u8(!row ? 0 : xiaoFull(s) ? 2 : 1)
        .u8(xiaoNext(s) ? 2 : 0),
    );
  }
  function xiaoResult(ws, op, status, value = 0) {
    send(ws, 790, (w) => w.u8(op).u8(status).i32(value));
  }
  function hiddenView(ws, role) {
    const s = init(role),
      row = hiddenRow(s),
      [level, levelMax] = levelPair(s, row);
    let atk = 0;
    try {
      atk = Math.max(0, Math.floor(statsOf(role)?.atk || 0));
    } catch {
      atk = 0;
    }
    send(ws, 783, (w) =>
      w
        .u32(role.id)
        .str(role.name || '')
        .i32(s.hidden.id)
        .i32(s.hidden.progress)
        .i32(level)
        .i32(levelMax)
        .u8(s.hidden.use ? 1 : 0)
        .u8(s.hidden.attr ? 1 : 0)
        .u8(s.hidden.unsealed ? 1 : 0)
        // The inspected character's attack: the page shows At(atk, coef) like the owner's own page.
        .i32(atk),
    );
  }
  function bowView(ws, role) {
    const s = init(role);
    send(ws, 787, (w) => {
      w.u32(role.id)
        .str(role.name || '')
        .i32(s.bow.id)
        .u8(s.bow.use ? 1 : 0)
        .u8(s.bow.books.length);
      for (const id of s.bow.books) w.i32(id);
      for (const slot of s.bow.slots) w.i32(slot.item).i32(slot.count);
    });
  }
  function xiaoView(ws, role) {
    const s = init(role);
    send(ws, 791, (w) =>
      w
        .u32(role.id)
        .str(role.name || '')
        .u8(s.xiao.id)
        .i32(s.xiao.progress)
        .u8(s.xiao.use ? 1 : 0),
    );
  }

  function changed(ws) {
    save();
    bag(ws);
    inventory?.snapshot(ws);
    onChange(ws);
  }
  function throttled(part) {
    if (now() < part.nextActionAt) return true;
    part.nextActionAt = now() + ACTION_MS;
    return false;
  }
  function levelOk(ws, kind) {
    return (ws.role.level || 1) >= NEED_LEVEL[kind];
  }
  // The flute's refusal is the client's own xiaoLow (chunk-X7RXBXQZ); the bow has no such text.
  const tooLow = (kind) =>
    kind === 'xiao'
      ? 'Cấp ngài chưa đủ ' + NEED_LEVEL.xiao + ', không thể dùng chức năng này'
      : 'Cần đạt cấp ' + NEED_LEVEL[kind] + ' mới dùng được tính năng này.';

  // --- Ám khí ------------------------------------------------------------------- 780
  // Payment of one upgrade attempt: copper, chân khí and upGoodsCount of the row's material, which
  // "Nguyên liệu cao cấp" (9298) may stand in for (the panel counts the two together). From grade 3 up
  // one Bia Thần Kỳ replaces the material when the two are short (LOCAL reading of its item text).
  function hiddenCost(r, row) {
    const needs = row.upGoodsId ? [[[row.upGoodsId, ITEM.advanced], row.upGoodsCount]] : [];
    const short = shortOf(r, row.upCopper, row.upZhenqi, needs);
    if (short?.why === 'item' && row.grade >= BIA_THAN_KY_GRADE && bagCount(r, BIA_THAN_KY) >= 1)
      return { needs: [[[BIA_THAN_KY], 1]], short: null };
    return { needs, short };
  }
  // Body sizes of C780 per op (the store writers in main.js): a wrong size closes the socket even
  // when the op would be refused anyway.
  const HIDDEN_LENGTH = { 2: 2, 3: 2, 4: 2, 5: 1, 6: 1, 7: 5 };
  function hidden(ws, b) {
    const s = init(ws.role),
      op = b[0];
    if (HIDDEN_LENGTH[op] && b.length !== HIDDEN_LENGTH[op]) throw Error('weapon hidden length');
    if (op === 1) {
      bag(ws);
      hiddenState(ws);
      return true;
    }
    if (op === 7) {
      if (b.length !== 5) throw Error('weapon hidden view length');
      const role = roleById?.(b.readInt32BE(1));
      if (role) hiddenView(ws, role);
      return true;
    }
    // Refusals with an original text show it; the rest only get S782 status 2 (the client prints
    // nothing for it) rather than an invented message.
    const refuse = (text, value = 0) => {
      if (text) notice(ws, text);
      hiddenResult(ws, op, 2, 0, value);
      hiddenState(ws);
      return true;
    };
    // The page's GM-only "Thử nghiệm" button (shown only when env.gm). This server has no GM session
    // on the game socket, so it is refused; the admin panel grants ám khí instead.
    if (op === 100) return refuse(null);
    if (!levelOk(ws, 'hidden')) return refuse(HIDDEN_TOO_LOW);
    const row = hiddenRow(s);
    if (!row) return refuse(null);
    if (op === 2) {
      if (b.length !== 2) throw Error('weapon hidden use length');
      s.hidden.use = b[1] === 1;
      hiddenResult(ws, op, 1, 0, s.hidden.use ? 1 : 0);
      hiddenState(ws);
      changed(ws);
      return true;
    }
    if (op === 5) {
      // One-way activation of the hidden attack (+1000, the client's attrOk). No button of this
      // client build sends it and its original condition was not captured.
      if (b.length !== 1) throw Error('weapon hidden attr length');
      if (s.hidden.attr) return refuse(null, 1);
      s.hidden.attr = true;
      hiddenResult(ws, op, 1, 0, 1);
      hiddenState(ws);
      changed(ws);
      return true;
    }
    if (op === 6) {
      // Đá Mở Khóa Ám Khí: only a grade-7 (Khổng Tước Linh) ám khí can be unsealed.
      if (b.length !== 1) throw Error('weapon hidden unseal length');
      if (s.hidden.unsealed || row.grade < UNSEAL_GRADE) return refuse(null);
      if (throttled(s.hidden)) return refuse(null);
      const err = pay(ws.role, 0, 0, [[[UNSEAL_ITEM], 1]]);
      if (err) return refuse(err.text);
      s.hidden.unsealed = true;
      hiddenResult(ws, op, 1, 0, 1);
      hiddenState(ws);
      changed(ws);
      return true;
    }
    if (op === 3) {
      // The train window's "Tăng tốc" sends 1 (one Đá Ám Khí, +50 độ luyện, its trainHint) and "Dùng
      // tất cả" sends 2 (as many as the grade's bottleneck still takes). Progress carries over from a
      // filled row to the next row of the same grade.
      if (b.length !== 2) throw Error('weapon hidden train length');
      const room = hiddenRoom(s);
      if (room <= 0) return refuse(HIDDEN_NOTICE.trainFull);
      if (throttled(s.hidden)) return refuse(null);
      const stock = bagCount(ws.role, ITEM.hiddenStone);
      const need = Math.ceil(room / props.xiaoStonePoints);
      const count = Math.min(b[1] === 2 ? stock : 1, need);
      if (count < 1 || stock < count) return refuse(HIDDEN_NOTICE.item(itemName(ITEM.hiddenStone)));
      const err = pay(ws.role, 0, 0, [[[ITEM.hiddenStone], count]]);
      if (err) return refuse(err.text);
      const name = row.name;
      const step = addHiddenProgress(s, count * props.xiaoStonePoints);
      hiddenResult(ws, op, 1, 0, s.hidden.progress);
      notice(ws, HIDDEN_NOTICE.trained(name, step.added, count));
      hiddenState(ws);
      changed(ws);
      return true;
    }
    if (op !== 4) return refuse(null);
    if (b.length !== 2) throw Error('weapon hidden upgrade length');
    const next = hiddenNext(s);
    if (!next) return refuse(HIDDEN_NOTICE.top);
    if (!hiddenNeedsUpgrade(s)) return refuse(HIDDEN_NOTICE.notFull);
    if (throttled(s.hidden)) return refuse(null, s.hidden.luck);
    const cost = hiddenCost(ws.role, row);
    if (cost.short) return refuse(cost.short.text, s.hidden.luck);
    pay(ws.role, row.upCopper, row.upZhenqi, cost.needs);
    if (hiddenRoll(row, s.hidden.luck, random)) {
      s.hidden.id = next.id;
      s.hidden.progress = 0;
      s.hidden.luck = 0;
      // The page prints its own upOk ("Thăng cấp Ám Khí thành công") on status 1.
      hiddenResult(ws, op, 1, 0, next.id);
    } else {
      s.hidden.luck += HIDDEN_LUCK_STEP;
      // next = 2 lets the panel's auto-upgrade try again 500 ms later; anything else stops it.
      const again = !hiddenCost(ws.role, row).short;
      hiddenResult(ws, op, 0, again ? 2 : 0, s.hidden.luck);
      notice(ws, HIDDEN_NOTICE.failed);
    }
    hiddenState(ws);
    changed(ws);
    return true;
  }

  // --- Cung + tên --------------------------------------------------------------- 784
  function bow(ws, b) {
    const s = init(ws.role),
      op = b[0];
    if (op === 1) {
      bag(ws);
      bowState(ws);
      return true;
    }
    if (op === 7) {
      if (b.length !== 5) throw Error('weapon bow view length');
      const role = roleById?.(b.readInt32BE(1));
      if (role) bowView(ws, role);
      return true;
    }
    // GM-only "Thử nghiệm" button: refused without an invented message (no GM game session here).
    if (op === 100) {
      bowResult(ws, op, 2);
      return true;
    }
    // Refusals with an original text show it; LOCAL marks the few with no original counterpart, and
    // the rest (only a malformed client sends them) get the bare status 2.
    const refuse = (text) => {
      if (text) notice(ws, text);
      bowResult(ws, op, 2);
      bowState(ws);
      return true;
    };
    if (!levelOk(ws, 'bow')) return refuse(tooLow('bow'));
    const row = bowRow(s);
    if (op === 3) {
      if (b.length !== 2) throw Error('weapon bow use length');
      if (!row) return refuse(BOW_NOTICE.none);
      s.bow.use = b[1] === 1;
      s.bow.visible = s.bow.use;
      bowResult(ws, op, 1, s.bow.use ? 1 : 0);
      bowState(ws);
      changed(ws);
      return true;
    }
    if (op === 4) {
      if (b.length !== 6) throw Error('weapon bow install length');
      const slot = b[1],
        arrow = b.readInt32BE(2);
      if (!row) return refuse(BOW_NOTICE.none);
      if (slot !== 1 && slot !== 2) return refuse(null);
      if (!ARROWS.has(arrow)) return refuse(BOW_NOTICE.notArrow);
      const target = s.bow.slots[slot - 1];
      if (target.count > 0) return refuse('Hãy tháo tiễn trong ô này trước.'); // LOCAL
      if (s.bow.slots.some((it) => it.item === arrow && it.count > 0))
        return refuse('Loại tiễn này đã được lắp.'); // LOCAL
      if (throttled(s.bow)) return true;
      const count = bagCount(ws.role, arrow);
      if (count < 1) return refuse(HIDDEN_NOTICE.item(itemName(arrow)));
      const err = pay(ws.role, 0, 0, [[[arrow], count]]);
      if (err) return refuse(err.text);
      target.item = arrow;
      target.count = count;
      bowResult(ws, op, 1, arrow);
      bowState(ws);
      changed(ws);
      return true;
    }
    if (op === 5) {
      if (b.length !== 2) throw Error('weapon bow uninstall length');
      const slot = b[1];
      if (slot !== 1 && slot !== 2) return refuse(null);
      const target = s.bow.slots[slot - 1];
      if (target.count < 1) return refuse(null);
      if (throttled(s.bow)) return true;
      if (inventory && !inventory.grant(ws.role, target.item, target.count))
        return refuse(BOW_NOTICE.bagFull);
      const given = target.item;
      target.item = 0;
      target.count = 0;
      bowResult(ws, op, 1, given);
      bowState(ws);
      changed(ws);
      return true;
    }
    if (op === 6) {
      if (b.length !== 5) throw Error('weapon bow learn length');
      // The panel sends the bí kíp's item id; the captured table has no book item ids, so the
      // local server uses the skill id for both (noted in docs/PROTOCOL-BINH-KHI.md).
      const skill = BOW_SKILLS.get(b.readInt32BE(1));
      if (!row) return refuse(BOW_NOTICE.noBowBook);
      if (!skill) return refuse(null);
      if (s.bow.books.includes(skill.id)) return refuse(BOW_NOTICE.bookKnown);
      if (s.bow.books.length >= row.maxSkill) return refuse(BOW_NOTICE.bowTooLow);
      if (throttled(s.bow)) return true;
      const err = pay(ws.role, 0, 0, [[[skill.id], 1]]);
      if (err) return refuse(HIDDEN_NOTICE.item(skill.bookName));
      s.bow.books.push(skill.id);
      bowResult(ws, op, 1, skill.id);
      bowState(ws);
      changed(ws);
      notice(ws, BOW_NOTICE.bookOk); // the page prints nothing for op 6 itself
      return true;
    }
    if (op !== 2) return refuse(null);
    if (b.length !== 2) throw Error('weapon bow upgrade length');
    const next = bowNext(s);
    if (!row) return refuse(BOW_NOTICE.none);
    if (!next) return refuse(BOW_NOTICE.top);
    if (throttled(s.bow)) return true;
    // lucky 0 is the plain upgrade; the panel's "dùng Thần" button sends 2, which spends
    // Long Thú Cân (Thần) instead. The table carries no cost for it, so 1 piece for a
    // guaranteed step is this server's own balance.
    if (b[1] === 2) {
      const err = pay(ws.role, row.copper, 0, [[[ITEM.godTendon], 1]]);
      if (err) return refuse(err.text);
      s.bow.id = next.id;
      s.bow.lucky = 0;
      bowResult(ws, op, 1, next.id);
      bowState(ws);
      changed(ws);
      return true;
    }
    const pure = row.id >= BOW_PURE_STEP;
    const err = pay(ws.role, row.copper, 0, [
      [pure ? [row.goodsId] : [row.goodsId, ITEM.advanced], row.goodsCount],
    ]);
    if (err) return refuse(err.text);
    const rule = luckRules.bow(row);
    if (random() * 10000 < chanceOf(rule, s.bow.lucky)) {
      s.bow.id = next.id;
      s.bow.lucky = 0;
      bowResult(ws, op, 1, next.id);
    } else {
      // The panel floats S786's value as "+N" (the luck gained this try); S785 carries the total.
      const before = s.bow.lucky;
      s.bow.lucky = nextLuck(rule, s.bow.lucky);
      bowResult(ws, op, 0, s.bow.lucky - before);
    }
    bowState(ws);
    changed(ws);
    return true;
  }

  // --- Ống Tiêu ----------------------------------------------------------------- 788
  function xiao(ws, b) {
    const s = init(ws.role),
      op = b[0];
    if (op === 1) {
      bag(ws);
      xiaoState(ws);
      return true;
    }
    if (op === 6) {
      if (b.length !== 5) throw Error('weapon xiao view length');
      const role = roleById?.(b.readInt32BE(1));
      if (role) xiaoView(ws, role);
      return true;
    }
    // GM-only "Thử nghiệm" button: refused without an invented message (no GM game session here).
    if (op === 100) {
      xiaoResult(ws, op, 2);
      return true;
    }
    const refuse = (text) => {
      notice(ws, text);
      xiaoResult(ws, op, 2);
      xiaoState(ws);
      return true;
    };
    if (!levelOk(ws, 'xiao')) return refuse(tooLow('xiao'));
    const row = xiaoRow(s);
    if (op === 4 || op === 5) {
      if (b.length !== 2) throw Error('weapon xiao use length');
      if (!row) return refuse('Chưa có ống tiêu để sử dụng.');
      if (op === 4) {
        s.xiao.use = b[1] === 1;
        if (!s.xiao.use) s.xiao.visible = false;
      } else s.xiao.visible = b[1] === 1 && s.xiao.use;
      xiaoResult(ws, op, 1, (op === 4 ? s.xiao.use : s.xiao.visible) ? 1 : 0);
      xiaoState(ws);
      changed(ws);
      return true;
    }
    if (op === 2) {
      if (b.length !== 5) throw Error('weapon xiao train length');
      if (!row) return refuse('Chưa có ống tiêu để tu luyện.');
      if (s.xiao.progress >= row.mastery) return refuse('Độ luyện ống tiêu đã đầy.');
      if (throttled(s.xiao)) return true;
      const want = Math.max(1, b.readInt32BE(1));
      const need = Math.ceil((row.mastery - s.xiao.progress) / props.xiaoStonePoints);
      const count = Math.min(want, need);
      const err = pay(ws.role, 0, 0, [[[ITEM.xiaoStone], count]]);
      if (err) return refuse(err.text);
      s.xiao.progress = Math.min(
        row.mastery,
        s.xiao.progress + count * props.xiaoStonePoints,
      );
      xiaoResult(ws, op, 1, s.xiao.progress);
      xiaoState(ws);
      changed(ws);
      return true;
    }
    if (op !== 3) return refuse('Thao tác ống tiêu không hợp lệ.');
    if (b.length !== 2) throw Error('weapon xiao upgrade length');
    const next = xiaoNext(s);
    if (!row) return refuse('Chưa có ống tiêu để nâng đoạn.');
    if (!next) return refuse('Ống tiêu đã đạt đoạn cao nhất.');
    if (!xiaoFull(s)) return refuse('Độ luyện chưa đầy, chưa thể nâng đoạn.');
    if (throttled(s.xiao)) return true;
    const err = pay(ws.role, row.copper, 0, [
      [[row.goodsId, ITEM.advanced], row.goodsCount],
    ]);
    if (err) return refuse(err.text);
    const rule = luckRules.xiao(row);
    if (random() * 10000 < chanceOf(rule, s.xiao.luck)) {
      s.xiao.id = next.id;
      s.xiao.progress = 0;
      s.xiao.luck = 0;
      xiaoResult(ws, op, 1, next.id);
      notice(ws, 'Ống tiêu đã nâng đoạn: ' + next.name + '.');
    } else {
      s.xiao.luck = nextLuck(rule, s.xiao.luck);
      xiaoResult(ws, op, 0, s.xiao.luck);
    }
    xiaoState(ws);
    changed(ws);
    return true;
  }

  // --- combat hooks -------------------------------------------------------------
  // Everyone who sees the owner, the owner included (world.observers lists the entity itself).
  const viewers = (ws) => new Set([ws, ...(ws.entity && world ? world.observers(ws.entity) : [])]);
  // Ám khí proc (intro0 "Ám khí sẽ tự động thi triển."): rolled once per attack the owner lands;
  // gameplay.cjs passes that attack's primary target and the other hostiles around.
  //   gates   owned, "Sử dụng ám khí" ticked, the row's coolMs (1300) since the last shot, and the
  //           row's tribLv / 10000 (the page shows "Tỷ lệ phát ra" = tribLv / 100 %).
  //   targets the primary first, then the nearest others within attackDis tiles, attackTargets in all.
  //   damage  At(atk, coef) = round(atk * coef / 10000), the "N% lực tấn công của nhân vật" the page
  //           promises (+1000 atk once attr is active, x1.1 once unsealed: LOCAL); it ignores defence.
  // Sends S792 (reader Ae: i32 level, u32 owner, u8 n × u32 target) and adds 1 độ luyện (intro1
  // " Mỗi lần phát ra ám khí, độ luyện sẽ tăng 1 điểm."). The hits themselves are S109 with skill =
  // the row's skillId (2001-2028), which the client labels "Ám khí -N" for the attacker only.
  function fire(ws, { atk = 0, primary = null, others = [] } = {}) {
    const r = ws.role,
      s = init(r),
      row = hiddenRow(s);
    if (!row || !s.hidden.use || !levelOk(ws, 'hidden')) return null;
    const t = now();
    if (t < (s.hidden.nextFireAt || 0)) return null;
    const dist = (e) => Math.max(Math.abs(e.x - r.x), Math.abs(e.y - r.y));
    const reach = (e) => !!e && e.hp > 0 && !e.respawning && dist(e) <= row.attackDis;
    const targets = reach(primary) ? [primary] : [];
    for (const e of others.filter(reach).sort((a, b) => dist(a) - dist(b))) {
      if (targets.length >= row.attackTargets) break;
      if (!targets.some((v) => v.id === e.id)) targets.push(e);
    }
    if (!targets.length) return null;
    if (random() * 10000 >= row.tribLv) return null;
    s.hidden.nextFireAt = t + row.coolMs;
    const base = Math.max(0, atk) + (s.hidden.attr ? HIDDEN_ATTR_ATK : 0);
    const damage = Math.max(1, Math.round(hiddenDamage(base, row.coef) * (s.hidden.unsealed ? UNSEAL_SCALE : 1)));
    const packet = (w) => {
      w.i32(row.id).u32(r.id).u8(targets.length);
      for (const e of targets) w.u32(e.id);
    };
    for (const peer of viewers(ws)) send(peer, 792, packet);
    const wasFull = hiddenFull(s);
    const step = addHiddenProgress(s, 1);
    if (step.levelUp) notice(ws, HIDDEN_NOTICE.levelUp);
    if (step.full && !wasFull) notice(ws, HIDDEN_NOTICE.bottleneck);
    if (step.levelUp || step.full !== wasFull || t - (ws.hiddenStateAt || 0) >= HIDDEN_STATE_MS) hiddenState(ws);
    save();
    return {
      row,
      skill: row.skillId,
      damage,
      targets,
      buffs: row.buffs.map((id) => buffSpec(id, damage, r.id)).filter(Boolean),
    };
  }
  // An ám khí kill (its hit or its damage-over-time): achievements childKind 61 (monsters) / 62 (players).
  function counted(ws, kind) {
    const s = init(ws.role);
    if (kind === 'pvp') s.hidden.pvpKills++;
    else s.hidden.kills++;
    save();
  }
  // S793: kind 3 targets an entity, anything else a ground point.
  function bowFire(ws, { kind = 3, skill = 0, x = 0, y = 0, target = 0 } = {}) {
    const s = init(ws.role);
    if (!bowRow(s) || !s.bow.use) return false;
    const packet = (w) => {
      w.u8(kind).i32(skill).u32(ws.role.id);
      if (kind === 3) w.u32(target);
      else w.i16(x).i16(y);
    };
    for (const peer of viewers(ws)) send(peer, 793, packet);
    return true;
  }

  // Quest 508 / 509 handed in (tasks.cjs onComplete): the first ám khí / bow. The original's only
  // message for it is notice [70] "[$0] đã tu luyện ám khí thành công, sử dụng được [$1]".
  function questDone(ws, taskId) {
    const kind = Object.keys(QUEST).find((k) => QUEST[k] === taskId);
    if (!kind || !questReward(ws.role, kind)) return false;
    save();
    state(ws);
    if (kind === 'hidden') notice(ws, HIDDEN_NOTICE.acquired(ws.role.name || '', hiddenRow(init(ws.role)).name));
    return true;
  }
  // Login: a quest completed before this server rewarded it (or marked done by an admin) still pays.
  function reconcile(r) {
    let changedAny = false;
    for (const [kind, id] of Object.entries(QUEST))
      if (r.tasks?.completed?.[id] && !init(r)[kind].questDone) {
        questReward(r, kind);
        changedAny = true;
      }
    if (changedAny) save();
  }

  function state(ws) {
    features(ws);
    bag(ws);
    hiddenState(ws);
    bowState(ws);
    xiaoState(ws);
  }

  return {
    init,
    bonuses,
    fire,
    counted,
    bowFire,
    grant: grantPart,
    state,
    questDone,
    login(ws) {
      reconcile(ws.role);
      state(ws);
    },
    // Using a cung or ống tiêu item is how a player gets a better one. The first bow comes only from
    // quest 509 (D1), so a bow item only upgrades a bow already owned; ám khí only comes from quest 508.
    // Both kinds keep the panel's level gate. A refusal leaves the item in the bag.
    use(ws, item) {
      const bowDef = table.bow.find((row) => row.itemId === item.id);
      const xiaoDef = table.dongxiao.find((row) => row.itemId === item.id);
      if (!bowDef && !xiaoDef) return false;
      const s = init(ws.role);
      const kind = bowDef ? 'bow' : 'xiao',
        def = bowDef || xiaoDef;
      if (!levelOk(ws, kind)) {
        notice(ws, tooLow(kind));
        return true;
      }
      if (kind === 'bow' && !s.bow.id) {
        notice(ws, BOW_NOTICE.none);
        return true;
      }
      if (s[kind].id >= def.id) {
        notice(ws, 'Binh khí hiện tại đã tốt hơn vật phẩm này.'); // LOCAL: no original text
        return true;
      }
      item.count--;
      grantPart(ws.role, kind, def.id);
      if (kind === 'bow') bowState(ws);
      else xiaoState(ws);
      changed(ws);
      notice(ws, BOW_NOTICE.received(def.name));
      return true;
    },
    handle(ws, id, b) {
      if (id !== 780 && id !== 784 && id !== 788) return false;
      if (!b.length) throw Error('weapon packet length');
      if (!ws.ready) return true;
      if (id === 780) return hidden(ws, b);
      if (id === 784) return bow(ws, b);
      return xiao(ws, b);
    },
  };
};
module.exports.init = init;
module.exports.bonuses = bonuses;
module.exports.table = table;
module.exports.ITEM = ITEM;
module.exports.NEED_LEVEL = NEED_LEVEL;
module.exports.luckRules = luckRules;
module.exports.grant = grantPart;
module.exports.QUEST = QUEST;
module.exports.BOW_NOTICE = BOW_NOTICE;
module.exports.hidden = Object.freeze({
  gradeLast, hiddenNextRow, addProgress: addHiddenProgress, roll: hiddenRoll, damage: hiddenDamage,
  needsUpgrade: hiddenNeedsUpgrade, LUCK_STEP: HIDDEN_LUCK_STEP, NOTICE: HIDDEN_NOTICE, TOO_LOW: HIDDEN_TOO_LOW,
  BUFF_RULES: HIDDEN_BUFF_RULES, buffSpec,
});

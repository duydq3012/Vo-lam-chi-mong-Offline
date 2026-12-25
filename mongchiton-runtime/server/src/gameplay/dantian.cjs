// Đan Điền — system 2 of the character window's "Mạch / Rèn luyện / Cảnh Giới / Đan điền" tab
// group. Protocol, readers and captured constants: docs/PROTOCOL-DAN-DIEN.md.
//   C 740 open (u8 system, u32 version)   C 742 action (u8 op, i32 value)
//   S 750 config (system 2)   S 754 state   S 758 result
// Balance lives in ../../data/dantian.json; read its "source" field before trusting a number.
const cfg = require("../../data/dantian.json");
const definitions = require("../../data/skills.json");

const SYSTEM = 2;
const C_OPEN = 740,
  C_ACT = 742,
  S_CONFIG = 750,
  S_STATE = 754,
  S_RESULT = 758,
  S_NOTICE = 112;
const ACT = { Upgrade: 1, Learn: 2, Book: 3, Panel: 4 };
const STATUS = { Fail: 0, OK: 1, Refused: 2 };

// The three underlined labels of the panel tooltip the skill ids of one group each. The grouping is
// the client's own (chunk-YK442HTZ Tt): tab 1 → môn phái, tab 2 → giang hồ, tabs 3/4/5 → khác.
const group = (...tabs) =>
  definitions.filter((s) => tabs.includes(s.tab)).map((s) => s.id);
const schoolSkills = group(1),
  gangsterSkills = group(2),
  otherSkills = group(3, 4, 5);

// skills[i] is carried as { id, level }; everything the config reader wants comes from skills.json so
// the two tables cannot drift. useway is the client's own (mode === 2 ? 2 : 1).
const learnable = cfg.skills.map((s) => {
  const d = definitions.find((x) => x.id === s.id);
  if (!d) throw Error("dantian skill " + s.id + " missing from skills.json");
  return {
    id: d.id,
    level: s.level,
    name: d.name,
    desc: d.desc || "",
    icon: d.icon || 0,
    iconBig: d.iconBig || d.icon || 0,
    coolMs: d.cdOwn || 0,
    useway: d.mode === 2 ? 2 : 1,
    depParam: d.depParam || 0,
    depValue: d.depValue || 0,
  };
});

// The Trưởng Lão side quest in Tương Dương that opens Đan Điền: 510 "Đào Thực Tinh Túy" (level 65,
// accept and hand-in at NPC 1724 in scene 20002), the only level-65 Trưởng Lão quest of the publisher
// catalog. The client's two texts point at it: the guide's "Đan điền: mở sau nhiệm vụ của Trưởng Lão ở
// Tương Dương" and the page's "Hoàn thành nhiệm vụ phụ tuyến cấp 65 có thể tu luyện cấp kế tiếp".
// (The quest id is an inference from those texts; the catalog does not link the two.)
const QUEST = 510;
// What the page shows while S754 unlocked is 0 (chunk-3LTENEVM string 0x1f4, exported to main.js).
const LOCKED_TEXT = "Hoàn thành nhiệm vụ phụ tuyến cấp 65 có thể tu luyện cấp kế tiếp";

function init(r) {
  r.dantian ||= { level: 0, lucky: 0, learned: 0, nextActionAt: 0 };
  r.dantian.level = Math.max(0, Math.min(cfg.top, r.dantian.level | 0));
  r.dantian.lucky = Math.max(0, r.dantian.lucky | 0);
  r.dantian.learned &= (1 << cfg.top) - 1;
  // Characters that already trained Đan Điền before the quest gate came back keep it.
  if (typeof r.dantian.unlocked !== "boolean") r.dantian.unlocked = r.dantian.level > 0 || r.dantian.learned > 0;
  // The client counts from 1 (Cấp 1 [Càn] .. Cấp 8 [Khôn]): its page keeps the upgrade button off and
  // its drawer reads levels[level - 1], so an unlocked Đan Điền below 1 could never be trained.
  if (r.dantian.unlocked) r.dantian.level = Math.max(1, r.dantian.level);
  return r.dantian;
}
// Quest 510 handed in (or found completed at login, once): opens Đan Điền. questDone marks it handled,
// so an admin who locks it again is not overruled at the next login.
function questReward(r) {
  const d = init(r);
  if (d.questDone) return false;
  d.questDone = true;
  d.unlocked = true;
  d.level = Math.max(1, d.level);
  return true;
}

// [atk, def, crit, dodge, hp, mp, pp] — Đan Điền fills slots 0..4 only.
function add(r) {
  const d = init(r),
    sum = Array(7).fill(0);
  for (const row of cfg.levels.slice(0, d.level)) {
    sum[0] += row.atk;
    sum[1] += row.def;
    sum[2] += row.crit;
    sum[3] += row.dodge;
    sum[4] += row.hp;
  }
  return sum;
}

// "+N tầng" for môn phái / giang hồ / khác võ học. A skill-level bonus, not a stat: the skill
// runtime reads it, stats() does not.
function tiers(r) {
  const d = init(r),
    out = { school: 0, gangster: 0, others: 0 };
  for (const row of cfg.levels.slice(0, d.level)) {
    out.school += row.school;
    out.gangster += row.gangster;
    out.others += row.others;
  }
  return out;
}

// The tiers() bonus that applies to one skill, picked by the skill's tab the same way the panel
// groups them. Reads without init() so it never adds Đan Điền state to a role (or a monster stand-in).
function skillBonus(r, skillId) {
  const d = r?.dantian;
  if (!d) return 0;
  const field = schoolSkills.includes(skillId)
    ? "school"
    : gangsterSkills.includes(skillId)
      ? "gangster"
      : otherSkills.includes(skillId)
        ? "others"
        : null;
  if (!field) return 0;
  const level = Math.max(0, Math.min(cfg.top, d.level | 0));
  return cfg.levels.slice(0, level).reduce((n, row) => n + (row[field] | 0), 0);
}

const learned =(d, i) => (d.learned & (1 << i)) !== 0;

module.exports = function createDantian({
  send,
  save,
  onChange,
  learnSkill = () => {},
  random = Math.random,
  now = Date.now,
}) {
  function config(ws) {
    send(ws, S_CONFIG, (w) => {
      w.u8(SYSTEM).u32(cfg.version).u8(cfg.top);
      for (const row of cfg.levels) {
        w.u8(row.id)
          .str(row.name)
          .u8(row.maxSkill)
          .i32(row.atk)
          .i32(row.def)
          .i32(row.crit)
          .i32(row.dodge)
          .i32(row.hp)
          .u8(row.school)
          .u8(row.gangster)
          .u8(row.others)
          .str(row.itemName)
          .i32(row.itemId)
          .i32(row.itemCount)
          .u16(row.rate)
          .i32(row.luckyMin)
          .i32(row.luckyMax);
        for (const list of [schoolSkills, gangsterSkills, otherSkills]) {
          w.u8(list.length);
          for (const id of list) w.i32(id);
        }
      }
      w.u8(learnable.length);
      for (const s of learnable)
        w.i32(s.id)
          .str(s.name)
          .str(s.desc)
          .i32(s.icon)
          .i32(s.iconBig)
          .i32(s.coolMs)
          .u8(s.useway)
          .u8(s.depParam)
          .i32(s.depValue);
      w.i32(cfg.itemPill).i32(cfg.itemAdvanced).u8(cfg.items.length);
      for (const it of cfg.items) w.i32(it.id).str(it.name).i32(it.icon);
    });
  }

  // `open` stays 1 (the tab itself exists); `unlocked` follows quest 510. While it is 0 the page hides
  // the qi movie and prints LOCKED_TEXT, and the Võ Học Đơn window lists no skill. See the protocol doc.
  function state(ws) {
    const r = ws.role,
      d = init(r);
    send(ws, S_STATE, (w) =>
      w
        .u8(1)
        .u8(d.unlocked ? 1 : 0)
        .u8(d.level)
        .i32(d.lucky)
        .u8(d.learned)
        // Qi swirls: res/data/mc/dantian/<party>/<level>.swf. The spouse's pair needs the marriage
        // module, which is not wired in, so they stay hidden.
        .u8(d.level > 0 ? r.party || 0 : 0)
        .u8(0)
        .u8(0),
    );
  }

  function result(ws, act, status, a = 0, b = 0) {
    send(ws, S_RESULT, (w) =>
      w.u8(SYSTEM).u8(act).u8(status).i32(a).i32(b),
    );
  }

  // Refusal texts come from the client where it has one (LOCKED_TEXT), else from the closest original
  // source, Võ Lâm Chi Mệnh's notice table (resolved-data/volamcm-licensed/raw/bdb3a6e6/assets/
  // notice-table.json, id in brackets). LOCAL marks a text with no original counterpart; a refusal with
  // no text (throttle, malformed op) only gets the result packet.
  function refuse(ws, act, text) {
    if (text) send(ws, S_NOTICE, (w) => w.u8(1).str(text));
    result(ws, act, STATUS.Refused);
    state(ws);
    return true;
  }

  // Same shape as meridian.cjs: count first, then spend, so a partial deduction is impossible.
  function consume(r, items) {
    const need = new Map();
    for (const [id, count] of items)
      if (count > 0) need.set(id, (need.get(id) || 0) + count);
    const slots = r.inventory?.slots || [];
    for (const [id, count] of need)
      if (
        slots
          .filter((it) => it.id === id)
          .reduce((n, it) => n + it.count, 0) < count
      )
        return (
          "Số lượng [" +
          (cfg.items.find((it) => it.id === id)?.name || "vật phẩm") +
          "] của bạn không đủ"
        ); // notice-table [68]
    for (const [id, count] of need) {
      let left = count;
      for (const it of slots)
        if (it.id === id) {
          const n = Math.min(left, it.count);
          it.count -= n;
          left -= n;
        }
    }
    if (r.inventory) r.inventory.slots = slots.filter((it) => it.count > 0);
    return null;
  }

  function changed(ws) {
    save();
    state(ws);
    onChange(ws);
  }

  function upgrade(ws, d) {
    const r = ws.role;
    if (d.level >= cfg.top)
      return refuse(ws, ACT.Upgrade, "Cấp Đan Điền đã đạt cấp cao nhất, không cần nâng cấp tiếp"); // [1754]
    if ((r.level || 0) < cfg.minLevel) // LOCAL text
      return refuse(ws, ACT.Upgrade, "Cần đạt cấp " + cfg.minLevel + " mới tu luyện được Đan Điền.");
    // The drawer prices the next upgrade from the current level's row (levels[level - 1]).
    const row = cfg.levels[Math.max(1, d.level) - 1];
    const error = consume(r, [[row.itemId, row.itemCount]]);
    if (error) return refuse(ws, ACT.Upgrade, error);
    // Shorter than the client's auto-upgrade cadence (it retries 400 ms after a failed roll and stops
    // on a Refused result), so "Tự động đột phá" keeps going.
    d.nextActionAt = now() + 300;
    const chance = Math.min(
      10000,
      row.rate + Math.floor((d.lucky * (10000 - row.rate)) / row.luckyMax),
    );
    if (d.lucky >= row.luckyMax || random() * 10000 < chance) {
      d.level++;
      d.lucky = 0;
      result(ws, ACT.Upgrade, STATUS.OK, d.level);
    } else {
      d.lucky = Math.min(row.luckyMax, d.lucky + cfg.luckyPerFail);
      result(ws, ACT.Upgrade, STATUS.Fail, d.level, d.lucky);
    }
    changed(ws);
    return true;
  }

  function learn(ws, d, skillId) {
    const r = ws.role,
      i = learnable.findIndex((s) => s.id === skillId);
    if (i < 0) return refuse(ws, ACT.Learn, null);
    const skill = learnable[i];
    if (learned(d, i)) return refuse(ws, ACT.Learn, "Đã học võ học này rồi."); // LOCAL text
    if (d.level < skill.level)
      return refuse(
        ws,
        ACT.Learn,
        "Cấp Đan Điền quá thấp không thể học võ công này, hãy tăng cấp trước", // [1479]
      );
    const needLevel = definitions.find((s) => s.id === skillId)?.needLevel || 0;
    if ((r.level || 0) < needLevel) // LOCAL text
      return refuse(ws, ACT.Learn, "Cần đạt cấp " + needLevel + " mới học được võ học này.");
    const error = consume(r, [[cfg.itemPill, 1]]);
    if (error) return refuse(ws, ACT.Learn, error);
    d.learned |= 1 << i;
    learnSkill(ws, skill.id);
    d.nextActionAt = now() + 500;
    result(ws, ACT.Learn, STATUS.OK, skill.id);
    changed(ws);
    return true;
  }

  function handle(ws, id, b) {
    if (id === C_OPEN) {
      if (b.length !== 5) throw Error("dantian open length");
      if (b[0] !== SYSTEM) return false;
      init(ws.role);
      config(ws);
      state(ws);
      return true;
    }
    if (id !== C_ACT) return false;
    if (b.length !== 5) throw Error("dantian action length");
    if (!ws.ready) return true;
    const d = init(ws.role),
      act = b[0],
      value = b.readInt32BE(1);
    if (act === ACT.Panel) {
      state(ws);
      return true;
    }
    if (now() < d.nextActionAt)
      return refuse(ws, act, null);
    if (!d.unlocked) return refuse(ws, act, LOCKED_TEXT);
    if (act === ACT.Upgrade) return upgrade(ws, d);
    if (act === ACT.Learn) return learn(ws, d, value);
    // `Book` is declared in the client's action enum but never sent by this build; learning always
    // costs one Đan Điền Võ Học Đơn and no bí kíp.
    return refuse(ws, act, null);
  }

  return {
    init,
    add,
    tiers,
    handle,
    state,
    config,
    skills: () => learnable.map((s) => ({ ...s })),
    // tasks.cjs onComplete: quest 510 opens Đan Điền.
    questDone(ws, taskId) {
      if (taskId !== QUEST || !questReward(ws.role)) return false;
      save();
      state(ws);
      return true;
    },
    login(ws) {
      if (ws.role.tasks?.completed?.[QUEST] && questReward(ws.role)) save();
      state(ws);
    },
  };
};
module.exports.init = init;
module.exports.QUEST = QUEST;
module.exports.LOCKED_TEXT = LOCKED_TEXT;
module.exports.add = add;
module.exports.tiers = tiers;
module.exports.skillBonus = skillBonus;
module.exports.learnable = learnable;
module.exports.groups = { schoolSkills, gangsterSkills, otherSkills };
module.exports.packets = {
  SYSTEM,
  C_OPEN,
  C_ACT,
  S_CONFIG,
  S_STATE,
  S_RESULT,
  ACT,
  STATUS,
  sizes: { [C_OPEN]: 5, [C_ACT]: 5 },
};

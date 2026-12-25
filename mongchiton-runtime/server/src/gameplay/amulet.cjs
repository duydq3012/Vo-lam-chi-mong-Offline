// Hộ Thân Phù (amulet) and Xá Lợi (relics). The "Bùa hộ thân" panel, opened from the Thiên Trúc
// Tăng NPC (function 20 = make/upgrade, function 21 = Thần Long refine).
//
// Wire layout read out of the original client, build 7c1bebf98598: the `{name:"amulet"}` store in
// src/main.js sends every request on packet 1090 (0x442) with a leading u8 op, and the four reply
// readers (`n`/`_`/`s`/`c`) live in src/chunk-JTNDPBHK.js. See docs/PROTOCOL-HO-PHU.md.
//
// Balance data is resolved-data/client-data/amulet.json (ids, grades, luckStoneMax/Percent,
// thanLongAppend). That table carries NO costs, rates, capacities or stats, so those are LOCAL
// rules in server/data/amulet-rules.json, flagged the same way the EXP/respawn curves are.
const data = require("../../../resolved-data/client-data/amulet.json");
const rules = require("../../data/amulet-rules.json");
const ledger = require("../monitoring/economy.cjs");

// amulets (grade 1-5) + special (grade 6-8) are the eight Hộ Thân Phù grades; relics the ten Xá Lợi.
const AMULETS = [...(data.amulets || []), ...(data.special || [])].slice().sort((a, b) => a.grade - b.grade);
const RELICS = (data.relics || []).slice().sort((a, b) => a.grade - b.grade);
const SKILLS = data.skills || [];
const AMULET_IDS = new Map(AMULETS.map((a) => [a.id, a.grade]));
const RELIC_IDS = new Map(RELICS.map((r) => [r.id, r.grade]));
const AMULET_BY_GRADE = new Map(AMULETS.map((a) => [a.grade, a.id]));
const RELIC_BY_GRADE = new Map(RELICS.map((r) => [r.grade, r.id]));
const MAX_GRADE = AMULETS.length ? AMULETS[AMULETS.length - 1].grade : 8; // 8
const LUCK_PCT = data.luckStonePercent || 3;
const LUCK_MAX = Math.min(9, data.luckStoneMax || 9);
const THANLONG_APPEND = data.thanLongAppend || 15;
const THANLONG_LEGEND = data.thanLongLegendAppend || 20;
const MAT = rules.materials;

// Client opcodes. C = client -> server, S = server -> client.
const C_REQ = 1090; // 0x442, u8 op + body
const S_INLAY = 1091; // 0x443 (reader n)
const S_QUERY = 1092; // 0x444 (reader _)
const S_RESULT = 1093; // 0x445 (reader s)
const S_PROGRESS = 1094; // 0x446 (reader c)

// op discriminators on C_REQ, and the `kind` byte of ops 4/5.
const OP = { QUERY: 1, EMBED: 2, REMOVE: 3, PLACE: 4, PERFORM: 5 };
const KIND = { AMULET: 1, RELIC: 2, RESET: 3, THANLONG: 4 };
// Local: a short progress animation so the client's bar has something to show before the result.
const PROGRESS_MS = 300;

// The item definitions the catalog lacks. The ids and grades are real (amulet.json); the client
// capture shipped no name string for them (item-assets.json has only grade/position/kind), so the
// name is built from the grade and the table's own terms "Hộ Thân Phù" / "Xá Lợi Tử" and marked
// local, the same convention the other local defs use. inventory.cjs splices these into its catalog.
const items = [
  // Icons the client capture ships no string for: a "Phù" talisman small/big icon (2245/2271, as
  // Tinh Phù) for the amulet, the Tụ Linh Châu bead (3932/3954) for the Xá Lợi; both files present.
  ...AMULETS.map((a) => ({
    id: a.id, name: `Hộ Thân Phù cấp ${a.grade} (local)`, kind: 2, position: 13,
    stack: 1, grade: a.grade, limitGrade: 0, icon: 2245, iconBig: 2271, flags: 0,
  })),
  ...RELICS.map((r) => ({
    id: r.id, name: `Xá Lợi Tử cấp ${r.grade} (local)`, kind: 23, position: 0,
    stack: 1, grade: r.grade, limitGrade: 0, icon: 3932, iconBig: 3954, flags: 0,
  })),
];

function init(r) {
  r.amulet ||= { grade: 0, legend: false, luck: 0, relics: [] };
  const a = r.amulet;
  a.grade = Math.max(0, Math.min(MAX_GRADE, a.grade | 0));
  a.legend = !!a.legend && a.grade >= MAX_GRADE;
  a.luck = Math.max(0, a.luck | 0);
  if (!Array.isArray(a.relics)) a.relics = [];
  // Keep only well-formed embedded relics the table still knows.
  a.relics = a.relics
    .filter((x) => x && RELIC_IDS.has(x.id) && SKILLS.some((s) => s.id === x.skill))
    .slice(0, 5)
    .map((x) => ({ id: x.id, skill: x.skill, level: Math.max(1, x.level | 0) }));
  return a;
}

const capacity = (grade) => rules.capacity[grade] || 0;
const skillName = (id) => SKILLS.find((s) => s.id === id)?.name || "";
const randomSkill = (random) => SKILLS[Math.floor(random() * SKILLS.length)]?.id || (SKILLS[0]?.id | 0);

// [atk,def,crit,dodge,hp,mp,pp], the shape gameplay.cjs folds alongside meridian.add. All numbers
// are LOCAL (amulet-rules.json); amulet.json carries none. The legend line is the one captured one.
function add(r) {
  const a = init(r);
  const out = [0, 0, 0, 0, 0, 0, 0];
  if (a.grade <= 0) return out;
  const g = rules.stat.perGrade;
  const base = [g.atk, g.def, g.crit, g.dodge, g.hp, g.mp, g.pp].map((v) => v * a.grade);
  for (let i = 0; i < 7; i++) out[i] += base[i] | 0;
  const rp = rules.stat.relicPerLevel;
  for (const relic of a.relics) {
    const v = [rp.atk, rp.def, rp.crit, rp.dodge, rp.hp, rp.mp, rp.pp];
    for (let i = 0; i < 7; i++) out[i] += (v[i] | 0) * relic.level;
  }
  if (a.legend) {
    const l = rules.stat.legend;
    out[0] += l.atk; out[1] += l.def; out[2] += l.crit; out[3] += l.dodge; out[4] += l.hp;
  }
  return out;
}

// All võ công +N levels the amulet grants (thanLongAppend at grade 8, thanLongLegendAppend once
// legendary) plus each embedded relic's own skill at +level. A skill-level map, exposed for any
// consumer; the stat vector above is what the character sheet uses today.
function skillLevels(r) {
  const a = init(r);
  const out = {};
  const all = a.legend ? THANLONG_LEGEND : a.grade >= MAX_GRADE ? THANLONG_APPEND : 0;
  if (all > 0) for (const s of SKILLS) out[s.id] = (out[s.id] || 0) + all;
  for (const relic of a.relics) out[relic.skill] = (out[relic.skill] || 0) + relic.level;
  return out;
}

module.exports = function createAmulet({ send, save, inventory, onChange = () => {}, random = Math.random }) {
  const notice = (ws, text) => send(ws, 112, (w) => w.u8(1).str(text));
  const defs = () => require("./inventory.cjs").itemDefinitions;
  const nameOf = (id) => defs().find((d) => d.id === id)?.name || "vật phẩm";
  const bag = (r) => (r.inventory?.slots || []).filter((it) => (it.slot || 0) >= 100);
  const slotOf = (r, slot) => bag(r).find((it) => it.slot === slot);
  const countOf = (r, id) => bag(r).reduce((n, it) => (it.id === id ? n + (it.count || 0) : 0 + n), 0);
  function takeItems(r, needs) {
    for (const [id, n] of needs) if (countOf(r, id) < n) return "Không đủ " + nameOf(id) + ".";
    for (const [id, n] of needs) {
      let left = n;
      for (const it of bag(r)) if (it.id === id && left > 0) { const t = Math.min(left, it.count || 0); it.count -= t; left -= t; }
    }
    if (r.inventory) r.inventory.slots = r.inventory.slots.filter((it) => it.count > 0);
    return null;
  }
  // A Xá Lợi item carries a per-instance võ công type in the original; this server has no
  // per-instance item attributes, so it keeps that one local field on the bag instance and assigns
  // it the first time the relic is handled. Flagged in docs/PROTOCOL-HO-PHU.md.
  function relicSkill(it) {
    if (!it.amuletSkill || !SKILLS.some((s) => s.id === it.amuletSkill)) it.amuletSkill = randomSkill(random);
    return it.amuletSkill;
  }
  // Take one of exactly this stack (the slot the client named), not the first of the same id.
  function takeOne(r, it) {
    it.count = (it.count || 0) - 1;
    if (r.inventory) r.inventory.slots = r.inventory.slots.filter((x) => x.count > 0);
  }
  // The Hộ Thân Phù item the client panel names by (id, slot): every op works on an amulet in the
  // inventory, and its grade is the item's own. The luck, relics and legend the item cannot carry on
  // this server stay on role.amulet.
  function heldAmulet(r, id, slot) {
    const it = (r.inventory?.slots || []).find((x) => x.slot === slot);
    return it && it.id === id && AMULET_IDS.has(id) && (it.count || 0) > 0 ? it : null;
  }
  // role.amulet.grade drives the stat bonus (add): the best amulet the role owns, never lowered (the
  // admin may set it with no item).
  function sync(r) {
    const a = init(r);
    for (const it of r.inventory?.slots || [])
      if (AMULET_IDS.has(it.id) && (it.count || 0) > 0) a.grade = Math.max(a.grade, AMULET_IDS.get(it.id));
    return init(r);
  }

  function inlay(ws, slot = 0, grade = init(ws.role).grade) {
    const a = init(ws.role);
    send(ws, S_INLAY, (w) => {
      w.i16(slot).u8(capacity(grade)).u8(a.relics.length);
      for (const relic of a.relics) w.i32(relic.id).i32(relic.skill).u8(Math.min(255, relic.level));
    });
  }
  function query(ws, kind, ok, info = {}) {
    send(ws, S_QUERY, (w) => {
      w.u8(kind).u8(ok ? 1 : 0);
      if (ok)
        w.i32(info.id | 0).i32(info.cost | 0).i32(info.need | 0)
          .i32(Math.round((info.rate || 0) * 100)).i32(info.next | 0).i16(info.slot | 0);
    });
  }
  function result(ws, kind, ok, slot = 0) {
    send(ws, S_PROGRESS, (w) => w.u8(kind).i32(PROGRESS_MS));
    send(ws, S_RESULT, (w) => w.u8(kind).u8(ok ? 1 : 0).i16(slot));
  }
  function changed(ws) { save(); inventory?.snapshot?.(ws); onChange(ws); }

  // Place-in-frame (op 4): previews the next operation and its cost/rate for the given kind.
  function place(ws, kind, id, slot) {
    const r = ws.role, a = init(r);
    if (kind === KIND.AMULET || kind === KIND.THANLONG) {
      const held = heldAmulet(r, id, slot);
      if (!held) return query(ws, kind, false);
      const grade = AMULET_IDS.get(held.id);
      if (kind === KIND.THANLONG)
        return query(ws, kind, grade >= MAX_GRADE && !a.legend, { id, cost: 0, need: 0, rate: 100, next: id, slot });
      if (grade < 1 || grade >= MAX_GRADE) return query(ws, kind, false);
      const step = rules.amuletAdvance;
      return query(ws, kind, true, {
        id, cost: step.copper[grade] | 0, need: step.need[grade] | 0,
        rate: Math.min(100, (step.rate[grade] | 0) + a.luck), next: AMULET_BY_GRADE.get(grade + 1) | 0, slot,
      });
    }
    // Relic ops operate on a Xá Lợi item in the bag.
    const it = slotOf(r, slot);
    if (!it || it.id !== id || !RELIC_IDS.has(id)) return query(ws, kind, false);
    relicSkill(it);
    const grade = RELIC_IDS.get(id);
    if (kind === KIND.RESET)
      return query(ws, kind, true, { id, cost: rules.relicReset.copper, need: rules.relicReset.daTinhLuyen, rate: rules.relicReset.rate, next: id, slot });
    if (grade >= RELICS.length) return query(ws, kind, false);
    const step = rules.relicAdvance;
    return query(ws, kind, true, {
      id, cost: step.copper[grade] | 0, need: step.need[grade] | 0,
      rate: Math.min(100, step.rate[grade] | 0), next: RELIC_BY_GRADE.get(grade + 1) | 0, slot,
    });
  }

  function advanceAmulet(ws, id, slot) {
    const r = ws.role, a = init(r), held = heldAmulet(r, id, slot);
    if (!held) return refuse(ws, KIND.AMULET, "Hãy bỏ Hộ Thân Phù trong túi vào.");
    const grade = AMULET_IDS.get(held.id);
    if (grade >= MAX_GRADE) return refuse(ws, KIND.AMULET, "Hộ Thân Phù đã đạt cấp cao nhất.");
    const step = rules.amuletAdvance;
    // Copper first, as advanceRelic does: a refusal must not have spent the Tụ Linh Châu.
    if ((r.copper || 0) < (step.copper[grade] | 0)) return refuse(ws, KIND.AMULET, "Không đủ đồng.");
    const err = takeItems(r, [[MAT.tuLinhChau, step.need[grade] | 0]]);
    if (err) return refuse(ws, KIND.AMULET, err);
    r.copper -= step.copper[grade] | 0;
    ledger.sink(r, "upgrade", step.copper[grade] | 0);
    const rate = Math.min(100, (step.rate[grade] | 0) + a.luck);
    if (random() * 100 < rate) {
      held.id = AMULET_BY_GRADE.get(grade + 1);
      a.grade = Math.max(a.grade, grade + 1); a.luck = 0;
      notice(ws, "Hộ Thân Phù thăng cấp thành " + (grade + 1) + ".");
      result(ws, KIND.AMULET, true);
    } else {
      a.luck = Math.min(step.luckCap, a.luck + step.luckGain);
      result(ws, KIND.AMULET, false);
    }
    changed(ws);
  }
  function advanceRelic(ws, id, slot) {
    const r = ws.role, it = slotOf(r, slot);
    if (!it || it.id !== id || !RELIC_IDS.has(id)) return refuse(ws, KIND.RELIC, "Hãy bỏ Xá Lợi Tử vào.");
    const grade = RELIC_IDS.get(id);
    if (grade >= RELICS.length) return refuse(ws, KIND.RELIC, "Xá Lợi Tử đã đạt cấp cao nhất.");
    const step = rules.relicAdvance, skill = relicSkill(it);
    if ((r.copper || 0) < (step.copper[grade] | 0)) return refuse(ws, KIND.RELIC, "Không đủ đồng.");
    const err = takeItems(r, [[MAT.tuLinhChau, step.need[grade] | 0]]);
    if (err) return refuse(ws, KIND.RELIC, err);
    r.copper -= step.copper[grade] | 0;
    ledger.sink(r, "upgrade", step.copper[grade] | 0);
    // A miss keeps the Xá Lợi (and its võ công type) in place; only the material is spent.
    if (random() * 100 < (step.rate[grade] | 0)) {
      const nextId = RELIC_BY_GRADE.get(grade + 1);
      takeOne(r, it);
      inventory.grant(r, nextId, 1);
      // Relics are stack:1, so the grant lands in its own slot; carry the reroll type up with it.
      const gained = bag(r).filter((x) => x.id === nextId).sort((x, y) => y.slot - x.slot)[0];
      if (gained) gained.amuletSkill = skill;
      notice(ws, "Xá Lợi Tử thăng cấp thành " + (grade + 1) + ".");
      result(ws, KIND.RELIC, true);
    } else result(ws, KIND.RELIC, false);
    changed(ws);
  }
  function resetRelic(ws, id, slot, luckStones) {
    const r = ws.role, it = slotOf(r, slot);
    if (!it || it.id !== id || !RELIC_IDS.has(id)) return refuse(ws, KIND.RESET, "Hãy bỏ Xá Lợi Tử vào.");
    const stones = Math.max(0, Math.min(LUCK_MAX, luckStones | 0));
    if ((r.copper || 0) < rules.relicReset.copper) return refuse(ws, KIND.RESET, "Không đủ đồng.");
    const needs = [[MAT.daTinhLuyen, rules.relicReset.daTinhLuyen]];
    if (stones > 0) needs.push([MAT.daMayMan, stones]);
    const err = takeItems(r, needs);
    if (err) return refuse(ws, KIND.RESET, err);
    r.copper -= rules.relicReset.copper;
    ledger.sink(r, "upgrade", rules.relicReset.copper);
    const rate = Math.min(100, rules.relicReset.rate + stones * LUCK_PCT);
    if (random() * 100 < rate) {
      let next = relicSkill(it), guard = 0;
      while (next === it.amuletSkill && SKILLS.length > 1 && guard++ < 20) next = randomSkill(random);
      it.amuletSkill = next;
      notice(ws, "Tái tạo võ công Xá Lợi Tử thành " + skillName(next) + ".");
      result(ws, KIND.RESET, true);
    } else result(ws, KIND.RESET, false);
    changed(ws);
  }
  function refineThanLong(ws, id, slot) {
    const r = ws.role, a = init(r), held = heldAmulet(r, id, slot);
    if (!held || AMULET_IDS.get(held.id) < MAX_GRADE) return refuse(ws, KIND.THANLONG, "Chỉ Thần Long Phù (cấp cao nhất) mới luyện được.");
    if (a.legend) return refuse(ws, KIND.THANLONG, "Thần Long Phù đã luyện truyền thuyết.");
    // "Thánh Long Phù khảm đủ 5 Xá Lợi (loại 10) mới có thể tạo ra hộ phù cấp cao nhất".
    const top = a.relics.filter((x) => x.level >= RELICS.length).length;
    if (top < 5) return refuse(ws, KIND.THANLONG, "Cần khảm đủ 5 Xá Lợi Tử cấp " + RELICS.length + ".");
    a.legend = true;
    notice(ws, "Thần Long Phù đã luyện thành truyền thuyết.");
    result(ws, KIND.THANLONG, true);
    changed(ws);
  }
  function refuse(ws, kind, text) {
    notice(ws, text);
    send(ws, S_RESULT, (w) => w.u8(kind).u8(0).i16(0));
  }

  function embed(ws, amuletId, amuletSlot, relicId, relicSlot) {
    const r = ws.role, a = init(r), held = heldAmulet(r, amuletId, amuletSlot);
    if (!held) return notice(ws, "Chưa có Hộ Thân Phù để khảm.");
    const grade = AMULET_IDS.get(held.id);
    if (a.relics.length >= capacity(grade)) return notice(ws, "Hộ Thân Phù đã khảm đủ Xá Lợi Tử.");
    const it = slotOf(r, relicSlot);
    if (!it || it.id !== relicId || !RELIC_IDS.has(relicId)) return notice(ws, "Vật phẩm này không phải Xá Lợi.");
    const skill = relicSkill(it);
    if (a.relics.some((x) => x.skill === skill)) return notice(ws, "Chỉ khảm Xá Lợi tăng loại võ công khác nhau.");
    takeOne(r, it); // the very relic whose type was read, not the first of that id
    a.relics.push({ id: relicId, skill, level: RELIC_IDS.get(relicId) });
    changed(ws);
    inlay(ws, amuletSlot, grade);
  }
  function remove(ws, amuletId, amuletSlot, index) {
    const r = ws.role, a = init(r), held = heldAmulet(r, amuletId, amuletSlot);
    if (!held) return notice(ws, "Chưa có Hộ Thân Phù để khảm.");
    if (index < 0 || index >= a.relics.length) return;
    const relic = a.relics[index];
    const before = new Set(bag(r));
    if (!inventory.grant(r, relic.id, 1)) return notice(ws, "Túi đồ đã đầy.");
    // Relics are stack:1, so the grant is a new instance; it keeps the võ công type it was embedded with.
    const back = bag(r).find((x) => x.id === relic.id && !before.has(x));
    if (back) back.amuletSkill = relic.skill;
    a.relics.splice(index, 1);
    changed(ws);
    inlay(ws, amuletSlot, AMULET_IDS.get(held.id));
  }

  function handle(ws, id, b) {
    if (id !== C_REQ) return false;
    if (!b.length) throw Error("amulet packet length");
    if (!ws.ready) return true;
    const op = b[0];
    sync(ws.role);
    if (op === OP.QUERY) {
      if (b.length !== 7) throw Error("amulet packet length");
      const slot = b.readInt16BE(5), held = heldAmulet(ws.role, b.readInt32BE(1), slot);
      inlay(ws, slot, held ? AMULET_IDS.get(held.id) : 0);
    } else if (op === OP.EMBED) {
      if (b.length !== 13) throw Error("amulet packet length");
      embed(ws, b.readInt32BE(1), b.readInt16BE(5), b.readInt32BE(7), b.readInt16BE(11));
    } else if (op === OP.REMOVE) {
      if (b.length !== 8) throw Error("amulet packet length");
      remove(ws, b.readInt32BE(1), b.readInt16BE(5), b[7]);
    } else if (op === OP.PLACE) {
      if (b.length !== 8) throw Error("amulet packet length");
      place(ws, b[1], b.readInt32BE(2), b.readInt16BE(6));
    } else if (op === OP.PERFORM) {
      if (b.length !== 10) throw Error("amulet packet length");
      const kind = b[1], itemId = b.readInt32BE(2), slot = b.readInt16BE(6), luck = b.readInt16BE(8);
      if (kind === KIND.AMULET) advanceAmulet(ws, itemId, slot);
      else if (kind === KIND.RELIC) advanceRelic(ws, itemId, slot);
      else if (kind === KIND.RESET) resetRelic(ws, itemId, slot, luck);
      else if (kind === KIND.THANLONG) refineThanLong(ws, itemId, slot);
    }
    return true;
  }

  return {
    init, add, skillLevels, handle, inlay,
    // Using a Hộ Thân Phù item equips it: role.amulet.grade jumps to the item's grade if higher.
    use(ws, item) {
      if (!AMULET_IDS.has(item.id)) return false;
      const a = init(ws.role), grade = AMULET_IDS.get(item.id);
      if (grade <= a.grade) { notice(ws, "Hộ Thân Phù hiện tại đã tốt hơn."); return true; }
      item.count--;
      a.grade = grade; a.legend = false;
      changed(ws);
      notice(ws, "Đã đeo Hộ Thân Phù cấp " + grade + ".");
      return true;
    },
    // Admin: set grade / legend / relics directly.
    set(r, { grade, legend, relics } = {}) {
      const a = init(r);
      if (grade !== undefined) a.grade = Math.max(0, Math.min(MAX_GRADE, grade | 0));
      if (legend !== undefined) a.legend = !!legend && a.grade >= MAX_GRADE;
      if (Array.isArray(relics)) a.relics = relics;
      return init(r);
    },
    login: () => {},
  };
};
module.exports.init = init;
module.exports.add = add;
module.exports.skillLevels = skillLevels;
module.exports.items = items;
module.exports.AMULETS = AMULETS;
module.exports.RELICS = RELICS;
module.exports.SKILLS = SKILLS;
module.exports.MAX_GRADE = MAX_GRADE;
module.exports.packets = {
  C_REQ, S_INLAY, S_QUERY, S_RESULT, S_PROGRESS, OP, KIND,
  // op-keyed inbound sizes for codec.cjs validate(), the way weapon.cjs's are.
  opSizes: { 1: 7, 2: 13, 3: 8, 4: 8, 5: 10 },
};

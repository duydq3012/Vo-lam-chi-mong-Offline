// Rèn trang bị — the equipment-upgrade systems the mirrored client (build 7c1bebf98598) drives:
//   • Cường hóa  (strengthen,  op 1,  C701)  → the instance `stars` array
//   • Tẩy luyện  (reroll opts, op 3,  C703 + Agree C708)
//   • Khảm ngọc  (gem inlay/remove, C710/C711) → the instance `gems` array
//   • Thiên sinh (innate,      op 15, C704)  → the instance `innate` byte
//   • Thăng cấp  (ascend,      op 17, C716 info → S727, C717 → S728, C1362 preview → S1371)  → the instance `ascend` byte
//
// All of these share the equip packet family that chunk-XO7GRDPU.js defines and that the Đồ Đằng
// engrave (tuteng.cjs, op 14) already uses. The mirror panels that send them are m-cuong-hoa
// (strengthen/reroll/innate/ascend), m-da-quy (gems). Packet ids, op numbers, material ids and the
// wire bodies are decoded in docs/PROTOCOL-REN-TRANG-BI.md; the item instance record (`I` reader,
// chunk-LTSCT4IL) carries stars/opts/gems/innate/ascend as variable-length blocks that
// inventory.cjs `writeInstanceTail` now emits. Balance lives in server/data/equip-upgrade.json and
// is LOCAL (the original formulas are server-side and were not captured).
const cfg = require("../../data/equip-upgrade.json");
const defsList = require("./inventory.cjs").itemDefinitions;
const defsById = new Map(defsList.map((d) => [d.id, d]));

// Equip packet family (chunk-XO7GRDPU `e`), shared with tuteng.cjs (engrave op 14).
const C_INFO = 700;       // u8 op · i16 slot · i32 extra
const C_STRENGTHEN = 701; // i16 slot · i32 material · u8 extra(lucky count)
const C_REROLL = 703;     // i16 slot · i32 material · u8 extra
const C_INNATE = 704;     // i16 slot · i32 itemId (main.js innate(): 6 B, no extra byte)
const C_AGREE = 708;      // u8 op · i16 slot · u8 yes
const C_GEM_MERGE = 709;  // i16 slot · i32 gem item id · u8 all (gemMerge(): 7 B)
const C_GEM_INLAY = 710;  // i16 slot · i32 equipId · i16 gem bag slot · i32 gem item id (gemInlay(): 12 B)
const C_GEM_REMOVE = 711; // i16 slot · i32 equipId · u8 socket
const C_GEM_ADVANCE = 712; // i16 slot (gemAdvance(): 2 B)
const C_SYNTH = 713;      // i16 slot · i32 itemId · u8 star charm · u8 soul charm (synth(): 8 B)
const C_ASCEND_INFO = 716; // i32 itemId · i16 slot (main.js ascendInfo(): 6 B)
const C_ASCEND = 717;     // i32 itemId · i16 slot · i32 material (main.js ascend(): 10 B, slot second)
const C_ASCEND_TIP = 1362; // i16 slot · u8 kind (main.js ascendTip(): 3 B, kind is always 1)
const S_ASCEND_TIP = 1371; // i16 slot · u8 kind · item record (the next-level preview of the ascend panel)
const ASCEND_TIP_KIND = 1; // chunk-XO7GRDPU `z`; the panel ignores a reply carrying any other kind
const S_INFO = 720;       // u8 op · i16 slot · i32 itemId · i32 rate(%) · i32 cost · i32 material · i32 count · i32 reward · i32 extra
const S_RESULT = 722;     // u8 op · u8 ok · i16 slot
const S_CONFIRM = 723;    // u8 op · i16 slot · old · fresh (each: u8 n · n×(u8 type, i32 val, i32 max))
const S_GEM_MERGE = 724;  // u8 ok · i32 reward · i16 made · i32 itemId · i16 back · i16 remain · i16 slot
const S_ASCEND_INFO = 727;   // i32 itemId · i16 slot · u8 percent · i32 reward · i32 count (the panel opens on it)
const S_ASCEND_RESULT = 728; // i32 itemId · i16 slot · u8 status (2 closes the panel, else it re-asks C716)

// op numbers (chunk-XO7GRDPU `r`).
const OP_STRENGTHEN = cfg.strengthen.op;   // 1
const OP_REROLL = cfg.reroll.op;           // 3
const OP_INNATE = cfg.innate.op;           // 15
const OP_ASCEND = cfg.ascend.op;           // 17
const OP_GEM_INLAY = 11;                   // chunk-XO7GRDPU r.GemInlay
const OP_SYNTH = 5;                        // r.Synth
const OP_GEM_MERGE = 8;                    // r.GemMerge
const OP_GEM_MERGE_ALL = 16;               // r.GemMergeAll (the "all of this gem in the bag" box)
const OP_GEM_ADVANCE = 18;                 // r.GemAdvance

// Body sizes from the client writers (main.js store: start() i16,i32,u8 = 7; innate() i16,i32 = 6;
// gemInlay() i16,i32,i16,i32 = 12; gemRemove() i16,i32,u8 = 7; ascendInfo() i32,i16 = 6;
// ascend() i32,i16,i32 = 10), checked in both the readable and the obfuscated build 7c1bebf98598 main.js.
const SIZES = {
  [C_STRENGTHEN]: 7, [C_REROLL]: 7, [C_INNATE]: 6,
  [C_GEM_INLAY]: 12, [C_GEM_REMOVE]: 7, [C_ASCEND_INFO]: 6, [C_ASCEND]: 10,
  [C_GEM_MERGE]: 7, [C_GEM_ADVANCE]: 2, [C_SYNTH]: 8, [C_ASCEND_TIP]: 3,
  // C_INFO (700) and C_AGREE (708) are already registered by the Đồ Đằng block in codec.cjs.
};

// opt / gem attribute type -> the stat key this server adds in combat. Numbered like the client's
// tooltip table (chunk-JDZN5XQZ rt: attack 1, defence 2, crit 3, dodge 4, hp 7, mp 8, sp 9), which
// draws an opt line only when its type is in that table.
const TYPE_STAT = { 1: "atk", 2: "def", 3: "crit", 4: "dodge", 7: "hp", 8: "mp", 9: "pp" };
// Saves made before the numbering above stored hp as 5 and mp as 6. Neither is a client opt type, so
// they can be renamed in place without guessing. The old 7 (pp) cannot be told apart from a captured
// preset hp line (also 7), so it is left as is and now counts as hp, which is what the client shows.
const LEGACY_TYPE = { 5: 7, 6: 8 };
function normalizeAttrTypes(it) {
  for (const o of it?.opts || []) if (LEGACY_TYPE[o?.type]) o.type = LEGACY_TYPE[o.type];
  // A gem's type always follows the catalog entry of its id.
  for (const g of it?.gems || []) { const info = gemInfo(g?.id); if (info && g.type !== info.type) g.type = info.type; }
}

// Gem ids are 6000 + tier x 100 + kind (6101-6106 tier 1 ... 6701-6706 tier 7, the item catalog names
// them "loại 1".."loại 7"). The data file only lists tier 1, so a higher tier takes the tier-1 entry of
// its kind with the value scaled by the tier. LOCAL: the original gem values were not captured.
const GEM_MAX_TIER = 7;
const gemTier = (id) => Math.floor((id - 6000) / 100);
const gemId = (tier, kind) => 6000 + tier * 100 + kind;
function gemInfo(id) {
  if (cfg.gems.catalog[id]) return cfg.gems.catalog[id];
  if (!Number.isInteger(id)) return null;
  const tier = gemTier(id), base = cfg.gems.catalog[gemId(1, id % 100)];
  if (!base || tier < 2 || tier > GEM_MAX_TIER || !defsById.has(id)) return null;
  return { type: base.type, val: base.val * tier, name: defsById.get(id).name };
}
// Hợp thành (C709) joins GEM_MERGE_COUNT gems of tiers 1-5 into one of the next tier; Tiến giai (C712)
// turns a tier-6 gem into tier 7 with Ngọc Tỉ Thuần (the client's Jade material, 9119). The client says
// "3 gems" and "tier 6"; the jade count, the 100% rate and the free Chân khí cost are LOCAL.
const GEM_MERGE_COUNT = 3;
const GEM_MERGE_TOP = 5;
const GEM_JADE = 9119;
const GEM_JADE_COUNT = 1;

const clampInt = (n, lo, hi) => Math.max(lo, Math.min(hi, Math.floor(Number(n) || 0)));
const cum = (arr, n) => { let s = 0; for (let i = 0; i < n && i < arr.length; i++) s += arr[i] || 0; return s; };
// Enhancement level is encoded as an array of that many 1-bytes (LOCAL, see the data file comment):
// a client that counts stars and one that sums their values both read the same level.
// Current enhancement level = lit stars only (client At(): counts entries > 0; chunk-JDZN5XQZ). star11
// is a separate flag added to the COMBAT star count, not to this (the strengthen flow tracks level here).
const starLevel = (it) => (Array.isArray(it?.stars) ? it.stars.filter((s) => s > 0).length : 0);
const setStarLevel = (it, level) => { if (level > 0) it.stars = Array(level).fill(1); else delete it.stars; };
const gradeOf = (d) => d?.limitGrade || d?.grade || 1;

// Bows and Động Tiêu carry position 19 in the original S240 but are the weapon panel's items, used up by
// weapon.use (inventory.cjs routes their C261 there); they are never worn, so never forged here.
const weaponTable = require("../../../resolved-data/client-data/weapon.json");
const WEAPON_PANEL_ITEMS = new Set([...weaponTable.bow, ...weaponTable.dongxiao].map((row) => row.itemId));
function wearable(it) {
  const d = defsById.get(it?.id);
  return !!d && d.kind === 2 && d.position > 0 && d.position < 21 && !WEAPON_PANEL_ITEMS.has(d.id);
}

// ---- Stat bonuses that reach combat (gameplay.cjs stats() folds these into gear/passive) --------
// The client's tooltip (chunk-JDZN5XQZ $t) shows the Cường hóa gain of every base stat as
// trunc(base x stars x 0.291), stars = the lit stars of the instance. When the definition has real base
// stats (captured / project data, docs/ITEM-STATS-CAPTURE.md) the server grants exactly that, so what the
// tooltip shows is what combat uses. A definition whose base stats are all 0 (no capture yet) keeps the
// LOCAL curves of equip-upgrade.json, otherwise strengthening it would do nothing at all.
const BASE_KEYS = [["attack", "atk"], ["defence", "def"], ["crit", "crit"], ["dodge", "dodge"], ["hp", "hp"], ["mp", "mp"], ["sp", "pp"]];
const STAR_FACTOR = 0.291;
const hasBase = (d) => BASE_KEYS.some(([k]) => (d?.[k] || 0) > 0);
function starBonus(d, level) {
  const s = cfg.strengthen, out = { atk: 0, def: 0, hp: 0, crit: 0, dodge: 0, mp: 0, pp: 0 };
  if (level <= 0) return out;
  if (hasBase(d)) {
    for (const [k, stat] of BASE_KEYS) if ((d[k] || 0) > 0) out[stat] = Math.trunc(d[k] * level * STAR_FACTOR);
    return out;
  }
  // LOCAL fallback by slot, since there is no base stat to scale: weapons (1-2) take the attack track,
  // clothing (3-6) the defence track, and every piece the HP track.
  out.hp = cum(s.hpInc, level);
  if (d.position === 1 || d.position === 2) out.atk = cum(s.atkInc, level);
  else if (d.position >= 3 && d.position <= 6) out.def = cum(s.defInc, level);
  return out;
}
// Thiên sinh: the client ($t, chunk-JDZN5XQZ) adds ceil(base x innateLevel / 100) to EVERY base stat,
// exactly like Cường hóa scales by 0.291. Fall back to the LOCAL crit/dodge/hp curves only for a
// definition with no captured base stats (so an uncaptured item still gains something).
function innateBonus(d, level) {
  const out = { atk: 0, def: 0, crit: 0, dodge: 0, hp: 0, mp: 0, pp: 0 };
  if (level <= 0) return out;
  if (hasBase(d)) {
    for (const [k, stat] of BASE_KEYS) if ((d[k] || 0) > 0) out[stat] = Math.ceil((d[k] * level) / 100);
    return out;
  }
  const n = cfg.innate;
  (out.crit = cum(n.critInc, level)), (out.dodge = cum(n.dodgeInc, level)), (out.hp = cum(n.hpInc, level));
  return out;
}
function ascendBonus(level) {
  const a = cfg.ascend;
  return { atk: cum(a.atkInc, level), def: cum(a.defInc, level), hp: cum(a.hpInc, level) };
}
function bonuses(role) {
  const out = { atk: 0, def: 0, hp: 0, crit: 0, dodge: 0, mp: 0, pp: 0 };
  const add = (type, val) => { const k = TYPE_STAT[type]; if (k) out[k] += Math.max(0, val || 0); };
  for (const it of role?.inventory?.slots || []) {
    normalizeAttrTypes(it); // idempotent; renames pre-numbering saves the first time stats are read
    if (it.slot >= 100) continue; // worn gear only
    const d = defsById.get(it.id);
    if (!d || d.kind !== 2) continue;
    const lv = Math.min(starLevel(it), cfg.strengthen.maxLevel) + (it.star11 ? 1 : 0);
    if (lv > 0) { const g = starBonus(d, lv); for (const k of Object.keys(g)) out[k] += g[k]; }
    for (const o of it.opts || []) add(o.type, o.val);
    for (const g of it.gems || []) add(g.type, g.val);
    const inn = Math.min(it.innate || 0, cfg.innate.maxLevel);
    if (inn > 0) { const g = innateBonus(d, inn); for (const k of Object.keys(g)) out[k] += g[k]; }
    const asc = Math.min(it.ascend || 0, cfg.ascend.maxLevel);
    if (asc > 0) { const g = ascendBonus(asc); out.atk += g.atk; out.def += g.def; out.hp += g.hp; }
  }
  return out;
}

// ---- Pure helpers an admin edit (and these flows) write through ---------------------------------
function setStars(it, level) {
  if (!wearable(it)) return "Vật phẩm không phải trang bị nhân vật.";
  setStarLevel(it, clampInt(level, 0, cfg.strengthen.maxLevel));
  return null;
}
function setInnate(it, level) {
  if (!wearable(it)) return "Vật phẩm không phải trang bị nhân vật.";
  const v = clampInt(level, 0, cfg.innate.maxLevel);
  if (v > 0) it.innate = v; else delete it.innate;
  return null;
}
function setAscend(it, level) {
  if (!wearable(it)) return "Vật phẩm không phải trang bị nhân vật.";
  const v = clampInt(level, 0, cfg.ascend.maxLevel);
  if (v > 0) it.ascend = v; else delete it.ascend;
  return null;
}
function setOpts(it, lines) {
  if (!wearable(it)) return "Vật phẩm không phải trang bị nhân vật.";
  if (!Array.isArray(lines)) return "Danh sách thuộc tính không hợp lệ.";
  if (lines.length > 8) return "Tối đa 8 dòng thuộc tính.";
  const out = [];
  for (const l of lines) {
    const type = clampInt(l?.type, 1, 9);
    if (!TYPE_STAT[type]) return "Loại thuộc tính không hợp lệ (1-4, 7-9).";
    out.push({ type, val: clampInt(l?.val, 0, 1_000_000) });
  }
  if (out.length) it.opts = out; else delete it.opts;
  return null;
}
function setGems(it, gems) {
  if (!wearable(it)) return "Vật phẩm không phải trang bị nhân vật.";
  if (!Array.isArray(gems)) return "Danh sách đá quý không hợp lệ.";
  if (gems.length > cfg.gems.maxSockets) return `Tối đa ${cfg.gems.maxSockets} đá quý.`;
  const out = [];
  for (const g of gems) {
    const id = clampInt(g?.id ?? g, 1, 2 ** 31 - 1);
    const info = gemInfo(id);
    if (!info) return `Không phải đá quý khảm được (ví dụ 6101-6106).`;
    out.push({ id, type: info.type, val: info.val });
  }
  if (out.length) it.gems = out; else delete it.gems;
  return null;
}

module.exports = function createEquipUpgrade({
  send, save, inventory, self, sheet, resources, random = Math.random,
}) {
  const notice = (ws, s) => send(ws, 112, (w) => w.u8(1).str(s));
  const bag = (r) => r.inventory?.slots || [];
  const itemAt = (r, slot) => bag(r).find((it) => it.slot === slot);
  const bagCount = (r, id) => bag(r).filter((it) => it.slot >= 100 && it.id === id).reduce((n, it) => n + (it.count || 0), 0);
  function spend(r, id, count) {
    let left = count;
    for (const it of bag(r)) { if (it.slot < 100 || it.id !== id || left <= 0) continue; const n = Math.min(it.count, left); it.count -= n; left -= n; }
    r.inventory.slots = bag(r).filter((it) => it.count > 0);
    return left === 0;
  }
  const refresh = (ws) => { inventory?.snapshot?.(ws); inventory?.body?.(ws); self?.(ws); sheet?.(ws); resources?.(ws); };
  const result = (ws, op, ok, slot) => send(ws, S_RESULT, (w) => w.u8(op).u8(ok ? 1 : 0).i16(slot));

  // ---- S720 Info: what the panel shows for the loaded item -------------------------------------
  // `rate` here is per ten-thousand (the unit the data file and the roll use); sendInfo converts it.
  function infoFor(it, op) {
    if (op === OP_STRENGTHEN) {
      const s = cfg.strengthen, lv = Math.min(starLevel(it), s.maxLevel);
      const max = lv >= s.maxLevel;
      return { rate: max ? 0 : s.rate[lv], cost: max ? 0 : s.copper[lv], material: s.material, count: max ? 0 : s.materialCount[lv], extra: lv };
    }
    if (op === OP_REROLL) {
      return { rate: 10000, cost: cfg.reroll.copper, material: cfg.reroll.material, count: cfg.reroll.materialCount, extra: (it?.opts || []).length };
    }
    if (op === OP_INNATE) {
      const n = cfg.innate, lv = Math.min(it?.innate || 0, n.maxLevel), max = lv >= n.maxLevel;
      return { rate: max ? 0 : n.rate[lv], cost: max ? 0 : n.copper[lv], material: n.material, count: max ? 0 : n.materialCount[lv], extra: lv };
    }
    if (op === OP_ASCEND) {
      const a = cfg.ascend, lv = Math.min(it?.ascend || 0, a.maxLevel), max = lv >= a.maxLevel;
      return { rate: max ? 0 : a.rate[lv], cost: max ? 0 : a.copper[lv], material: ascendMaterial(lv).id, count: max ? 0 : a.materialCount[lv], extra: lv };
    }
    if (op === OP_GEM_INLAY) {
      return { rate: 10000, cost: 0, material: 0, count: 0, extra: (it?.gems || []).length };
    }
    return null;
  }
  function sendInfo(ws, slot, op) {
    const it = itemAt(ws.role, slot), info = infoFor(it, op);
    if (!info) return;
    // The client reads rate as a percent: it shows min(rate + crystals x 3, 100) + "%" (main.js 37867).
    send(ws, S_INFO, (w) => w.u8(op).i16(slot).i32(it && wearable(it) ? it.id : 0)
      .i32(Math.floor(info.rate / 100)).i32(info.cost).i32(info.material).i32(info.count).i32(0).i32(info.extra));
  }

  // ---- Thăng cấp panel: C716 -> S727, C717 -> S728 ----------------------------------------------
  const ascendPercent = (lv) => Math.floor((Math.min(lv, cfg.ascend.maxLevel) * 100) / cfg.ascend.maxLevel);
  // Below divinePercent the panel only lets the player pick the ancient iron, at or above it only the
  // divine one (main.js ascend panel: a picked iron that does not fit the percent is cleared).
  function ascendMaterial(lv) {
    const a = cfg.ascend;
    return ascendPercent(lv) >= a.divinePercent ? { id: a.divineIron, name: a.divineName } : { id: a.ancientIron, name: a.ancientName };
  }
  function ascendInfo(ws, itemId, slot) {
    const it = itemAt(ws.role, slot);
    if (!it || it.id !== itemId || !wearable(it)) { notice(ws, "Hãy chọn trang bị nhân vật để thăng cấp."); return; }
    const a = cfg.ascend, lv = Math.min(it.ascend || 0, a.maxLevel);
    // reward = the same item: this server raises its `ascend` byte (LOCAL, see the data file).
    send(ws, S_ASCEND_INFO, (w) => w.i32(it.id).i16(slot).u8(ascendPercent(lv)).i32(it.id).i32(lv >= a.maxLevel ? 0 : a.materialCount[lv]));
  }
  // The panel asks this right after S727 and draws the reward cell from the record: a copy of the item one
  // ascend level up, the stored item untouched. An empty or unfit slot gets no reply, which leaves the
  // client's plain reward icon in place (the record has no empty form).
  function ascendTip(ws, slot, kind) {
    const it = itemAt(ws.role, slot);
    if (kind !== ASCEND_TIP_KIND || !it || !wearable(it)) return;
    const next = { ...it, ascend: Math.min((it.ascend || 0) + 1, cfg.ascend.maxLevel) };
    send(ws, S_ASCEND_TIP, (w) => { w.i16(slot).u8(kind); inventory.writeItem(w, next); });
  }
  const ascendResult = (ws, itemId, slot, status) => send(ws, S_ASCEND_RESULT, (w) => w.i32(itemId).i16(slot).u8(status));
  function ascend(ws, itemId, slot, material) {
    const it = itemAt(ws.role, slot);
    if (!it || it.id !== itemId || !wearable(it)) { notice(ws, "Hãy chọn trang bị nhân vật để thăng cấp."); ascendResult(ws, itemId, slot, 0); return; }
    const lv = it.ascend || 0;
    if (lv >= cfg.ascend.maxLevel) { notice(ws, "Trang bị đã đạt cấp tối đa."); ascendResult(ws, itemId, slot, 2); return; }
    const mat = ascendMaterial(lv);
    if (material !== mat.id) { notice(ws, `Giai đoạn này cần dùng ${mat.name}.`); ascendResult(ws, itemId, slot, 0); return; }
    if (!levelled(ws, slot, OP_ASCEND, { ...cfg.ascend, material: mat.id, materialName: mat.name }, 0)) ascendResult(ws, itemId, slot, 0);
  }

  // ---- A levelled upgrade (strengthen / innate / ascend) --------------------------------------
  function levelled(ws, slot, op, spec, luckyCount) {
    const r = ws.role, it = itemAt(r, slot);
    if (!it || !wearable(it)) { notice(ws, cfg._putText || "Hãy bỏ trang bị vào ô."); return false; }
    const cur = op === OP_STRENGTHEN ? starLevel(it) : op === OP_INNATE ? (it.innate || 0) : (it.ascend || 0);
    if (cur >= spec.maxLevel) { notice(ws, "Trang bị đã đạt cấp tối đa."); return false; }
    const need = spec.materialCount[cur], copper = spec.copper[cur];
    if (bagCount(r, spec.material) < need) { notice(ws, `Không đủ ${spec.materialName} (cần ${need}).`); return false; }
    if ((r.copper || 0) < copper) { notice(ws, `Không đủ đồng (cần ${copper.toLocaleString("vi-VN")}).`); return false; }
    // Đá May Mắn (strengthen only) raises the success rate.
    let lucky = 0, rate = spec.rate[cur];
    if (op === OP_STRENGTHEN && luckyCount > 0) {
      lucky = Math.min(luckyCount, cfg.strengthen.luckyMax, bagCount(r, cfg.strengthen.luckyItem));
      rate = Math.min(10000, rate + lucky * cfg.strengthen.luckyBoost);
    }
    r.copper -= copper;
    spend(r, spec.material, need);
    if (lucky > 0) spend(r, cfg.strengthen.luckyItem, lucky);
    const ok = Math.floor(random() * 10000) < rate;
    if (ok) {
      if (op === OP_STRENGTHEN) setStarLevel(it, cur + 1);
      else if (op === OP_INNATE) it.innate = cur + 1;
      else it.ascend = cur + 1;
      notice(ws, upgradeName(op) + " thành công: " + (cur + 1) + ".");
    } else if (op === OP_STRENGTHEN && cur >= cfg.strengthen.safeLevel) {
      // High-level failure drops one level. The strengthen tab has no Hồn Phù option (only the engrave
      // tab offers it, as an opt-in), so no charm is spent here behind the player's back.
      setStarLevel(it, cur - 1); notice(ws, `${upgradeName(op)} thất bại, tụt xuống cấp ${cur - 1}.`);
    } else {
      notice(ws, upgradeName(op) + " thất bại, giữ nguyên cấp.");
    }
    save();
    refresh(ws);
    if (op === OP_ASCEND) {
      // S728: 2 closes the panel (top level reached), anything else makes it re-ask C716 and redraw.
      ascendResult(ws, it.id, slot, ok ? (cur + 1 >= spec.maxLevel ? 2 : 1) : 0);
      return true;
    }
    result(ws, op, ok, slot);
    sendInfo(ws, slot, op);
    return true;
  }
  const upgradeName = (op) => op === OP_STRENGTHEN ? "Cường hóa" : op === OP_INNATE ? "Thiên sinh" : op === OP_ASCEND ? "Thăng cấp" : "Nâng cấp";

  // ---- Tẩy luyện (reroll opts): roll -> S723 Confirm -> C708 Agree ------------------------------
  function rollOpts(d) {
    const rr = cfg.reroll, grade = gradeOf(d), scale = 1 + grade * rr.gradeScale;
    const n = rr.lines.min + Math.floor(random() * (rr.lines.max - rr.lines.min + 1));
    const types = rr.types.slice(), out = [];
    for (let i = 0; i < n && types.length; i++) {
      const type = types.splice(Math.floor(random() * types.length), 1)[0];
      const [lo, hi] = rr.valueByType[type] || [1, 1];
      out.push({ type, val: Math.max(1, Math.round((lo + random() * (hi - lo)) * scale)) });
    }
    return out;
  }
  function optMax(type) {
    const rr = cfg.reroll, [, hi] = rr.valueByType[type] || [1, 1];
    return Math.round(hi * (1 + rr.gradeScale));
  }
  function confirm(ws, slot, oldOpts, newOpts) {
    const list = (w, opts) => { w.u8(opts.length); for (const o of opts) w.u8(o.type).i32(o.val).i32(optMax(o.type)); };
    send(ws, S_CONFIRM, (w) => { w.u8(OP_REROLL).i16(slot); list(w, oldOpts); list(w, newOpts); });
  }
  function reroll(ws, slot) {
    const r = ws.role, it = itemAt(r, slot);
    ws.equipReroll = null;
    if (!it || !wearable(it)) { notice(ws, "Hãy bỏ trang bị vào ô."); result(ws, OP_REROLL, 0, slot); return; }
    const rr = cfg.reroll;
    if (bagCount(r, rr.material) < rr.materialCount) { notice(ws, `Không đủ ${rr.materialName} (cần ${rr.materialCount}).`); result(ws, OP_REROLL, 0, slot); return; }
    if ((r.copper || 0) < rr.copper) { notice(ws, `Không đủ đồng (cần ${rr.copper.toLocaleString("vi-VN")}).`); result(ws, OP_REROLL, 0, slot); return; }
    r.copper -= rr.copper;
    spend(r, rr.material, rr.materialCount);
    const fresh = rollOpts(defsById.get(it.id));
    ws.equipReroll = { slot, id: it.id, opts: fresh };
    save();
    confirm(ws, slot, it.opts || [], fresh);
  }
  function agree(ws, slot, yes) {
    const p = ws.equipReroll;
    ws.equipReroll = null;
    const it = itemAt(ws.role, slot);
    let applied = false;
    if (p && p.slot === slot && it && it.id === p.id && wearable(it)) {
      if (yes) { it.opts = p.opts; applied = true; notice(ws, "Tẩy luyện thành công, đã đổi thuộc tính mới."); }
      else notice(ws, "Giữ lại thuộc tính cũ.");
      save();
      refresh(ws);
    }
    result(ws, OP_REROLL, applied ? 1 : 0, slot);
    sendInfo(ws, slot, OP_REROLL);
  }

  // ---- Khảm ngọc (gem inlay / remove) ----------------------------------------------------------
  function gemInlay(ws, slot, gemId, gemSlot) {
    const r = ws.role, it = itemAt(r, slot);
    if (!it || !wearable(it)) { notice(ws, "Hãy bỏ trang bị vào ô."); result(ws, OP_GEM_INLAY, 0, slot); return; }
    const info = gemInfo(gemId);
    if (!info) { notice(ws, "Vật phẩm này không phải đá quý khảm được."); result(ws, OP_GEM_INLAY, 0, slot); return; }
    it.gems ||= [];
    if (it.gems.length >= cfg.gems.maxSockets) { notice(ws, `Trang bị đã khảm đủ ${cfg.gems.maxSockets} ô.`); result(ws, OP_GEM_INLAY, 0, slot); return; }
    if (!spend(r, gemId, 1)) { notice(ws, "Không có đá quý này trong túi."); result(ws, OP_GEM_INLAY, 0, slot); return; }
    void gemSlot; // the bag slot the gem was dragged from; spend() takes from any stack of that gem.
    // The gem fills the next free socket (LOCAL); the client re-reads the record.
    it.gems.push({ id: gemId, type: info.type, val: info.val });
    save();
    refresh(ws);
    result(ws, OP_GEM_INLAY, 1, slot);
    notice(ws, `Đã khảm ${info.name}.`);
  }
  function gemRemove(ws, slot, socket) {
    const r = ws.role, it = itemAt(r, slot);
    if (!it || !wearable(it) || !Array.isArray(it.gems) || socket < 0 || socket >= it.gems.length) { result(ws, OP_GEM_INLAY, 0, slot); return; }
    // Removal returns the gem to the bag (LOCAL; the panel text says it costs nothing). The bag must
    // take it first; a full bag leaves the gem in its socket.
    if (!inventory?.grant?.(r, it.gems[socket].id, 1)) { notice(ws, "Túi đã đầy, không thể tháo đá quý."); result(ws, OP_GEM_INLAY, 0, slot); return; }
    it.gems.splice(socket, 1);
    if (!it.gems.length) delete it.gems;
    save();
    refresh(ws);
    result(ws, OP_GEM_INLAY, 1, slot);
    notice(ws, "Đã tháo đá quý về túi.");
  }

  // ---- Hợp thành / Tiến giai đá quý (C709 merge -> S724, C712 advance -> S722) ----------------
  // The gem a panel may take next: merge goes up one tier from 1-5, advance only from 6 to 7.
  function gemNext(op, id) {
    if (!gemInfo(id)) return 0;
    const tier = gemTier(id), next = gemId(tier + 1, id % 100);
    const fits = op === OP_GEM_ADVANCE ? tier === GEM_MERGE_TOP + 1 : tier <= GEM_MERGE_TOP;
    return fits && gemInfo(next) ? next : 0;
  }
  function gemPanelInfo(ws, op, slot) {
    const it = itemAt(ws.role, slot), gem = it && it.slot >= 100 ? it.id : 0, reward = gem ? gemNext(op, gem) : 0;
    const advance = op === OP_GEM_ADVANCE;
    if (gem && !reward && !advance) notice(ws, "Đá quý này không thể hợp thành thêm.");
    send(ws, S_INFO, (w) => w.u8(op).i16(slot).i32(gem).i32(reward ? 100 : 0).i32(0)
      .i32(advance ? GEM_JADE : 0).i32(advance ? GEM_JADE_COUNT : GEM_MERGE_COUNT).i32(reward).i32(0));
  }
  // Takes `n` from the given stack only (the merge panel's single-stack mode).
  function spendStack(r, it, n) {
    it.count -= n;
    r.inventory.slots = bag(r).filter((x) => x.count > 0);
  }
  function gemMerge(ws, slot, itemId, all) {
    const r = ws.role, it = itemAt(r, slot);
    const reply = (ok, reward, made, remain, at) =>
      send(ws, S_GEM_MERGE, (w) => w.u8(ok ? 1 : 0).i32(reward).i16(made).i32(itemId).i16(0).i16(remain).i16(at));
    const fail = (text) => { notice(ws, text); reply(false, 0, 0, 0, slot); };
    if (!it || it.slot < 100 || it.id !== itemId || !gemInfo(itemId)) return fail("Hãy đặt đá quý vào ô.");
    const next = gemNext(OP_GEM_MERGE, itemId);
    if (!next) return fail("Đá quý này không thể hợp thành thêm.");
    const made = Math.floor((all ? bagCount(r, itemId) : it.count) / GEM_MERGE_COUNT), used = made * GEM_MERGE_COUNT;
    if (made < 1) return fail(`Cần ${GEM_MERGE_COUNT} viên đá quý cùng loại.`);
    if (all) spend(r, itemId, used); else spendStack(r, it, used);
    if (!inventory?.grant?.(r, next, made)) {
      inventory?.grant?.(r, itemId, used); // the stones just taken always fit back where they came from
      return fail("Túi đã đầy, không thể hợp thành.");
    }
    const left = bag(r).find((x) => x.slot >= 100 && x.id === itemId) || bag(r).find((x) => x.slot >= 100 && x.id === next);
    save();
    refresh(ws);
    reply(true, next, made, bagCount(r, itemId), left ? left.slot : 0);
    notice(ws, `Hợp thành thành công ${made} ${gemInfo(next).name}.`);
  }
  function gemAdvance(ws, slot) {
    const r = ws.role, it = itemAt(r, slot);
    const fail = (text) => { notice(ws, text); result(ws, OP_GEM_ADVANCE, false, slot); };
    const next = it && it.slot >= 100 ? gemNext(OP_GEM_ADVANCE, it.id) : 0;
    if (!next) return fail("Hãy đặt đá quý loại 6 vào ô.");
    if (bagCount(r, GEM_JADE) < GEM_JADE_COUNT) return fail(`Không đủ ${defsById.get(GEM_JADE)?.name || "Ngọc Tỉ Thuần"} (cần ${GEM_JADE_COUNT}).`);
    const from = it.id;
    spendStack(r, it, 1);
    if (!inventory?.grant?.(r, next, 1)) { inventory?.grant?.(r, from, 1); return fail("Túi đã đầy, không thể tiến giai."); }
    spend(r, GEM_JADE, GEM_JADE_COUNT);
    save();
    refresh(ws);
    result(ws, OP_GEM_ADVANCE, true, slot);
    notice(ws, `Tiến giai thành công: ${gemInfo(next).name}.`);
  }
  // Hợp thành trang bị has no captured upgrade table, so the panel is answered with a refusal instead
  // of being left busy.
  const SYNTH_CLOSED = "Máy chủ chưa mở chức năng hợp thành trang bị.";

  function handle(ws, id, b) {
    if (id === C_INFO) {
      if (b.length !== 7) throw Error("equip info length");
      const op = b[0];
      if ([OP_GEM_MERGE, OP_GEM_MERGE_ALL, OP_GEM_ADVANCE].includes(op)) { if (ws.ready) gemPanelInfo(ws, op, b.readInt16BE(1)); return true; }
      if (op === OP_SYNTH) { if (ws.ready) notice(ws, SYNTH_CLOSED); return true; }
      if (![OP_STRENGTHEN, OP_REROLL, OP_INNATE, OP_ASCEND, OP_GEM_INLAY].includes(op)) return false;
      if (ws.ready) sendInfo(ws, b.readInt16BE(1), op);
      return true;
    }
    if (id === C_AGREE) {
      if (b.length !== 4) throw Error("equip agree length");
      if (b[0] !== OP_REROLL) return false; // op 14 belongs to tuteng; others unused here
      if (ws.ready) agree(ws, b.readInt16BE(1), b[3] !== 0);
      return true;
    }
    if (![C_STRENGTHEN, C_REROLL, C_INNATE, C_ASCEND_INFO, C_ASCEND, C_GEM_INLAY, C_GEM_REMOVE, C_GEM_MERGE, C_GEM_ADVANCE, C_SYNTH, C_ASCEND_TIP].includes(id)) return false;
    if (b.length !== SIZES[id]) throw Error("equip packet length");
    if (!ws.ready) return true;
    if (id === C_GEM_MERGE) { gemMerge(ws, b.readInt16BE(0), b.readInt32BE(2), b[6] !== 0); return true; }
    if (id === C_GEM_ADVANCE) { gemAdvance(ws, b.readInt16BE(0)); return true; }
    if (id === C_SYNTH) { notice(ws, SYNTH_CLOSED); result(ws, OP_SYNTH, false, b.readInt16BE(0)); return true; }
    if (id === C_ASCEND_TIP) { ascendTip(ws, b.readInt16BE(0), b[2]); return true; }
    if (id === C_ASCEND_INFO) { ascendInfo(ws, b.readInt32BE(0), b.readInt16BE(4)); return true; }
    if (id === C_ASCEND) { ascend(ws, b.readInt32BE(0), b.readInt16BE(4), b.readInt32BE(6)); return true; }
    const slot = b.readInt16BE(0);
    if (id === C_STRENGTHEN) levelled(ws, slot, OP_STRENGTHEN, cfg.strengthen, b[6]);
    else if (id === C_INNATE) levelled(ws, slot, OP_INNATE, cfg.innate, 0);
    else if (id === C_REROLL) reroll(ws, slot);
    else if (id === C_GEM_INLAY) gemInlay(ws, slot, b.readInt32BE(8), b.readInt16BE(6));
    else if (id === C_GEM_REMOVE) gemRemove(ws, slot, b[6]);
    return true;
  }

  return {
    handle,
    bonuses,
    login(ws) { void ws; }, // the panels are opened by the client; nothing to push at login
    // direct hooks for admin / tests
    setStars, setInnate, setAscend, setOpts, setGems, starLevel,
    costOf: (op, level) => infoFor({ stars: Array(level || 0).fill(1), innate: level || 0, ascend: level || 0 }, op),
  };
};

// Pure exports (admin, tests, codec, docs read the same numbers).
module.exports.bonuses = bonuses;
module.exports.setStars = setStars;
module.exports.setInnate = setInnate;
module.exports.setAscend = setAscend;
module.exports.setOpts = setOpts;
module.exports.setGems = setGems;
module.exports.starLevel = starLevel;
module.exports.starBonus = starBonus;
module.exports.innateBonus = innateBonus;
module.exports.ascendBonus = ascendBonus;
module.exports.TYPE_STAT = TYPE_STAT;
module.exports.normalizeAttrTypes = normalizeAttrTypes;
module.exports.wearable = wearable;
module.exports.cfg = cfg;
module.exports.packets = {
  C_INFO, C_STRENGTHEN, C_REROLL, C_INNATE, C_AGREE, C_GEM_INLAY, C_GEM_REMOVE, C_ASCEND_INFO, C_ASCEND,
  C_GEM_MERGE, C_GEM_ADVANCE, C_SYNTH, C_ASCEND_TIP,
  S_INFO, S_RESULT, S_CONFIRM, S_ASCEND_INFO, S_ASCEND_RESULT, S_ASCEND_TIP, S_GEM_MERGE,
  OP_STRENGTHEN, OP_REROLL, OP_INNATE, OP_ASCEND, OP_GEM_INLAY, OP_SYNTH, OP_GEM_MERGE, OP_GEM_MERGE_ALL, OP_GEM_ADVANCE,
  sizes: SIZES,
};

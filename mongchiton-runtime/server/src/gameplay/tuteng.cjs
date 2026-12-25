// Đồ Đằng (Thẻ thay đổi thuộc tính Đồ Đằng / totem warpaint swap card).
// Wire layout read out of the original client, build 7c1bebf98598: the outbound/inbound
// opcode tables (`v_`, `sk`) and the two readers (`RG`, `BG`) are inline in main.js, the
// per-item storage (`cvType` / `cvVal`) is in the ItemStore reader in chunk-LTSCT4IL.
// See docs/PROTOCOL-DO-DANG.md.
const data = require("../../../resolved-data/client-data/tuteng.json");
const ledger = require("../monitoring/economy.cjs");
const text = data.text || {};
// The engrave panel's own Vietnamese strings live with the equip module's text table.
const equipText = require("../../../resolved-data/client-data/equip.json").text || {};
const defs = require("./inventory.cjs").itemDefinitions;

// Client opcodes. C = client -> server, S = server -> client.
const C_INFO = 1123; // v_.Info   0x463
const C_USE = 1124; // v_.Use    0x464
const S_OPEN = 1125; // sk.Open   0x465
const S_INFO = 1126; // sk.Info   0x466
const S_RESULT = 1127; // sk.Result 0x467

// Equipment engraving ("khắc chiến văn"), the operation that creates the warpaint in the
// first place. Packet ids `e`, op numbers `r` and material ids `x` all come out of
// chunk-XO7GRDPU.js; the bodies come from the equip store class in main.js.
const C_EQUIP_INFO = 700; // e.Info      u8 op · i16 slot · i32 extra
const C_ENGRAVE = 707; // e.Engrave   i16 slot · i32 material · u8 extra
const C_AGREE = 708; // e.Agree     u8 op · i16 slot · u8 yes
const S_EQUIP_INFO = 720; // t.Info
const S_BAR = 721; // t.Bar
const S_EQUIP_RESULT = 722; // t.Result
const S_CONFIRM = 723; // t.Confirm
const OP_ENGRAVE = 14; // r.Engrave
const MAT_TOTEM = 9108; // x.Totem      "Đồ Chiến Văn"
const MAT_SOUL = 1006; // x.SoulCharm  "Hồn Phù"

// Local balance: not one engrave odd or cost was captured, so these three curves are this
// server's own, flagged the same way the EXP and respawn formulas are. They are indexed by
// the warpaint's current whole percent (0 = the equipment carries none yet), so every step
// up costs more and succeeds less often — the "cảm giác nâng cấp" the owner asked for.
// Rates are per ten-thousand, the unit the captured weapon.json upgrade rows use.
const ENGRAVE_RATE = [9000, 7000, 5000, 3500, 2000, 1200];
const ENGRAVE_COPPER = [50000, 150000, 400000, 1000000, 2500000, 5000000];
const ENGRAVE_MATERIAL = [1, 2, 3, 5, 8, 12]; // Đồ Chiến Văn (9108) per attempt
const engraveStep = (value) =>
  Math.max(0, Math.min(ENGRAVE_RATE.length - 1, Math.floor(value) || 0));
// The captured strings carry the panel's own markup and $n placeholders.
const plain = (s) =>
  String(s || "")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/\$\d/g, "")
    .replace(/\s+/g, " ")
    .trim();

// `ik` in main.js: the four warpaints, in client order.
const KINDS = [1, 2, 3, 4];
const KIND_KEYS = {
  1: "#青龙战纹",
  2: "#朱雀战纹",
  3: "#白虎战纹",
  4: "#玄武战纹",
};
const FALLBACK_NAMES = {
  1: "Thanh Long Chiến",
  2: "Chu Tước Chiến",
  3: "Bạch Hổ Chiến",
  4: "Huyền Vũ Chiến",
};
const GUIDE_KEY =
  "TutengShuxingTihuankaPanel#玩家装备图腾属性达到梦幻满值忽视防御最高伤害反弹伤害减免攻击";
// The panel's own guide line is the only captured source for the per-warpaint caps:
// "(Bỏ qua phòng thủ 5%, phản đòn 4%, giảm đòn 4%, tăng tấn công 5%)", listed in the order
// the Chinese key spells out: ignore defence, reflect, reduction, attack.
const CAP_ORDER = [3, 2, 4, 1];
function readCaps() {
  const found = String(text[GUIDE_KEY] || "").match(/\d+(?=\s*%)/g) || [];
  const out = {};
  CAP_ORDER.forEach((kind, i) => {
    const v = Number.parseInt(found[i], 10);
    if (Number.isInteger(v) && v > 0) out[kind] = v;
  });
  return out;
}
const CAPS = readCaps();

const name = (kind) =>
  text[KIND_KEYS[kind]] || FALLBACK_NAMES[kind] || "Chiến Văn";
const cap = (kind) => CAPS[kind] || 0;
// `cvType` is the low six bits of the flag byte; 0x80 / 0x40 are chiến hồn and gem lock.
const attribute = (it) =>
  it ? { kind: (it.cvType || 0) & 0x3f, value: it.cvVal || 0 } : { kind: 0, value: 0 };
const maxed = (it) => {
  const a = attribute(it);
  return a.kind > 0 && cap(a.kind) > 0 && a.value >= cap(a.kind);
};
function wearable(it) {
  const d = defs.find((d) => d.id === it?.id);
  return !!d && d.kind === 2 && d.position > 0 && d.position < 21;
}
const itemName = (id) => defs.find((d) => d.id === id)?.name || "vật phẩm #" + id;
// Local balance: the original stacking rules for several worn warpaints were not captured,
// so the four percentages are simply summed over the worn gear.
function bonuses(r) {
  const out = { attackPct: 0, reflectPct: 0, ignoreDefPct: 0, reducePct: 0 };
  const keys = { 1: "attackPct", 2: "reflectPct", 3: "ignoreDefPct", 4: "reducePct" };
  for (const it of r?.inventory?.slots || []) {
    if (it.slot >= 100) continue;
    const a = attribute(it);
    if (keys[a.kind]) out[keys[a.kind]] += Math.max(0, Math.min(cap(a.kind), a.value));
  }
  return out;
}

module.exports = function createTuteng({
  send,
  save,
  inventory,
  // The item id of the replacement card is not in any captured table, so it stays a dep.
  // With 0 the local server performs the swap without consuming anything (local balance).
  cardItemId = 0,
  // Captured behaviour: "Thao tác thất bại, trang bị sẽ bị mất đi / Dùng Hồn Phù có thể giữ
  // lại trang bị". Kept as a dep so a server can soften it without touching the module.
  destroyOnFail = true,
  // The progress bar S721 wants a duration the capture does not carry. 0 = do not send it.
  barMs = 0,
  random = Math.random,
}) {
  const notice = (ws, s) => send(ws, 112, (w) => w.u8(1).str(s));
  const bag = (r) => r.inventory?.slots || [];
  const slotOf = (r, slot) =>
    slot >= 100 ? bag(r).find((it) => it.slot === slot) : undefined;
  const bagCount = (r, id) =>
    bag(r)
      .filter((it) => it.slot >= 100 && it.id === id)
      .reduce((n, it) => n + (it.count || 0), 0);
  function spend(r, id, count) {
    let left = count;
    for (const it of bag(r)) {
      if (it.slot < 100 || it.id !== id || left <= 0) continue;
      const n = Math.min(it.count, left);
      it.count -= n;
      left -= n;
    }
    r.inventory.slots = bag(r).filter((it) => it.count > 0);
    return left === 0;
  }

  function open(ws) {
    send(ws, S_OPEN, () => {});
  }
  function info(ws, slot, ok, kind) {
    send(ws, S_INFO, (w) => w.u8(ok ? 1 : 0).i16(slot).u8(kind || 0));
  }
  function result(ws, slot, ok) {
    send(ws, S_RESULT, (w) => w.u8(ok ? 1 : 0).i16(slot));
  }
  function consumeCard(r) {
    if (!cardItemId) return null;
    const it = bag(r).find((it) => it.id === cardItemId && it.count > 0);
    if (!it) return "Không có " + (text["#图腾属性替换卡"] || "Thẻ Đồ Đằng") + ".";
    it.count--;
    r.inventory.slots = bag(r).filter((v) => v.count > 0);
    return null;
  }
  function swap(ws, slot, kind) {
    const r = ws.role,
      it = slotOf(r, slot);
    if (!it || !wearable(it)) return text["#请放入装备"] || "Bỏ trang bị vào";
    if (!KINDS.includes(kind)) return "Chiến Văn không hợp lệ.";
    const a = attribute(it);
    if (a.kind === 0) return "Trang bị chưa có thuộc tính Đồ Đằng.";
    if (a.kind === kind)
      return text["#请替换其他属性战纹！"] || "Đổi Chiến văn thuộc tính khác!";
    if (!maxed(it))
      return (
        "Thuộc tính " +
        name(a.kind) +
        " chưa đạt tối đa (" +
        cap(a.kind) +
        "%), chưa thể dùng thẻ."
      );
    const err = consumeCard(r);
    if (err) return err;
    // Local balance: the swap keeps the attribute at the new warpaint's captured cap,
    // because the card is only usable on an already maxed attribute.
    it.cvType = kind;
    it.cvVal = cap(kind);
    save();
    inventory?.snapshot?.(ws);
    inventory?.body?.(ws);
    return null;
  }

  // ---- Engraving (khắc chiến văn): C700 op 14 / C707 / C708 op 14, S720-S723. --------
  // The captured panel text settles the rules the opcode tables do not:
  //   "Trang bị đã khắc chiến văn vẫn có thể khắc lại" — re-engraving is allowed;
  //   "Khắc thành công sẽ tạo thuộc tính ngẫu nhiên" — a success rolls a random warpaint;
  //   "Thuộc tính Chiến Văn cũ: $0  Thuộc tính Chiến Văn mới: $1  Đổi không?" — the result
  //   goes through the old/new Confirm (S723) and the player answers with C708.
  // Only the odds, the copper and the material counts above are local balance.
  const engraveCost = (value) => {
    const i = engraveStep(value);
    return { step: i, rate: ENGRAVE_RATE[i], copper: ENGRAVE_COPPER[i], count: ENGRAVE_MATERIAL[i] };
  };
  function engraveInfo(ws, slot) {
    const r = ws.role,
      it = slotOf(r, slot),
      ok = !!it && wearable(it);
    const c = engraveCost(attribute(it).value);
    send(ws, S_EQUIP_INFO, (w) =>
      w
        .u8(OP_ENGRAVE)
        .i16(slot)
        .i32(ok ? it.id : 0)
        .i32(c.rate)
        .i32(c.copper)
        .i32(MAT_TOTEM)
        .i32(c.count)
        .i32(0) // reward: a failed engrave refunds nothing
        .i32(0), // extra: the panel's use of this field for op 14 was not recovered
    );
  }
  function confirm(ws, slot, old, fresh) {
    send(ws, S_CONFIRM, (w) => {
      w.u8(OP_ENGRAVE).i16(slot);
      for (const a of [old, fresh]) {
        if (!a.kind) {
          w.u8(0);
          continue;
        }
        w.u8(1).u8(a.kind).i32(a.value).i32(cap(a.kind));
      }
    });
  }
  // Returns a Vietnamese error string, or a result object once the attempt is resolved.
  function engrave(ws, slot, material, extra) {
    const r = ws.role,
      it = slotOf(r, slot);
    ws.tutengEngrave = null;
    if (!it || !wearable(it)) return text["#请放入装备"] || "Bỏ trang bị vào";
    if (material && material !== MAT_TOTEM && material !== MAT_SOUL)
      return "Nguyên liệu khắc Chiến Văn không hợp lệ.";
    // The panel's only extra toggle is "Sử dụng Hồn Phù"; it keeps the gear on a failure.
    const protect = extra !== 0 || material === MAT_SOUL;
    const old = attribute(it),
      c = engraveCost(old.value);
    if (bagCount(r, MAT_TOTEM) < c.count)
      return "Không đủ " + itemName(MAT_TOTEM) + " (cần " + c.count + ").";
    if (protect && bagCount(r, MAT_SOUL) < 1)
      return "Không đủ " + itemName(MAT_SOUL) + ".";
    if ((r.copper || 0) < c.copper)
      return "Không đủ đồng (cần " + c.copper + ").";
    r.copper -= c.copper;
    ledger.sink(r, "upgrade", c.copper);
    spend(r, MAT_TOTEM, c.count);
    if (protect) spend(r, MAT_SOUL, 1);
    const roll = Math.floor(random() * 10000);
    if (roll >= c.rate) {
      const destroyed = !protect && destroyOnFail;
      if (destroyed) r.inventory.slots = bag(r).filter((v) => v !== it);
      save();
      inventory?.snapshot?.(ws);
      return { ok: false, destroyed, protect, cost: c };
    }
    // Captured: the new warpaint kind is random over the four. Local balance: its percent
    // climbs exactly one step toward that kind's captured cap, so the sampled cost curve
    // above reads as a progression instead of a lottery.
    const kind = KINDS[Math.floor(random() * KINDS.length)] || KINDS[0];
    const fresh = { kind, value: Math.max(1, Math.min(cap(kind), old.value + 1)) };
    ws.tutengEngrave = { slot, id: it.id, ...fresh };
    save();
    inventory?.snapshot?.(ws);
    return { ok: true, protect, old, fresh, cost: c };
  }
  // C708: the player answered the old/new Confirm window.
  function agree(ws, slot, yes) {
    const p = ws.tutengEngrave;
    ws.tutengEngrave = null;
    if (!p || p.slot !== slot) return false;
    if (!yes) return true; // kept the old warpaint; the materials are already spent
    const it = slotOf(ws.role, slot);
    if (!it || it.id !== p.id || !wearable(it)) return false;
    it.cvType = p.kind;
    it.cvVal = p.value;
    save();
    inventory?.snapshot?.(ws);
    inventory?.body?.(ws);
    return true;
  }
  function engraveHandle(ws, id, b) {
    const want = { [C_EQUIP_INFO]: 7, [C_ENGRAVE]: 7, [C_AGREE]: 4 }[id];
    if (b.length !== want) throw Error("tuteng packet length");
    // 700 and 708 are shared by the whole equip family (strengthen, restar, reroll, gems,
    // ascend ...). Only op 14 belongs here; the rest fall through to a future equip module.
    if (id !== C_ENGRAVE && b[0] !== OP_ENGRAVE) return false;
    if (!ws.ready) return true;
    if (id === C_EQUIP_INFO) {
      engraveInfo(ws, b.readInt16BE(1));
      return true;
    }
    if (id === C_AGREE) {
      const slot = b.readInt16BE(1),
        ok = agree(ws, slot, b[3] !== 0);
      send(ws, S_EQUIP_RESULT, (w) => w.u8(OP_ENGRAVE).u8(ok ? 1 : 0).i16(slot));
      if (ok && b[3] !== 0)
        notice(ws, plain(equipText["EquipZanWenKeHuaCanvas#成功装备绑定"]) ||
          "Khắc chiến văn thành công.");
      engraveInfo(ws, slot);
      return true;
    }
    const slot = b.readInt16BE(0),
      out = engrave(ws, slot, b.readInt32BE(2), b[6]);
    if (typeof out === "string") {
      notice(ws, out);
      send(ws, S_EQUIP_RESULT, (w) => w.u8(OP_ENGRAVE).u8(0).i16(slot));
      return true;
    }
    if (barMs > 0) send(ws, S_BAR, (w) => w.u8(OP_ENGRAVE).i32(barMs));
    if (!out.ok) {
      send(ws, S_EQUIP_RESULT, (w) => w.u8(OP_ENGRAVE).u8(0).i16(slot));
      notice(
        ws,
        out.destroyed
          ? plain(equipText["EquipZanWenKeHuaCanvas#战纹刻画失败"]) ||
              "Khắc chiến văn thất bại, trang bị đã mất."
          : "Khắc chiến văn thất bại, " + itemName(MAT_SOUL) + " đã giữ lại trang bị.",
      );
      engraveInfo(ws, slot);
      return true;
    }
    // Success goes to the Confirm window; C708 is what actually writes the attribute.
    confirm(ws, slot, out.old, out.fresh);
    return true;
  }

  function handle(ws, id, b) {
    if (id === C_EQUIP_INFO || id === C_ENGRAVE || id === C_AGREE)
      return engraveHandle(ws, id, b);
    if (id !== C_INFO && id !== C_USE) return false;
    if (b.length !== (id === C_INFO ? 2 : 3)) throw Error("tuteng packet length");
    if (!ws.ready) return true;
    const slot = b.readInt16BE(0);
    if (id === C_INFO) {
      const it = slotOf(ws.role, slot);
      if (!it || !wearable(it)) {
        info(ws, slot, false, 0);
        notice(ws, text["#请放入装备"] || "Bỏ trang bị vào");
        return true;
      }
      info(ws, slot, true, attribute(it).kind);
      return true;
    }
    const err = swap(ws, slot, b[2]);
    if (err) {
      notice(ws, err);
      result(ws, slot, false);
      return true;
    }
    // The client answers an ok result by re-asking for the slot, which reloads the panel.
    result(ws, slot, true);
    return true;
  }
  return {
    handle,
    open,
    info,
    attribute,
    bonuses,
    caps: () => ({ ...CAPS }),
    name,
    maxed,
    engrave,
    engraveCost,
    engraveInfo,
    agree,
    // Direct hook for an admin edit (and what the engrave path writes through).
    set(it, kind, value) {
      if (!KINDS.includes(kind)) return "Chiến Văn không hợp lệ.";
      const v = Math.max(1, Math.min(cap(kind), Math.floor(value || cap(kind))));
      it.cvType = kind;
      it.cvVal = v;
      return null;
    },
    clear(it) {
      delete it.cvType;
      delete it.cvVal;
    },
    use(ws, item) {
      if (!cardItemId || item.id !== cardItemId) return false;
      open(ws);
      return true;
    },
    login(ws) {
      void ws;
    },
  };
};
module.exports.attribute = attribute;
module.exports.bonuses = bonuses;
module.exports.caps = () => ({ ...CAPS });
module.exports.packets = {
  C_INFO,
  C_USE,
  S_OPEN,
  S_INFO,
  S_RESULT,
  C_EQUIP_INFO,
  C_ENGRAVE,
  C_AGREE,
  S_EQUIP_INFO,
  S_BAR,
  S_EQUIP_RESULT,
  S_CONFIRM,
  OP_ENGRAVE,
  sizes: {
    [C_INFO]: 2,
    [C_USE]: 3,
    [C_EQUIP_INFO]: 7,
    [C_ENGRAVE]: 7,
    [C_AGREE]: 4,
  },
};
module.exports.engrave = {
  MAT_TOTEM,
  MAT_SOUL,
  OP_ENGRAVE,
  // Local balance, indexed by the warpaint's current percent. See the comment at the top.
  RATE: ENGRAVE_RATE,
  COPPER: ENGRAVE_COPPER,
  MATERIAL: ENGRAVE_MATERIAL,
};

// Yến tiệc / Tiệc cưới (the wedding banquet). The "Tiệc cưới" tab and its gift / dine panels.
//
// Wire layout read out of the original client, build 7c1bebf98598: the `{name:"feast"}` store in
// src/main.js and the reply readers (`y` gifts, `v` view, `N` list) in src/chunk-HTKXDDLM.js.
// See docs/PROTOCOL-YEN-TIEC.md (and the "out of scope" note in docs/PROTOCOL-KET-HON.md).
//
// Balance data is resolved-data/client-data/feast.json (scene 20002, three banquet types with
// minCopper, tableIds). The gift / host amounts come from that table's captured panel text; the
// dine rewards, caps and cooldowns are LOCAL rules in server/data/feast-rules.json.
//
// Scope: this server has no scheduled-wedding event loop and no banquet-table NPC entities in scene
// 20002, so the full in-world event (tables you walk up to, the shared couple red-packet pool) is
// not modelled. A married player instead holds a standing banquet via host(); the list → give →
// dine flow then runs end to end over the real packets. What is skipped is documented in the proto.
const data = require("../../../resolved-data/client-data/feast.json");
const rules = require("../../data/feast-rules.json");
const ledger = require("../monitoring/economy.cjs");

const SCENE = data.sceneId || 20002;
const TYPES = (data.types || []).slice().sort((a, b) => a.type - b.type); // 1 Thường, 2 Phú Quý, 3 Quyền Thế
const TYPE_BY_ID = new Map(TYPES.map((t) => [t.type, t]));
const COUPLE_SKILLS = [6003, 6004]; // feast plugin `game.coupleSkill.ids` = [0x1773, 0x1774]
const T = (k) => data.text?.[k] || "";

// Client opcodes. C = client -> server, S = server -> client.
// Writers in src/chunk-HWS5PCAR.js (and m-hong-bao-64KNKZDC.js).
const C_HOST = 1160; // 0x488 u8 type, the three "#申请举办" (apply to host) buttons send type 1..3
const C_GIFTS = 1161; // 0x489 u8 page of the red-packet list
const C_INTERACT = 1162; // 0x48a i32 a, i32 b
const C_GIVE = 1163; // 0x48b i32 feastId, i32 copper (the "#送上红包" free amount, prefilled minCopper)
const C_DINE = 1164; // 0x48c i32 tableId (from the dine view)
const C_CLAIM = 1165; // 0x48d empty, "#领取" the couple's red packets
const C_LIST = 1166; // 0x48e u8 page
const C_SKILL = 1167; // 0x48f i32 skillId
const S_LEAD = 1175; // 0x497 u8 kind, i32 arg1, u8 type, u8 channel
const S_GIFTS = 1176; // 0x498 (reader y)
const S_VIEW = 1177; // 0x499 (reader v)
const S_LIST = 1178; // 0x49a (reader N)
const S_SKILL_CD = 1179; // 0x49b i32 skillId, u32 ms
const SIZES = { [C_HOST]: 1, [C_GIFTS]: 1, [C_INTERACT]: 8, [C_GIVE]: 8, [C_DINE]: 4, [C_CLAIM]: 0, [C_LIST]: 1, [C_SKILL]: 4 };

const STATE = { SOON: 0, LIVE: 1, DONE: 2 };
const ROWS_PER_PAGE = 8;

function dayKey(ts) {
  return new Date(ts + 7 * 3600000).toISOString().slice(0, 10); // UTC+7, as the mall's daily limits use
}
function init(r) {
  r.feast ||= { day: "", dineExp: 0, dineZhenqi: 0, servings: 0, gifts: [], cooldowns: {} };
  const f = r.feast;
  const day = dayKey(Date.now());
  if (f.day !== day) { f.day = day; f.dineExp = 0; f.dineZhenqi = 0; f.servings = 0; }
  if (!Array.isArray(f.gifts)) f.gifts = [];
  f.cooldowns ||= {};
  return f;
}

module.exports = function createFeast({
  send, save, roles = () => [], wedding = null, reward = () => 0,
  onChange = () => {}, onZhenqi = () => {}, now = Date.now, random = Math.random,
}) {
  const notice = (ws, s) => { if (s) send(ws, 112, (w) => w.u8(1).str(s)); };
  const role = (id) => roles().find((r) => r.id === id);
  // Active banquets, keyed by id. Ephemeral event state, not persisted (the event is transient).
  const banquets = new Map();
  let seq = 20002000;

  const typeName = (t) => TYPE_BY_ID.get(t)?.name || "";
  // Which tiers a player's couple may hold, gated by favor (250/2500/25000); wedding.feastTier gives
  // the count. Single players get none.
  function allowedTiers(r) {
    if (!wedding) return 0;
    const m = wedding.state ? wedding.state(r) : r.wedding;
    if (!m || !m.spouse) return 0;
    return wedding.feastTier ? wedding.feastTier(r) : 0;
  }

  function listRows() {
    return [...banquets.values()].sort((a, b) => a.start - b.start);
  }
  function list(ws, page) {
    const rows = listRows();
    const pages = Math.max(1, Math.ceil(rows.length / ROWS_PER_PAGE));
    const p = Math.max(1, Math.min(pages, page | 0 || 1));
    const slice = rows.slice((p - 1) * ROWS_PER_PAGE, p * ROWS_PER_PAGE);
    send(ws, S_LIST, (w) => {
      w.u8(p).u8(pages).u8(slice.length);
      for (const b of slice)
        w.i32(b.id).u8(b.type).f64(b.start).u8(b.state).str(b.groom || "").str(b.bride || "").u8(b.channel || 1);
    });
  }
  function gifts(ws, page = 1) {
    const f = init(ws.role);
    const rows = f.gifts;
    const pages = Math.max(1, Math.ceil(rows.length / ROWS_PER_PAGE));
    const p = Math.max(1, Math.min(pages, page | 0 || 1));
    const slice = rows.slice((p - 1) * ROWS_PER_PAGE, p * ROWS_PER_PAGE);
    const sum = rows.reduce((n, g) => n + (g.copper || 0), 0);
    const mine = rows.filter((g) => !g.claimed).reduce((n, g) => n + (g.copper || 0), 0);
    send(ws, S_GIFTS, (w) => {
      w.str(ws.role.name || "").i32(rows.length).f64(sum).f64(mine).u8(p).u8(pages).u8(slice.length);
      for (const g of slice)
        w.i32(g.id).str(g.fromName || "").u16(g.level || 1).u8(g.online ? 1 : 0).f64(g.copper || 0);
    });
  }

  function view(ws, banquet, gave) {
    const type = banquet.type, def = TYPE_BY_ID.get(type) || {};
    send(ws, S_VIEW, (w) =>
      w.i32(banquet.id).u8(type).i32(banquet.tableId || 0).str(banquet.groom || "")
        .u8(gave ? 1 : 0).i32(SCENE).i16(banquet.x || 0).i16(banquet.y || 0).i16(0)
        .i32(banquet.pool | 0).f64((rules.dine.expPerServing[type]) | 0)
        .i32((rules.dine.zhenqiPerServing[type]) | 0).i32(banquet.gifts | 0).i32(def.minCopper | 0));
  }
  // Has this player already given a red packet to this banquet? (lets them dine)
  const gaveTo = (r, banquet) => banquet.guests.has(r.id);

  // The guest types the amount; the panel prefills the banquet type's minCopper and caps the input
  // at 900,000,000.
  function give(ws, feastId, amount) {
    const r = ws.role, f = init(r);
    const banquet = banquets.get(feastId);
    if (!banquet) return notice(ws, "Tiệc cưới không còn.");
    const min = TYPE_BY_ID.get(banquet.type)?.minCopper | 0;
    if (!(amount >= min) || amount <= 0 || amount > 900000000) return notice(ws, "Lì xì tối thiểu " + min + " đồng.");
    const copper = amount;
    if ((r.copper || 0) < copper) return notice(ws, "Không đủ đồng.");
    f.attending = banquet.id;
    r.copper -= copper;
    banquet.pool += copper;
    banquet.gifts += 1;
    banquet.guests.add(r.id);
    // The lì xì lands in the host couple's claimable list.
    let owed = 0, host = null;
    for (const hostId of [banquet.hostId, banquet.spouseId].filter(Boolean)) {
      const h = role(hostId);
      if (!h) continue;
      const hf = init(h);
      hf.gifts.push({ id: ++seq, from: r.id, fromName: r.name || "", level: r.level || 1, online: true, copper: Math.floor(copper / 2) });
      owed += Math.floor(copper / 2);
      host ||= h;
    }
    // A player-to-player payment, not taxed; what no host can claim leaves the economy.
    ledger.escrow("feast", r, host, copper, copper - owed, "social");
    save();
    view(ws, banquet, true);
  }

  function dine(ws, banquet) {
    const r = ws.role, f = init(r);
    if (!gaveTo(r, banquet)) { view(ws, banquet, false); return; }
    if (f.servings >= rules.dine.servingsPerDay) { notice(ws, "Hôm nay bạn đã dùng đủ tiệc."); view(ws, banquet, true); return; }
    const key = "dine";
    if (now() < (f.cooldowns[key] || 0)) { view(ws, banquet, true); return; }
    f.cooldowns[key] = now() + rules.dine.cooldownMs;
    const exp = rules.dine.expPerServing[banquet.type] | 0;
    const zhenqi = rules.dine.zhenqiPerServing[banquet.type] | 0;
    reward(r, exp, 0, 'feast');
    r.zhenqi ||= { now: 0, max: 1000000 };
    r.zhenqi.now = Math.min(r.zhenqi.max, (r.zhenqi.now || 0) + zhenqi);
    f.dineExp += exp; f.dineZhenqi += zhenqi; f.servings += 1;
    save();
    onChange(ws); onZhenqi(ws);
    view(ws, banquet, true);
  }

  // Interact: (0, tableEntityId) sit/eat at a banquet; (weddingId, -1) open a banquet from the list.
  function interact(ws, a, b) {
    const r = ws.role;
    if (b === -1) {
      const banquet = banquets.get(a);
      if (!banquet) return notice(ws, "Tiệc cưới không còn.");
      init(r).attending = banquet.id;
      save();
      view(ws, banquet, gaveTo(r, banquet));
      return;
    }
    // a === 0, b === table/banquet id (the interact override sends the clicked entity id).
    const banquet = banquets.get(b) || (r.feast?.attending && banquets.get(r.feast.attending));
    if (!banquet) return notice(ws, "Không có tiệc cưới ở gần.");
    init(r).attending = banquet.id;
    dine(ws, banquet);
  }

  // Dine view → "eat": the client echoes the view's tableId. Tables are per banquet type, so prefer
  // the banquet this player is attending when its table matches.
  function dineTable(ws, tableId) {
    const r = ws.role;
    const cur = r.feast?.attending && banquets.get(r.feast.attending);
    const banquet = cur && (cur.tableId === tableId || cur.id === tableId) ? cur
      : listRows().find((b) => b.tableId === tableId || b.id === tableId);
    if (!banquet) return notice(ws, "Không có tiệc cưới ở gần.");
    init(r).attending = banquet.id;
    dine(ws, banquet);
  }

  // "#领取": pay out every red packet still unclaimed in this role's list.
  function claim(ws) {
    const r = ws.role, f = init(r);
    const open = f.gifts.filter((g) => !g.claimed);
    const sum = open.reduce((n, g) => n + (g.copper || 0), 0);
    if (!sum) return notice(ws, "Không có lì xì để nhận.");
    for (const g of open) g.claimed = true;
    r.copper = (r.copper || 0) + sum;
    ledger.release(r, sum);
    save();
    onChange(ws);
    notice(ws, "Đã nhận " + sum + " đồng lì xì.");
  }

  function skill(ws, skillId) {
    const r = ws.role, f = init(r);
    if (!COUPLE_SKILLS.includes(skillId)) return notice(ws, "Kỹ năng phu thê không hợp lệ.");
    const owned = wedding?.coupleSkills ? wedding.coupleSkills(r) : [];
    if (!owned.includes(skillId)) return notice(ws, "Chưa học kỹ năng phu thê này.");
    if (now() < (f.cooldowns[skillId] || 0)) return;
    const cd = rules.coupleSkillCooldownMs | 0;
    f.cooldowns[skillId] = now() + cd;
    save();
    send(ws, S_SKILL_CD, (w) => w.i32(skillId).u32(cd));
  }

  // A married player holds a standing banquet (C1160, or the module API). Returns null or an error.
  function host(ws, type) {
    const r = ws.role;
    const def = TYPE_BY_ID.get(type);
    if (!def) return "Loại tiệc cưới không hợp lệ.";
    const m = wedding?.state ? wedding.state(r) : r.wedding;
    if (!m || !m.spouse) return "Cần có phối ngẫu mới tổ chức được tiệc cưới.";
    if (allowedTiers(r) < type) return "Độ thân mật chưa đủ để tổ chức tiệc này.";
    // LOCAL: one standing banquet per couple at a time, so a repeated press is not charged again.
    if ([...banquets.values()].some((b) => [b.hostId, b.spouseId].includes(r.id)))
      return "Hai bạn đang có một tiệc cưới.";
    const cost = rules.hostCopper[type] | 0;
    if ((r.copper || 0) < cost) return "Không đủ đồng để tổ chức tiệc cưới.";
    r.copper -= cost;
    ledger.sink(r, "social", cost);
    const banquet = {
      id: ++seq, type, hostId: r.id, spouseId: m.spouse,
      groom: m.husband || r.name || "", bride: m.wife || m.spouseName || "",
      channel: 1, start: now(), state: STATE.LIVE, pool: 0, gifts: 0,
      sceneId: SCENE, tableId: def.tableId || 0, x: 0, y: 0, guests: new Set(),
    };
    banquets.set(banquet.id, banquet);
    init(r).attending = banquet.id;
    save();
    return null;
  }

  function handle(ws, id, b) {
    if (!(id in SIZES)) return false;
    if (b.length !== SIZES[id]) throw Error("feast packet length");
    if (!ws.ready) return true;
    init(ws.role);
    if (id === C_HOST) {
      const err = host(ws, b[0]);
      if (err) notice(ws, err);
      else { notice(ws, "Đã tổ chức " + typeName(b[0]) + "."); list(ws, 1); }
    }
    else if (id === C_GIFTS) gifts(ws, b[0]);
    else if (id === C_GIVE) give(ws, b.readInt32BE(0), b.readInt32BE(4));
    else if (id === C_DINE) dineTable(ws, b.readInt32BE(0));
    else if (id === C_CLAIM) claim(ws);
    else if (id === C_INTERACT) interact(ws, b.readInt32BE(0), b.readInt32BE(4));
    else if (id === C_LIST) list(ws, b[0]);
    else if (id === C_SKILL) skill(ws, b.readInt32BE(0));
    return true;
  }

  return {
    init, handle, host, list, gifts, banquets,
    allowedTiers,
    coupleSkills: COUPLE_SKILLS.slice(),
    login(ws) {
      const f = init(ws.role);
      // Reminder lead (kind 1) if the couple has an unclaimed red packet waiting.
      if (f.gifts.some((g) => !g.claimed)) send(ws, S_LEAD, (w) => w.u8(1).i32(0).u8(0).u8(0));
    },
    logout() {},
  };
};
module.exports.init = init;
module.exports.TYPES = TYPES;
module.exports.SCENE = SCENE;
module.exports.COUPLE_SKILLS = COUPLE_SKILLS;
module.exports.packets = {
  C_HOST, C_GIFTS, C_INTERACT, C_GIVE, C_DINE, C_CLAIM, C_LIST, C_SKILL,
  S_LEAD, S_GIFTS, S_VIEW, S_LIST, S_SKILL_CD,
  sizes: SIZES,
};

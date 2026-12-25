const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs/promises"), os = require("node:os"), path = require("node:path");
const { WebSocket } = require("ws");
const { Writer } = require("../src/network/codec.cjs");
const codec = require("../src/network/codec.cjs");
const createEquip = require("../src/gameplay/equip-upgrade.cjs");
const inventory = require("../src/gameplay/inventory.cjs");
const cfg = require("../data/equip-upgrade.json");

const WEAPON = 900101; // Kiếm Tân Thủ (local), position 1, attack 20
const ARMOR = 900102;  // Áo Tân Thủ (local), position 3, defence 12
const STONE = cfg.strengthen.material;  // 1001
const LUCKY = cfg.strengthen.luckyItem; // 1011
const SOUL_CHARM = 1006;                // Hồn Phù, the engrave tab's opt-in extra
const WASH = cfg.reroll.material;       // 1003
const INNATE = cfg.innate.material;     // 1021
const ASCEND = cfg.ascend.ancientIron;  // 9354
const DIVINE = cfg.ascend.divineIron;   // 9356

// ---- direct-module harness (same shape as tuteng.test.cjs) --------------------------------------
function harness(slots, opts = {}) {
  const packets = [];
  let saves = 0;
  const role = { level: 60, copper: 50_000_000, inventory: { pages: 1, slots, cooldown: 0 } };
  const ws = { ready: true, role };
  const grant = (r, id, n) => {
    const s = r.inventory.slots;
    const stack = s.find((it) => it.id === id && it.slot >= 100);
    if (stack) stack.count += n;
    else { let slot = 100; while (s.some((it) => it.slot === slot)) slot++; s.push({ slot, id, count: n }); }
    return true;
  };
  const m = createEquip({
    send: (w2, id, fn) => { const w = new Writer(); fn(w); packets.push({ id, b: w.bytes() }); },
    save: () => saves++,
    inventory: { snapshot: () => {}, body: () => {}, grant },
    self: () => {}, sheet: () => {}, resources: () => {},
    ...opts,
  });
  return {
    m, ws, role, packets,
    saves: () => saves,
    item: (slot) => role.inventory.slots.find((it) => it.slot === slot),
    count: (id) => role.inventory.slots.filter((it) => it.id === id && it.slot >= 100).reduce((n, it) => n + it.count, 0),
    last: (id) => packets.filter((p) => p.id === id).at(-1),
  };
}
const infoBody = (op, slot) => new Writer().u8(op).i16(slot).i32(0).bytes();
const startBody = (slot, material, extra) => new Writer().i16(slot).i32(material).u8(extra).bytes();
const agreeBody = (op, slot, yes) => new Writer().u8(op).i16(slot).u8(yes).bytes();
// The other writers, copied from the client store (main.js build 7c1bebf98598):
// innate(slot, itemId) i16,i32 · gemInlay(slot, itemId, gemBagSlot, gemId) i16,i32,i16,i32 ·
// ascend(itemId, slot, material) i32,i16,i32.
const innateBody = (slot, itemId) => new Writer().i16(slot).i32(itemId).bytes();
const inlayBody = (slot, itemId, gemSlot, gemId) => new Writer().i16(slot).i32(itemId).i16(gemSlot).i32(gemId).bytes();
const ascendBody = (itemId, slot, material) => new Writer().i32(itemId).i16(slot).i32(material).bytes();
// S720 Info: u8 op, i16 slot, i32 itemId, i32 rate, i32 cost, i32 material, i32 count, i32 reward, i32 extra
const readInfo = (b) => ({ op: b[0], slot: b.readInt16BE(1), itemId: b.readInt32BE(3), rate: b.readInt32BE(7), cost: b.readInt32BE(11), material: b.readInt32BE(15), count: b.readInt32BE(19), reward: b.readInt32BE(23), extra: b.readInt32BE(27) });
// S722 Result: u8 op, u8 ok, i16 slot
const readResult = (b) => ({ op: b[0], ok: b[1], slot: b.readInt16BE(2) });
// S723 Confirm: u8 op, i16 slot, then two lists of u8 n, n×(u8 type, i32 val, i32 max)
function readConfirm(b) {
  let o = 3; const list = () => { const n = b[o++]; const a = []; for (let i = 0; i < n; i++) { a.push({ type: b[o], val: b.readInt32BE(o + 1), max: b.readInt32BE(o + 5) }); o += 9; } return a; };
  return { op: b[0], slot: b.readInt16BE(1), old: list(), fresh: list() };
}

// ---- packet layout / validate -------------------------------------------------------------------
test("codec accepts each start packet at its client size and rejects a wrong size", () => {
  for (const [id, size] of [[701, 7], [703, 7], [704, 6], [710, 12], [711, 7], [716, 6], [717, 10], [1362, 3]]) {
    codec.validate(id, Buffer.alloc(size));
    for (const bad of [size - 1, size + 1]) assert.throws(() => codec.validate(id, Buffer.alloc(bad)), /length/, id + " at " + bad);
  }
  assert.equal(innateBody(3, ARMOR).length, 6);
  assert.equal(inlayBody(3, ARMOR, 100, 6101).length, 12);
  assert.equal(ascendBody(WEAPON, 1, ASCEND).length, 10);
  // Info (700) and Agree (708) are shared with Đồ Đằng and already registered.
  codec.validate(700, Buffer.alloc(7));
  codec.validate(708, Buffer.alloc(4));
});

test("instance record tail round-trips stars/opts/gems/innate/ascend", () => {
  const it = { slot: 1, id: WEAPON, count: 1, dur: 3, durMax: 10, innate: 2, ascend: 1, stars: [1, 1, 1], opts: [{ type: 1, val: 50 }, { type: 5, val: 200 }], gems: [{ id: 6101, type: 1, val: 30 }], cvType: 3, cvVal: 4 };
  const w = new Writer(); inventory.writeInstanceTail(w, it); const b = w.bytes();
  let o = 0;
  assert.equal(b.readInt32BE(o), 3); o += 4;          // dur
  assert.equal(b[o++], 2);                            // innate
  assert.equal(b[o++], 3);                            // nStars
  for (let i = 0; i < 3; i++) assert.equal(b[o++], 1);
  assert.equal(b[o++], 2);                            // nOpts
  assert.equal(b[o], 1); assert.equal(b.readInt32BE(o + 1), 50); o += 5;
  assert.equal(b[o], 5); assert.equal(b.readInt32BE(o + 1), 200); o += 5;
  assert.equal(b.readInt32BE(o), 10); o += 4;         // durMax
  assert.equal(b[o++], 1);                            // nGems
  assert.equal(b.readInt32BE(o), 6101); assert.equal(b[o + 4], 1); assert.equal(b.readInt32BE(o + 5), 30); o += 9;
  assert.equal(b[o++], 3);                            // cvFlags (cvType 3)
  assert.equal(b[o++], 4);                            // cvVal
  assert.equal(b[o++], 1);                            // ascend
  assert.equal(o, b.length);
});

test("a plain item's tail is byte-identical to the old fixed 27-byte layout", () => {
  const it = { slot: 100, id: WEAPON, count: 1, dur: 7, durMax: 10 };
  const w = new Writer(); inventory.writeInstanceTail(w, it);
  // old layout: i32 dur, u8 0, u8 0, u8 0, i32 durMax, u8 0, u8 cvType, u8 cvVal, u8 0
  const old = new Writer().i32(7).u8(0).u8(0).u8(0).i32(10).u8(0).u8(0).u8(0).u8(0).bytes();
  assert.deepEqual(w.bytes(), old);
});

// ---- Cường hóa (strengthen) ---------------------------------------------------------------------
test("strengthen info: cost rises and success rate falls with level", () => {
  const h = harness([{ slot: 1, id: WEAPON, count: 1 }]);
  h.m.handle(h.ws, 700, infoBody(1, 1));
  const at0 = readInfo(h.last(720).b);
  assert.equal(at0.rate, cfg.strengthen.rate[0] / 100, "S720 rate is a percent");
  assert.equal(at0.cost, cfg.strengthen.copper[0]);
  assert.equal(at0.material, STONE);
  // move the item to level 5 and re-ask
  h.item(1).stars = Array(5).fill(1);
  h.m.handle(h.ws, 700, infoBody(1, 1));
  const at5 = readInfo(h.last(720).b);
  assert.ok(at5.rate < at0.rate, "rate falls");
  assert.ok(at5.cost > at0.cost, "cost rises");
  assert.ok(at5.count >= at0.count, "material count rises");
});

test("a successful strengthen raises stars and the stat bonus; cost scales each level", () => {
  const h = harness([{ slot: 1, id: WEAPON, count: 1 }, { slot: 100, id: STONE, count: 100 }], { random: () => 0 });
  const before = h.role.copper, stones0 = h.count(STONE);
  h.m.handle(h.ws, 701, startBody(1, STONE, 0));
  assert.equal(createEquip.starLevel(h.item(1)), 1, "stars -> 1");
  assert.equal(readResult(h.last(722).b).ok, 1);
  assert.equal(h.role.copper, before - cfg.strengthen.copper[0]);
  assert.equal(h.count(STONE), stones0 - cfg.strengthen.materialCount[0]);
  // The weapon has a real base attack (20), so the gain is the client tooltip's trunc(base x stars x 0.291).
  const b1 = createEquip.bonuses(h.role).atk;
  assert.equal(b1, Math.trunc(20 * 1 * 0.291), "atk bonus = the tooltip's +1 gain");
  // climb to +5 and confirm the stat bonus follows the same formula
  for (let i = 0; i < 4; i++) h.m.handle(h.ws, 701, startBody(1, STONE, 0));
  assert.equal(createEquip.starLevel(h.item(1)), 5);
  assert.equal(createEquip.bonuses(h.role).atk, Math.trunc(20 * 5 * 0.291));
});

test("Cường hóa scales the definition's base stats like the client tooltip; zero-base gear keeps the LOCAL curves", () => {
  // Base stats > 0: every positive base stat gains trunc(base x level x 0.291), nothing else.
  const g = createEquip.starBonus({ attack: 35, defence: 0, hp: 100, crit: 8 }, 7);
  assert.deepEqual(g, { atk: Math.trunc(35 * 7 * 0.291), def: 0, hp: Math.trunc(100 * 7 * 0.291), crit: Math.trunc(8 * 7 * 0.291), dodge: 0, mp: 0, pp: 0 });
  // All-zero base (no capture yet): the LOCAL tracks by slot, so the forge still does something.
  const sum = (arr, n) => arr.slice(0, n).reduce((a, v) => a + v, 0);
  const weapon = createEquip.starBonus({ position: 1 }, 3), armour = createEquip.starBonus({ position: 4 }, 3), ring = createEquip.starBonus({ position: 9 }, 3);
  assert.equal(weapon.atk, sum(cfg.strengthen.atkInc, 3)); assert.equal(weapon.def, 0);
  assert.equal(armour.def, sum(cfg.strengthen.defInc, 3)); assert.equal(armour.atk, 0);
  assert.equal(ring.atk + ring.def, 0); assert.equal(ring.hp, sum(cfg.strengthen.hpInc, 3));
  assert.deepEqual(createEquip.starBonus({ attack: 50 }, 0), { atk: 0, def: 0, hp: 0, crit: 0, dodge: 0, mp: 0, pp: 0 });
});

test("bows and Động Tiêu are weapon-panel items, never forged as worn gear", () => {
  assert.equal(createEquip.wearable({ id: 114101 }), false);
  assert.equal(createEquip.wearable({ id: 118701 }), false);
  assert.equal(createEquip.wearable({ id: WEAPON }), true);
});

test("a failed strengthen: keeps the level below safeLevel, drops one at/above it, and never spends a Hồn Phù", () => {
  // below safeLevel: fail keeps the level
  const low = harness([{ slot: 1, id: WEAPON, count: 1, stars: [1, 1] }, { slot: 100, id: STONE, count: 100 }], { random: () => 0.9999 });
  low.m.handle(low.ws, 701, startBody(1, STONE, 0));
  assert.equal(createEquip.starLevel(low.item(1)), 2, "low-level failure keeps the level");
  assert.equal(readResult(low.last(722).b).ok, 0);
  // at safeLevel with no charm: drops one
  const drop = harness([{ slot: 1, id: WEAPON, count: 1, stars: Array(cfg.strengthen.safeLevel).fill(1) }, { slot: 100, id: STONE, count: 100 }], { random: () => 0.9999 });
  drop.m.handle(drop.ws, 701, startBody(1, STONE, 0));
  assert.equal(createEquip.starLevel(drop.item(1)), cfg.strengthen.safeLevel - 1, "high-level failure drops one");
  // at safeLevel holding a Hồn Phù: the strengthen tab offers no charm option, so it stays in the bag
  const held = harness([{ slot: 1, id: WEAPON, count: 1, stars: Array(cfg.strengthen.safeLevel).fill(1) }, { slot: 100, id: STONE, count: 100 }, { slot: 101, id: SOUL_CHARM, count: 1 }], { random: () => 0.9999 });
  held.m.handle(held.ws, 701, startBody(1, STONE, 0));
  assert.equal(createEquip.starLevel(held.item(1)), cfg.strengthen.safeLevel - 1, "the level still drops");
  assert.equal(held.count(SOUL_CHARM), 1, "the charm is not touched");
});

test("Đá May Mắn raises the success rate (C701 extra = crystals to spend)", () => {
  const lvl = 3, roll = 0.85, rollInt = Math.floor(roll * 10000);
  const base = cfg.strengthen.rate[lvl];
  assert.ok(rollInt >= base, "the chosen roll fails at the base rate");
  const need = Math.ceil((rollInt - base + 1) / cfg.strengthen.luckyBoost);
  // control: no crystals -> the pessimistic roll fails and the level is unchanged
  const no = harness([{ slot: 1, id: WEAPON, count: 1, stars: Array(lvl).fill(1) }, { slot: 100, id: STONE, count: 100 }], { random: () => roll });
  no.m.handle(no.ws, 701, startBody(1, STONE, 0));
  assert.equal(createEquip.starLevel(no.item(1)), lvl, "no crystals -> fails");
  // with the crystals the same roll clears the (boosted) rate
  const h = harness([{ slot: 1, id: WEAPON, count: 1, stars: Array(lvl).fill(1) }, { slot: 100, id: STONE, count: 100 }, { slot: 101, id: LUCKY, count: 20 }], { random: () => roll });
  h.m.handle(h.ws, 701, startBody(1, STONE, need));
  assert.equal(createEquip.starLevel(h.item(1)), lvl + 1, "lucky crystals pushed the roll over");
  assert.equal(h.count(LUCKY), 20 - need, "only the crystals needed were spent");
});

test("strengthen refuses and consumes nothing without the real stone in the bag", () => {
  const h = harness([{ slot: 1, id: WEAPON, count: 1 }], { random: () => 0 });
  const before = h.role.copper;
  h.m.handle(h.ws, 701, startBody(1, STONE, 0));
  assert.equal(createEquip.starLevel(h.item(1)), 0);
  assert.equal(h.role.copper, before, "no copper spent on a refusal");
});

// ---- Khảm ngọc (gems) ---------------------------------------------------------------------------
test("gem inlay writes a socket and remove returns the gem to the bag", () => {
  const h = harness([{ slot: 3, id: ARMOR, count: 1 }, { slot: 100, id: 6101, count: 1 }]);
  h.m.handle(h.ws, 710, inlayBody(3, ARMOR, 100, 6101));
  assert.deepEqual(h.item(3).gems, [{ id: 6101, type: cfg.gems.catalog["6101"].type, val: cfg.gems.catalog["6101"].val }]);
  assert.equal(h.count(6101), 0, "the gem left the bag");
  assert.equal(readResult(h.last(722).b).ok, 1);
  // the gem bonus reaches the stat sum
  assert.equal(createEquip.bonuses(h.role).atk, cfg.gems.catalog["6101"].val);
  // remove returns it
  h.m.handle(h.ws, 711, startBody(3, ARMOR, 0));
  assert.equal(h.item(3).gems, undefined, "socket cleared");
  assert.equal(h.count(6101), 1, "the gem came back to the bag");
});

test("gem inlay refuses a non-gem item id and a full item", () => {
  const h = harness([{ slot: 3, id: ARMOR, count: 1 }, { slot: 100, id: 9999, count: 1 }]);
  h.m.handle(h.ws, 710, inlayBody(3, ARMOR, 100, 9999));
  assert.equal(h.item(3).gems, undefined);
  assert.equal(readResult(h.last(722).b).ok, 0);
  // fill all sockets, then one more is refused
  const full = harness([{ slot: 3, id: ARMOR, count: 1, gems: Array(cfg.gems.maxSockets).fill({ id: 6101, type: 1, val: 30 }) }, { slot: 100, id: 6102, count: 1 }]);
  full.m.handle(full.ws, 710, inlayBody(3, ARMOR, 100, 6102));
  assert.equal(full.item(3).gems.length, cfg.gems.maxSockets, "no over-socketing");
  assert.equal(full.count(6102), 1, "the gem was not consumed");
});

// ---- Tẩy luyện (reroll opts) --------------------------------------------------------------------
test("reroll offers old vs new opts and the player keeps the new set with C708 yes", () => {
  const h = harness([{ slot: 3, id: ARMOR, count: 1, opts: [{ type: 7, val: 5 }] }, { slot: 100, id: WASH, count: 10 }], { random: () => 0 });
  const before = h.role.copper, stones0 = h.count(WASH);
  h.m.handle(h.ws, 703, startBody(3, WASH, 0));
  const conf = readConfirm(h.last(723).b);
  assert.equal(conf.op, cfg.reroll.op);
  assert.deepEqual(conf.old, [{ type: 7, val: 5, max: conf.old[0]?.max }]);
  assert.ok(conf.fresh.length >= cfg.reroll.lines.min, "a fresh set was rolled");
  assert.equal(h.role.copper, before - cfg.reroll.copper, "copper spent at roll time");
  assert.equal(h.count(WASH), stones0 - cfg.reroll.materialCount);
  // keep new
  h.m.handle(h.ws, 708, agreeBody(cfg.reroll.op, 3, 1));
  assert.deepEqual(h.item(3).opts.map((o) => o.type), conf.fresh.map((o) => o.type), "new opts applied");
  assert.equal(readResult(h.last(722).b).ok, 1);
});

test("reroll keeps the old opts with C708 no (materials still spent)", () => {
  const h = harness([{ slot: 3, id: ARMOR, count: 1, opts: [{ type: 2, val: 9 }] }, { slot: 100, id: WASH, count: 10 }], { random: () => 0 });
  h.m.handle(h.ws, 703, startBody(3, WASH, 0));
  h.m.handle(h.ws, 708, agreeBody(cfg.reroll.op, 3, 0));
  assert.deepEqual(h.item(3).opts, [{ type: 2, val: 9 }], "old opts kept");
  assert.equal(readResult(h.last(722).b).ok, 0);
});

// ---- Thiên sinh / Thăng cấp ---------------------------------------------------------------------
test("innate and ascend raise their instance bytes and feed the stat sum", () => {
  const inn = harness([{ slot: 3, id: ARMOR, count: 1 }, { slot: 100, id: INNATE, count: 10 }], { random: () => 0 });
  inn.m.handle(inn.ws, 704, innateBody(3, ARMOR));
  assert.equal(inn.item(3).innate, 1);
  // Thiên sinh scales the item's real base stats like the client ($t: ceil(base x level / 100)).
  // ARMOR (900102) has defence 12, so innate level 1 adds ceil(12/100)=1 to defence (not a flat crit curve).
  assert.equal(createEquip.bonuses(inn.role).def, Math.ceil((12 * 1) / 100));

  const asc = harness([{ slot: 1, id: WEAPON, count: 1 }, { slot: 100, id: ASCEND, count: 20 }], { random: () => 0 });
  asc.m.handle(asc.ws, 717, ascendBody(WEAPON, 1, ASCEND));
  assert.equal(asc.item(1).ascend, 1);
  assert.equal(createEquip.bonuses(asc.role).atk, cfg.ascend.atkInc[0]);
});

// ---- Thăng cấp panel (C716 -> S727, C717 -> S728) -----------------------------------------------
const ascendInfoBody = (itemId, slot) => new Writer().i32(itemId).i16(slot).bytes();
// S727: i32 itemId, i16 slot, u8 percent, i32 reward, i32 count · S728: i32 itemId, i16 slot, u8 status
const readAscendInfo = (b) => ({ itemId: b.readInt32BE(0), slot: b.readInt16BE(4), percent: b[6], reward: b.readInt32BE(7), count: b.readInt32BE(11), len: b.length });
const readAscendResult = (b) => ({ itemId: b.readInt32BE(0), slot: b.readInt16BE(4), status: b[6], len: b.length });

test("C716 answers S727 so the ascend panel opens", () => {
  const h = harness([{ slot: 1, id: WEAPON, count: 1, ascend: 2 }]);
  assert.equal(h.m.handle(h.ws, 716, ascendInfoBody(WEAPON, 1)), true);
  const info = readAscendInfo(h.last(727).b);
  assert.deepEqual(info, { itemId: WEAPON, slot: 1, percent: Math.floor(200 / cfg.ascend.maxLevel), reward: WEAPON, count: cfg.ascend.materialCount[2], len: 15 });
  // a stale item id (the slot now holds something else) is not answered
  const before = h.packets.filter((p) => p.id === 727).length;
  h.m.handle(h.ws, 716, ascendInfoBody(ARMOR, 1));
  assert.equal(h.packets.filter((p) => p.id === 727).length, before);
});

test("C717 spends the iron the panel allows and answers S728, closing the panel at the top level", () => {
  const max = cfg.ascend.maxLevel;
  const h = harness([{ slot: 1, id: WEAPON, count: 1 }, { slot: 100, id: ASCEND, count: 99 }, { slot: 101, id: DIVINE, count: 99 }], { random: () => 0 });
  // wrong iron for the stage: refused, nothing spent, panel re-asks (status 0)
  h.m.handle(h.ws, 717, ascendBody(WEAPON, 1, DIVINE));
  assert.equal(h.item(1).ascend, undefined);
  assert.equal(h.count(DIVINE), 99);
  assert.equal(readAscendResult(h.last(728).b).status, 0);
  assert.equal(h.packets.some((p) => p.id === 722), false, "the ascend panel never gets S722");
  for (let lv = 0; lv < max; lv++) {
    const percent = Math.floor((lv * 100) / max), iron = percent >= cfg.ascend.divinePercent ? DIVINE : ASCEND;
    const stock = h.count(iron);
    h.m.handle(h.ws, 717, ascendBody(WEAPON, 1, iron));
    assert.equal(h.item(1).ascend, lv + 1);
    assert.equal(h.count(iron), stock - cfg.ascend.materialCount[lv], `level ${lv} spends its iron`);
    const res = readAscendResult(h.last(728).b);
    assert.deepEqual(res, { itemId: WEAPON, slot: 1, status: lv + 1 >= max ? 2 : 1, len: 7 });
  }
  // a failed roll keeps the level and answers status 0
  const f = harness([{ slot: 1, id: WEAPON, count: 1 }, { slot: 100, id: ASCEND, count: 99 }], { random: () => 0.9999 });
  f.item(1).ascend = 1;
  f.m.handle(f.ws, 717, ascendBody(WEAPON, 1, ASCEND));
  assert.equal(f.item(1).ascend, 1);
  assert.equal(readAscendResult(f.last(728).b).status, 0);
});

// C1362: i16 slot, u8 kind (main.js ascendTip()). S1371: i16 slot, u8 kind, then the client's item record
// (chunk-LTSCT4IL `I`) for an item without the optional flag blocks.
const ascendTipBody = (slot, kind = 1) => new Writer().i16(slot).u8(kind).bytes();
function readAscendTip(b) {
  let o = 0;
  const u8 = () => b[o++], i16 = () => { const v = b.readInt16BE(o); o += 2; return v; }, i32 = () => { const v = b.readInt32BE(o); o += 4; return v; };
  const list = (read) => Array.from({ length: u8() }, read);
  const out = { slot: i16(), kind: u8() };
  const inst = (out.inst = { slot: i16(), id: i32(), count: i32(), quality: u8(), flags: u8(), dur: i32(), innate: u8() });
  inst.stars = list(u8);
  inst.opts = list(() => ({ type: u8(), val: i32() }));
  inst.durMax = i32();
  inst.gems = list(() => ({ id: i32(), type: u8(), val: i32() }));
  Object.assign(inst, { cvType: u8(), cvVal: u8(), ascend: u8() });
  out.rest = b.length - o;
  return out;
}

test("C1362 answers S1371 with the reward item one ascend level higher, leaving the stored item alone", () => {
  const { World } = require("../src/world/world.cjs");
  const packets = [], world = new World({ enter: () => {}, leave: () => {} });
  const worn = { slot: 1, id: WEAPON, count: 1, ascend: 2, stars: [1, 1], opts: [{ type: 1, val: 9 }], gems: [{ id: 6101, type: 1, val: 30 }] };
  const top = { slot: 3, id: ARMOR, count: 1, ascend: cfg.ascend.maxLevel };
  const ws = { ready: true, role: { id: 1, party: 1, level: 60, head: 10, scene: 20001, x: 90, y: 94, known: {}, inventory: { pages: 1, slots: [worn, top], cooldown: 0 } } };
  const g = require("../src/gameplay/gameplay.cjs")({ send: (p, id, fn) => { const w = new Writer(); fn(w); packets.push({ id, b: w.bytes() }); }, world, clients: new Set([ws]), save: () => {} });
  const tips = () => packets.filter((p) => p.id === 1371);
  try {
    g.init(ws.role);
    const stored = structuredClone(worn);
    g.equipUpgrade.handle(ws, 716, ascendInfoBody(WEAPON, 1));
    const info = readAscendInfo(packets.filter((p) => p.id === 727).at(-1).b);
    assert.equal(g.equipUpgrade.handle(ws, 1362, ascendTipBody(1)), true);
    const tip = readAscendTip(tips().at(-1).b);
    assert.equal(tip.slot, 1);
    assert.equal(tip.kind, 1);
    assert.equal(tip.inst.slot, 1);
    assert.equal(tip.inst.id, info.reward);
    assert.equal(tip.inst.ascend, stored.ascend + 1);
    assert.deepEqual(tip.inst.stars, stored.stars);
    assert.deepEqual(tip.inst.opts, stored.opts);
    assert.deepEqual(tip.inst.gems, stored.gems);
    assert.equal(tip.rest, 0, "the record is read to its last byte");
    assert.deepEqual(worn, stored, "a preview changes nothing");
    // the top level previews itself
    g.equipUpgrade.handle(ws, 1362, ascendTipBody(3));
    assert.equal(readAscendTip(tips().at(-1).b).inst.ascend, cfg.ascend.maxLevel);
    // empty slot and a kind the panel would ignore: consumed, not answered
    const before = tips().length;
    assert.equal(g.equipUpgrade.handle(ws, 1362, ascendTipBody(99)), true);
    assert.equal(g.equipUpgrade.handle(ws, 1362, ascendTipBody(1, 2)), true);
    assert.equal(tips().length, before);
    assert.throws(() => g.equipUpgrade.handle(ws, 1362, Buffer.alloc(2)), /length/);
  } finally { g.effects.close(); g.jump.close(); }
});

// ---- success rate on the wire -------------------------------------------------------------------
test("S720 sends every success rate as a percent and Đá May Mắn follows the client's +3% x 9 rule", () => {
  assert.equal(cfg.strengthen.luckyBoost, 300);
  assert.equal(cfg.strengthen.luckyMax, 9);
  const h = harness([{ slot: 1, id: WEAPON, count: 1, stars: Array(14).fill(1), innate: 3 }]);
  h.m.handle(h.ws, 700, infoBody(cfg.strengthen.op, 1));
  assert.equal(readInfo(h.last(720).b).rate, cfg.strengthen.rate[14] / 100);
  h.m.handle(h.ws, 700, infoBody(cfg.innate.op, 1));
  assert.equal(readInfo(h.last(720).b).rate, cfg.innate.rate[3] / 100);
  h.m.handle(h.ws, 700, infoBody(cfg.reroll.op, 1));
  assert.equal(readInfo(h.last(720).b).rate, 100);
  h.m.handle(h.ws, 700, infoBody(11, 1));
  assert.equal(readInfo(h.last(720).b).rate, 100);
  // ten crystals asked for: only nine are spent
  const l = harness([{ slot: 1, id: WEAPON, count: 1, stars: [1] }, { slot: 100, id: STONE, count: 9 }, { slot: 101, id: LUCKY, count: 20 }], { random: () => 0 });
  l.m.handle(l.ws, 701, startBody(1, STONE, 10));
  assert.equal(l.count(LUCKY), 11);
});

// ---- attribute numbering ------------------------------------------------------------------------
test("opt and gem types use the client numbering (hp 7, mp 8, sp 9)", () => {
  assert.deepEqual(createEquip.TYPE_STAT, { 1: "atk", 2: "def", 3: "crit", 4: "dodge", 7: "hp", 8: "mp", 9: "pp" });
  assert.equal(cfg.gems.catalog["6102"].type, 7);
  assert.equal(cfg.gems.catalog["6103"].type, 8);
  assert.deepEqual([...cfg.reroll.types].sort(), [1, 2, 3, 4, 7, 8, 9]);
  for (const t of cfg.reroll.types) assert.ok(cfg.reroll.valueByType[t], `value range for ${t}`);
  // every rolled line has a type the client tooltip draws
  let n = 0; const rnd = () => ((n = (n * 9301 + 49297) % 233280) / 233280);
  const h = harness([{ slot: 3, id: ARMOR, count: 1 }, { slot: 100, id: WASH, count: 50 }], { random: rnd });
  for (let i = 0; i < 20; i++) { h.m.handle(h.ws, 703, startBody(3, WASH, 0)); for (const o of readConfirm(h.last(723).b).fresh) assert.ok([1, 2, 3, 4, 7, 8, 9].includes(o.type), `type ${o.type}`); }
  // admin edits accept 7-9 and refuse 5/6
  const it = { slot: 1, id: WEAPON, count: 1 };
  assert.equal(createEquip.setOpts(it, [{ type: 9, val: 5 }]), null);
  assert.notEqual(createEquip.setOpts(it, [{ type: 5, val: 5 }]), null);
  // the gem bonus lands on the stat the tooltip names
  const role = { inventory: { slots: [{ slot: 3, id: ARMOR, count: 1, gems: [{ id: 6102, type: 7, val: 200 }], opts: [{ type: 9, val: 4 }, { type: 8, val: 6 }] }] } };
  const b = createEquip.bonuses(role);
  assert.equal(b.hp, 200); assert.equal(b.pp, 4); assert.equal(b.mp, 6);
});

test("saves from before the client numbering are renamed: opt hp 5 -> 7, mp 6 -> 8, gems follow their catalog id", () => {
  const it = { slot: 3, id: ARMOR, count: 1, opts: [{ type: 5, val: 100 }, { type: 6, val: 50 }, { type: 7, val: 9 }, { type: 1, val: 3 }], gems: [{ id: 6102, type: 5, val: 200 }, { id: 6103, type: 6, val: 100 }] };
  const role = { inventory: { slots: [it] } };
  const b = createEquip.bonuses(role);
  assert.deepEqual(it.opts.map((o) => o.type), [7, 8, 7, 1]);
  assert.deepEqual(it.gems.map((g) => g.type), [7, 8]);
  assert.equal(b.hp, 100 + 9 + 200); assert.equal(b.mp, 50 + 100);
  // idempotent
  createEquip.normalizeAttrTypes(it);
  assert.deepEqual(it.opts.map((o) => o.type), [7, 8, 7, 1]);
});

// ---- gem removal with a full bag ----------------------------------------------------------------
test("removing a gem into a full bag keeps it socketed and reports failure", () => {
  const h = harness([{ slot: 3, id: ARMOR, count: 1, gems: [{ id: 6102, type: 7, val: 200 }] }], { inventory: { snapshot: () => {}, body: () => {}, grant: () => false } });
  h.m.handle(h.ws, 711, startBody(3, ARMOR, 0));
  assert.deepEqual(h.item(3).gems, [{ id: 6102, type: 7, val: 200 }], "the gem stays in its socket");
  assert.equal(readResult(h.last(722).b).ok, 0);
  assert.equal(h.saves(), 0, "nothing changed");
  assert.match(h.last(112).b.subarray(3).toString(), /Túi đã đầy/);
});

// ---- persistence --------------------------------------------------------------------------------
test("stars/opts/gems/innate/ascend round-trip through JSON persistence", () => {
  const role = { inventory: { slots: [{ slot: 1, id: WEAPON, count: 1, stars: [1, 1, 1], ascend: 1 }, { slot: 3, id: ARMOR, count: 1, opts: [{ type: 2, val: 40 }], gems: [{ id: 6101, type: 1, val: 30 }], innate: 2 }] } };
  const before = createEquip.bonuses(role);
  const after = createEquip.bonuses(JSON.parse(JSON.stringify(role)));
  assert.deepEqual(after, before);
  assert.ok(before.atk > 0 && before.hp > 0);
});

// ---- admin edit ---------------------------------------------------------------------------------
test("admin equip-forge sets stars/opts/gems/innate/ascend on a worn item, validated", () => {
  const { ACTIONS, AdminError } = require("../src/admin/actions.cjs");
  const r = { inventory: { pages: 1, slots: [{ slot: 1, id: WEAPON, count: 1 }] } };
  const run = (body) => ACTIONS["equip-forge"].run(r, body, {});
  const msg = run({ slot: 1, stars: 7, innate: 3, ascend: 2, gems: [6101, 6102], opts: [{ type: 3, val: 12 }] });
  assert.match(msg, /cường hóa/);
  const it = r.inventory.slots[0];
  assert.equal(createEquip.starLevel(it), 7);
  assert.equal(it.innate, 3);
  assert.equal(it.ascend, 2);
  assert.equal(it.gems.length, 2);
  assert.deepEqual(it.opts, [{ type: 3, val: 12 }]);
  // validation rejects out-of-range, a non-gem id, an empty slot and a no-op
  assert.throws(() => run({ slot: 1, stars: 999 }), AdminError);
  assert.throws(() => run({ slot: 1, gems: [9999] }), AdminError);
  assert.throws(() => run({ slot: 99 }), AdminError);
  assert.throws(() => run({ slot: 1 }), AdminError);
});

// ---- the stat path actually reaches the sheet / combat (full gameplay factory) ------------------
test("an enhanced weapon raises atk in the character sheet (S113/S380)", () => {
  const { World } = require("../src/world/world.cjs");
  const packets = [], world = new World({ enter: () => {}, leave: () => {} });
  const ws = { ready: true, role: { id: 1, party: 1, level: 60, head: 10, scene: 20001, x: 90, y: 94, known: {}, inventory: { pages: 1, slots: [{ slot: 1, id: WEAPON, count: 1 }, { slot: 3, id: ARMOR, count: 1 }], cooldown: 0 } } };
  const g = require("../src/gameplay/gameplay.cjs")({ send: (p, id, fn) => { const w = new Writer(); fn(w); packets.push({ id, b: w.bytes() }); }, world, clients: new Set([ws]), save: () => {} });
  try {
    g.init(ws.role);
    ws.entity = { id: 1, scene: 20001, x: 90, y: 94, peer: ws };
    world.add(ws.entity);
    g.self(ws); g.sheet(ws);
    const atk113 = () => packets.filter((p) => p.id === 113).at(-1).b.readInt32BE(26);
    const atk380 = () => packets.filter((p) => p.id === 380).at(-1).b.readInt32BE(34);
    const base113 = atk113(), base380 = atk380();
    // +5 on the weapon
    assert.equal(g.equipUpgrade.setStars(ws.role.inventory.slots[0], 5), null);
    g.self(ws); g.sheet(ws);
    const gain = Math.trunc(20 * 5 * 0.291); // 900101 base attack 20, client tooltip formula
    assert.equal(atk113() - base113, gain, "S113 atk reflects the enhancement");
    assert.equal(atk380() - base380, gain, "S380 sheet atk reflects the enhancement");
  } finally { g.effects.close(); g.jump.close(); }
});

// ---- one enhance over the wire (spawning) -------------------------------------------------------
test("over the wire: an admin-equipped weapon is strengthened and the sheet updates", { timeout: 20000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mct-equip-"));
  const port = 42617, state = path.join(dir, "state.json");
  let child; const sockets = [];
  const frame = (id, body) => { const b = Buffer.alloc(6 + body.length); b.writeUInt16BE(b.length); b.writeInt32BE(id, 2); body.copy(b, 6); return b; };
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn) => { for (let i = 0; i < 200; i++) { if (fn()) return; await delay(10); } throw Error("timeout"); };
  const api = async (route, body) => (await fetch(`http://127.0.0.1:${port}/api/${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
  const admin = async (id, action, body) => (await fetch(`http://127.0.0.1:${port}/admin-api/roles/${id}/${action}`, { method: "POST", headers: { "content-type": "application/json", "x-vlcm-admin": "1" }, body: JSON.stringify(body) })).json();
  try {
    child = spawn(process.execPath, ["server/index.cjs"], { env: { ...process.env, OPEN_LOGIN: "1", ADMIN_LOCAL: "1", TRAINING_DUMMY: "1", MYSQL_URL: "", REDIS_URL: "", PORT: String(port), STATE_FILE: state, SAVE_INTERVAL_MS: "60000" }, stdio: ["ignore", "pipe", "pipe"] });
    await once(child.stdout, "data");
    const { token } = await api("login", { account: "an" });
    const { role } = await api("role/create", { token, name: "AnRen", party: 1, head: 10 });
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`); sockets.push(ws); await once(ws, "open");
    const messages = []; ws.on("message", (b) => messages.push(b));
    const hello = Buffer.alloc(8 + Buffer.byteLength(token)); hello.writeUInt16BE(3); hello.writeUInt16BE(Buffer.byteLength(token), 2); hello.write(token, 4); hello.writeInt32BE(role.id, 4 + Buffer.byteLength(token)); ws.send(frame(1, hello));
    await until(() => messages.some((b) => b.readInt32BE(2) === 102));
    const ready = Buffer.alloc(4); ready.writeInt32BE(20001); ws.send(frame(2, ready));
    await until(() => messages.some((b) => b.readInt32BE(2) === 103));
    // admin-equip a weapon, hand over strengthen stones and copper (role is online -> refresh pushes 380)
    assert.equal((await admin(role.id, "item-add", { itemId: WEAPON, equip: true })).ok, true);
    assert.equal((await admin(role.id, "item-add", { itemId: STONE, count: 10 })).ok, true);
    assert.equal((await admin(role.id, "basic", { copper: 10_000_000 })).ok, true);
    await until(() => messages.some((b) => b.readInt32BE(2) === 380));
    const sheetAtk = () => { const s = messages.filter((b) => b.readInt32BE(2) === 380).at(-1); return s.subarray(6).readInt32BE(34); };
    messages.length = 0;
    // ask for a fresh sheet baseline
    ws.send(frame(370, Buffer.alloc(0)));
    await until(() => messages.some((b) => b.readInt32BE(2) === 380));
    const before = sheetAtk();
    messages.length = 0;
    // C701 strengthen the worn weapon (slot 1) — level 0 is 100%, so this always succeeds
    ws.send(frame(701, startBody(1, STONE, 0)));
    await until(() => messages.some((b) => b.readInt32BE(2) === 722) && messages.some((b) => b.readInt32BE(2) === 380));
    const res = messages.find((b) => b.readInt32BE(2) === 722).subarray(6);
    assert.equal(res[1], 1, "strengthen succeeded over the wire");
    assert.equal(sheetAtk() - before, Math.trunc(20 * 1 * 0.291), "sheet atk rose by the +1 gain of base attack 20");
  } finally {
    for (const ws of sockets) ws.terminate();
    if (child && child.exitCode === null) { const exit = once(child, "exit"); child.kill(); await exit; }
    await fs.rm(dir, { recursive: true, force: true });
  }
});

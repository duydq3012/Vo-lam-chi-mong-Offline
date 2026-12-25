// Gem panel packets of the equip family (C700 info ops 8/16/18/5, C709 merge, C712 advance, C713 synth)
// and the "C.Gems" family (C2200-2206) that is answered with a refusal.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Writer, validate } = require("../src/network/codec.cjs");
const createEquip = require("../src/gameplay/equip-upgrade.cjs");
const createWorkshop = require("../src/gameplay/gem-workshop.cjs");

const P = createEquip.packets;
function harness(slots) {
  const packets = [];
  const role = { level: 60, copper: 1_000_000, inventory: { pages: 1, slots, cooldown: 0 } };
  const ws = { ready: true, role };
  const grant = (r, id, n) => {
    const s = r.inventory.slots, stack = s.find((it) => it.id === id && it.slot >= 100);
    if (stack) stack.count += n;
    else { let slot = 100; while (s.some((it) => it.slot === slot)) slot++; s.push({ slot, id, count: n }); }
    return true;
  };
  const m = createEquip({
    send: (w2, id, fn) => { const w = new Writer(); fn(w); packets.push({ id, b: w.bytes() }); },
    save: () => {}, inventory: { snapshot: () => {}, body: () => {}, grant }, self: () => {}, sheet: () => {}, resources: () => {},
  });
  const count = (id) => role.inventory.slots.filter((it) => it.id === id && it.slot >= 100).reduce((n, it) => n + it.count, 0);
  return { m, ws, role, packets, count, last: (id) => packets.filter((p) => p.id === id).at(-1) };
}
const info = (op, slot, extra = 0) => new Writer().u8(op).i16(slot).i32(extra).bytes();
const readInfo = (b) => ({ op: b[0], slot: b.readInt16BE(1), itemId: b.readInt32BE(3), rate: b.readInt32BE(7), count: b.readInt32BE(19), reward: b.readInt32BE(23) });
const readMerge = (b) => ({ ok: b[0], reward: b.readInt32BE(1), made: b.readInt16BE(5), itemId: b.readInt32BE(7), back: b.readInt16BE(11), remain: b.readInt16BE(13), slot: b.readInt16BE(15) });

test("gem merge packets have the client writer sizes", () => {
  assert.equal(P.sizes[709], 7); assert.equal(P.sizes[712], 2); assert.equal(P.sizes[713], 8);
  validate(709, Buffer.alloc(7)); validate(712, Buffer.alloc(2)); validate(713, Buffer.alloc(8));
  assert.throws(() => validate(709, Buffer.alloc(6)), /length/);
});

test("merge panel info names the next-tier gem, and C709 turns three gems into one", () => {
  const h = harness([{ slot: 100, id: 6101, count: 7 }]);
  assert.equal(h.m.handle(h.ws, 700, info(P.OP_GEM_MERGE, 100, 6101)), true);
  const i = readInfo(h.last(720).b);
  assert.deepEqual([i.op, i.slot, i.itemId, i.reward, i.count, i.rate], [8, 100, 6101, 6201, 3, 100]);

  h.m.handle(h.ws, 709, new Writer().i16(100).i32(6101).u8(0).bytes());
  const r = readMerge(h.last(P.S_GEM_MERGE).b);
  assert.deepEqual([r.ok, r.reward, r.made, r.itemId, r.remain, r.slot], [1, 6201, 2, 6101, 1, 100]);
  assert.equal(h.count(6101), 1);
  assert.equal(h.count(6201), 2);
});

test("merge-all uses every stack of the gem; too few gems and the top tier are refused", () => {
  const h = harness([{ slot: 100, id: 6102, count: 2 }, { slot: 101, id: 6102, count: 4 }]);
  h.m.handle(h.ws, 709, new Writer().i16(100).i32(6102).u8(1).bytes());
  assert.equal(readMerge(h.last(P.S_GEM_MERGE).b).made, 2);
  assert.equal(h.count(6102), 0);
  assert.equal(h.count(6202), 2);

  h.m.handle(h.ws, 709, new Writer().i16(h.role.inventory.slots.find((x) => x.id === 6202).slot).i32(6202).u8(0).bytes());
  assert.equal(readMerge(h.last(P.S_GEM_MERGE).b).ok, 0);
  assert.equal(h.count(6202), 2);

  const top = harness([{ slot: 100, id: 6601, count: 9 }]);
  top.m.handle(top.ws, 700, info(P.OP_GEM_MERGE, 100, 6601));
  assert.equal(readInfo(top.last(720).b).reward, 0);
  top.m.handle(top.ws, 709, new Writer().i16(100).i32(6601).u8(0).bytes());
  assert.equal(readMerge(top.last(P.S_GEM_MERGE).b).ok, 0);
  assert.equal(top.count(6601), 9);
});

test("advance turns a tier-6 gem into tier 7 with Ngọc Tỉ Thuần and answers S722", () => {
  const h = harness([{ slot: 100, id: 6603, count: 2 }]);
  h.m.handle(h.ws, 700, info(P.OP_GEM_ADVANCE, 100, 6603));
  assert.equal(readInfo(h.last(720).b).reward, 6703);
  h.m.handle(h.ws, 712, new Writer().i16(100).bytes());
  assert.deepEqual([...h.last(722).b], [18, 0, 0, 100]); // no jade: refused, the panel is released
  assert.equal(h.count(6603), 2);

  h.role.inventory.slots.push({ slot: 105, id: 9119, count: 1 });
  h.m.handle(h.ws, 712, new Writer().i16(100).bytes());
  assert.deepEqual([...h.last(722).b], [18, 1, 0, 100]);
  assert.equal(h.count(6603), 1);
  assert.equal(h.count(6703), 1);
  assert.equal(h.count(9119), 0);
});

test("merged gems can be socketed with a tier-scaled value", () => {
  const h = harness([{ slot: 1, id: 900101, count: 1 }, { slot: 100, id: 6201, count: 1 }]);
  h.m.handle(h.ws, 710, new Writer().i16(1).i32(900101).i16(100).i32(6201).bytes());
  const gem = h.role.inventory.slots.find((x) => x.slot === 1).gems[0];
  assert.deepEqual(gem, { id: 6201, type: 1, val: 60 });
});

test("equipment synthesis is refused with a result so the panel is not left waiting", () => {
  const h = harness([{ slot: 100, id: 900101, count: 1 }]);
  h.m.handle(h.ws, 713, new Writer().i16(100).i32(900101).u8(0).u8(0).bytes());
  assert.deepEqual([...h.last(722).b], [5, 0, 0, 100]);
  assert.match(h.last(112).b.toString("utf8", 3), /chưa mở/);
});

test("the hole-drill, merge and card packets each get an answer and a notice", () => {
  const packets = [], ws = { ready: true, role: {} };
  const m = createWorkshop({ send: (w2, id, fn) => { const w = new Writer(); fn(w); packets.push({ id, b: w.bytes() }); } });
  const sizes = createWorkshop.packets.sizes;
  for (const id of [2200, 2201, 2202, 2203, 2204, 2205, 2206]) { validate(id, Buffer.alloc(sizes[id])); assert.equal(m.handle(ws, id, Buffer.alloc(sizes[id])), true); }
  const ids = packets.map((p) => p.id);
  for (const id of [2211, 2212, 2214, 2215, 722]) assert.ok(ids.includes(id), `answer ${id}`);
  assert.equal(ids.filter((id) => id === 112).length, 7);
  // The merge result carries the op of the last merge-info request.
  packets.length = 0;
  m.handle(ws, 2202, new Writer().u8(17).i16(100).i32(1).bytes());
  m.handle(ws, 2203, new Writer().i16(100).i32(1).u8(0).bytes());
  assert.deepEqual([...packets.find((p) => p.id === 722).b], [17, 0, 0, 100]);
  assert.equal(m.handle(ws, 2207, Buffer.alloc(0)), false);
});

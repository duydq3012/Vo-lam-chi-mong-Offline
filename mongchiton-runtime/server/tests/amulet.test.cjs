// Hộ Thân Phù (amulet.cjs): the four reply readers round-trip, acquire/advance/embed/reset/Thần
// Long happy paths, the stat bonus reaches the vector, state survives a save round trip, and every
// item id used is in the catalog. One spawning test opens the amulet over the wire.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const create = require("../src/gameplay/amulet.cjs");
const { Writer } = require("../src/network/codec.cjs");
const { itemDefinitions } = require("../src/gameplay/inventory.cjs");
const rules = require("../data/amulet-rules.json");

const { C_REQ, S_INLAY, S_QUERY, S_RESULT, S_PROGRESS, OP, KIND } = create.packets;
const MAT = rules.materials;
const topRelic = create.RELICS[create.RELICS.length - 1];

// Mirror of the client readers (chunk-JTNDPBHK n/_/s/c), so the test fails if the wire drifts.
class Reader {
  constructor(b) { this.b = b; this.o = 0; }
  u8() { return this.b.readUInt8(this.o++); }
  i16() { const v = this.b.readInt16BE(this.o); this.o += 2; return v; }
  i32() { const v = this.b.readInt32BE(this.o); this.o += 4; return v; }
}
function readInlay(b) { // n
  const r = new Reader(b), out = { slot: r.i16(), max: r.u8(), relics: [] };
  for (let n = r.u8(); n > 0; n--) out.relics.push({ id: r.i32(), skill: r.i32(), level: r.u8() });
  assert.equal(r.o, b.length, "inlay reader consumed the whole body");
  return out;
}
function readQuery(b) { // _
  const r = new Reader(b), out = { kind: r.u8(), ok: r.u8() === 1 };
  if (out.ok) { out.id = r.i32(); out.cost = r.i32(); out.need = r.i32(); out.rate = r.i32() / 100; out.next = r.i32(); out.slot = r.i16(); }
  assert.equal(r.o, b.length, "query reader consumed the whole body");
  return out;
}
function readResult(b) { // s
  const r = new Reader(b), out = { kind: r.u8(), ok: r.u8() === 1, slot: r.i16() };
  assert.equal(r.o, b.length, "result reader consumed the whole body");
  return out;
}
function readProgress(b) { const r = new Reader(b); return { kind: r.u8(), ms: r.i32() }; } // c

const query = (kind, id, slot) => new Writer().u8(OP.PLACE).u8(kind).i32(id).i16(slot).bytes();
const perform = (kind, id, slot, luck = 0) => new Writer().u8(OP.PERFORM).u8(kind).i32(id).i16(slot).i16(luck).bytes();

function harness(opts = {}) {
  const { grade = 0, relics = [], slots = [], copper = 1e9, rolls = [] } = opts;
  const packets = [];
  let saves = 0, i = 0;
  const role = { id: 7, name: "Hộ", level: 90, copper, amulet: { grade, legend: false, luck: 0, relics }, inventory: { pages: 5, slots: slots.map((s) => ({ ...s })) } };
  const inventory = {
    snapshot() {},
    grant(r, id, count) {
      const def = itemDefinitions.find((d) => d.id === id);
      if (!def) return false;
      if ((def.stack || 1) <= 1) { for (let k = 0; k < count; k++) r.inventory.slots.push({ slot: 100 + nextSlot(r), id, count: 1 }); return true; }
      const stack = r.inventory.slots.find((it) => it.id === id && it.slot >= 100);
      if (stack) stack.count += count; else r.inventory.slots.push({ slot: 100 + nextSlot(r), id, count });
      return true;
    },
  };
  function nextSlot(r) { let s = 0; while (r.inventory.slots.some((it) => it.slot === 100 + s)) s++; return s; }
  const m = create({
    send: (_ws, id, fn) => { const w = new Writer(); fn(w); packets.push({ id, b: w.bytes() }); },
    save: () => saves++, inventory,
    random: () => (i < rolls.length ? rolls[i++] : 0.999999),
  });
  const ws = { ready: true, role };
  return {
    m, ws, role, packets, inventory,
    saves: () => saves,
    last: (id) => packets.filter((p) => p.id === id).at(-1)?.b,
    count: (id) => role.inventory.slots.filter((it) => it.id === id).reduce((n, it) => n + (it.count || 0), 0),
    send: (b) => m.handle(ws, C_REQ, b),
  };
}

test("reply readers round-trip at the client's sizes", () => {
  const h = harness({ grade: 5, slots: [{ slot: 100, id: MAT.tuLinhChau, count: 99 }, { slot: 102, id: create.AMULETS[4].id, count: 1 }], relics: [{ id: topRelic.id, skill: create.SKILLS[0].id, level: 10 }, { id: create.RELICS[2].id, skill: create.SKILLS[1].id, level: 3 }] });
  h.m.inlay(h.ws, 42);
  const inlay = readInlay(h.last(S_INLAY));
  assert.equal(inlay.slot, 42);
  assert.equal(inlay.max, rules.capacity[5]);
  assert.equal(inlay.relics.length, 2);
  assert.equal(inlay.relics[0].skill, create.SKILLS[0].id);
  // Query (op 4 place on a grade-5 amulet).
  h.send(query(KIND.AMULET, create.AMULETS[4].id, 102));
  const q = readQuery(h.last(S_QUERY));
  assert.equal(q.kind, KIND.AMULET);
  assert.equal(q.ok, true);
  assert.equal(q.need, rules.amuletAdvance.need["5"]);
  assert.equal(q.cost, rules.amuletAdvance.copper["5"]);
  // Perform emits a progress bar then a result, both at the reader's size.
  h.send(perform(KIND.AMULET, create.AMULETS[4].id, 102));
  assert.equal(readProgress(h.last(S_PROGRESS)).kind, KIND.AMULET);
  assert.equal(readResult(h.last(S_RESULT)).kind, KIND.AMULET);
});

test("acquire by using an amulet item equips it; a lesser one is refused", () => {
  const h = harness();
  assert.equal(h.m.use(h.ws, { id: create.AMULETS[2].id, count: 1 }), true); // grade 3
  assert.equal(h.role.amulet.grade, 3);
  const before = h.role.amulet.grade;
  h.m.use(h.ws, { id: create.AMULETS[0].id, count: 1 }); // grade 1, lower
  assert.equal(h.role.amulet.grade, before, "a lower-grade amulet does not downgrade");
});

test("advance happy path spends Tụ Linh Châu + copper and raises the grade; a miss banks luck", () => {
  const h = harness({ grade: 1, copper: 1e9, slots: [{ slot: 100, id: MAT.tuLinhChau, count: 99 }, { slot: 102, id: create.AMULETS[0].id, count: 1 }], rolls: [0.0] });
  const need = rules.amuletAdvance.need["1"], cost = rules.amuletAdvance.copper["1"];
  h.send(perform(KIND.AMULET, create.AMULETS[0].id, 102));
  assert.equal(h.role.amulet.grade, 2, "grade rose");
  assert.equal(h.role.inventory.slots.find((s) => s.slot === 102).id, create.AMULETS[1].id, "the bag amulet became the next grade");
  assert.equal(h.count(MAT.tuLinhChau), 99 - need, "material spent");
  assert.equal(h.role.copper, 1e9 - cost, "copper spent");
  assert.equal(readResult(h.last(S_RESULT)).ok, true);
  // A guaranteed miss: luck grows, grade holds.
  const miss = harness({ grade: 1, slots: [{ slot: 100, id: MAT.tuLinhChau, count: 99 }, { slot: 102, id: create.AMULETS[0].id, count: 1 }], rolls: [0.999999] });
  miss.send(perform(KIND.AMULET, create.AMULETS[0].id, 102));
  assert.equal(miss.role.amulet.grade, 1);
  assert.equal(miss.role.amulet.luck, rules.amuletAdvance.luckGain);
  assert.equal(readResult(miss.last(S_RESULT)).ok, false);
});

test("embed a Xá Lợi into the worn amulet, then take it back", () => {
  const h = harness({ grade: 5, slots: [{ slot: 100, id: create.RELICS[0].id, count: 1 }, { slot: 102, id: create.AMULETS[4].id, count: 1 }], rolls: [0.0] });
  h.m.handle(h.ws, C_REQ, new Writer().u8(OP.EMBED).i32(create.AMULETS[4].id).i16(102).i32(create.RELICS[0].id).i16(100).bytes());
  assert.equal(h.role.amulet.relics.length, 1, "one Xá Lợi embedded");
  assert.equal(h.count(create.RELICS[0].id), 0, "the relic item was consumed");
  const inlay = readInlay(h.last(S_INLAY));
  assert.equal(inlay.relics.length, 1);
  assert.ok(create.SKILLS.some((s) => s.id === inlay.relics[0].skill), "a real võ công id");
  // Remove index 0 → the relic item returns to the bag.
  h.m.handle(h.ws, C_REQ, new Writer().u8(OP.REMOVE).i32(create.AMULETS[4].id).i16(102).u8(0).bytes());
  assert.equal(h.role.amulet.relics.length, 0);
  assert.equal(h.count(create.RELICS[0].id), 1, "the relic came back");
});

test("relic reset rerolls the võ công type and advance raises the grade", () => {
  // Reset: a bag relic with a fixed starting skill; a success switches it.
  const reset = harness({ grade: 1, slots: [{ slot: 100, id: create.RELICS[0].id, count: 1, amuletSkill: create.SKILLS[0].id }, { slot: 101, id: MAT.daTinhLuyen, count: 9 }], rolls: [0.0, 0.0] });
  reset.send(perform(KIND.RESET, create.RELICS[0].id, 100, 0));
  const it = reset.role.inventory.slots.find((s) => s.slot === 100);
  assert.notEqual(it.amuletSkill, create.SKILLS[0].id, "the type rerolled");
  assert.ok(create.SKILLS.some((s) => s.id === it.amuletSkill));
  assert.equal(reset.count(MAT.daTinhLuyen), 8, "one Đá Tinh Luyện spent");
  // Advance a grade-1 relic to grade 2.
  const adv = harness({ grade: 1, slots: [{ slot: 100, id: create.RELICS[0].id, count: 1, amuletSkill: create.SKILLS[0].id }, { slot: 101, id: MAT.tuLinhChau, count: 99 }], rolls: [0.0] });
  adv.send(perform(KIND.RELIC, create.RELICS[0].id, 100, 0));
  assert.equal(adv.count(create.RELICS[1].id), 1, "now holds a grade-2 Xá Lợi");
  assert.equal(adv.count(create.RELICS[0].id), 0, "the grade-1 one is gone");
});

test("Thần Long legendary needs grade 8 and five top Xá Lợi", () => {
  const five = Array.from({ length: 5 }, (_, i) => ({ id: topRelic.id, skill: create.SKILLS[i].id, level: topRelic.grade }));
  const top = [{ slot: 102, id: create.AMULETS.at(-1).id, count: 1 }];
  const h = harness({ grade: create.MAX_GRADE, relics: five, slots: top });
  h.send(perform(KIND.THANLONG, create.AMULETS.at(-1).id, 102));
  assert.equal(h.role.amulet.legend, true);
  assert.equal(readResult(h.last(S_RESULT)).ok, true);
  // Too few relics → refused, no legend.
  const few = harness({ grade: create.MAX_GRADE, relics: five.slice(0, 4), slots: top });
  few.send(perform(KIND.THANLONG, create.AMULETS.at(-1).id, 102));
  assert.equal(few.role.amulet.legend, false);
});

test("the stat bonus reaches the [atk..pp] vector and scales with grade, relics and legend", () => {
  assert.deepEqual(create.add({ amulet: { grade: 0, legend: false, relics: [] } }), [0, 0, 0, 0, 0, 0, 0]);
  const g = rules.stat.perGrade;
  assert.deepEqual(create.add({ amulet: { grade: 2, legend: false, relics: [] } }), [g.atk * 2, g.def * 2, g.crit * 2, g.dodge * 2, g.hp * 2, g.mp * 2, g.pp * 2]);
  const withRelic = create.add({ amulet: { grade: 2, legend: false, relics: [{ id: topRelic.id, skill: create.SKILLS[0].id, level: 10 }] } });
  assert.equal(withRelic[4], g.hp * 2 + rules.stat.relicPerLevel.hp * 10, "a relic adds its per-level hp");
  const legend = create.add({ amulet: { grade: create.MAX_GRADE, legend: true, relics: [] } });
  assert.equal(legend[0], g.atk * create.MAX_GRADE + rules.stat.legend.atk, "the captured legend atk line");
});

test("state survives a save round trip", () => {
  const h = harness({ grade: 3, relics: [{ id: create.RELICS[1].id, skill: create.SKILLS[4].id, level: 2 }] });
  const copy = JSON.parse(JSON.stringify(h.role));
  const re = create.init(copy);
  assert.equal(re.grade, 3);
  assert.equal(re.relics.length, 1);
  assert.deepEqual(create.add(copy), create.add(h.role));
});

test("only catalog item ids are used", () => {
  const ids = new Set(itemDefinitions.map((d) => d.id));
  for (const a of create.AMULETS) assert.ok(ids.has(a.id), `amulet ${a.id} in catalog`);
  for (const r of create.RELICS) assert.ok(ids.has(r.id), `relic ${r.id} in catalog`);
  for (const id of Object.values(MAT)) assert.ok(ids.has(id), `material ${id} in catalog`);
});

test("the panel works on the Hộ Thân Phù item in the bag, with no role grade set beforehand", () => {
  const h = harness({ grade: 0, slots: [
    { slot: 100, id: create.AMULETS[0].id, count: 1 },
    { slot: 101, id: create.RELICS[0].id, count: 1, amuletSkill: create.SKILLS[0].id },
    { slot: 102, id: MAT.tuLinhChau, count: 50 },
  ], rolls: [0.0] });
  h.send(new Writer().u8(OP.QUERY).i32(create.AMULETS[0].id).i16(100).bytes());
  const inlay = readInlay(h.last(S_INLAY));
  assert.equal(inlay.slot, 100);
  assert.equal(inlay.max, rules.capacity[1], "capacity of the bag amulet's grade");
  h.send(query(KIND.AMULET, create.AMULETS[0].id, 100));
  const q = readQuery(h.last(S_QUERY));
  assert.equal(q.ok, true);
  assert.equal(q.next, create.AMULETS[1].id);
  h.send(new Writer().u8(OP.EMBED).i32(create.AMULETS[0].id).i16(100).i32(create.RELICS[0].id).i16(101).bytes());
  assert.equal(h.role.amulet.relics.length, 1, "embedded into the bag amulet");
  h.send(perform(KIND.AMULET, create.AMULETS[0].id, 100));
  assert.equal(h.role.inventory.slots.find((s) => s.slot === 100).id, create.AMULETS[1].id, "the item itself advanced");
  assert.equal(h.count(create.AMULETS[1].id), 1, "and stayed in the bag");
  assert.ok(h.role.amulet.grade >= 2, "the stat grade follows the best amulet owned");
  // A slot that no longer holds that amulet is refused.
  h.send(query(KIND.AMULET, create.AMULETS[0].id, 100));
  assert.equal(readQuery(h.last(S_QUERY)).ok, false);
});

test("an amulet advance refused for copper keeps the Tụ Linh Châu", () => {
  const h = harness({ grade: 0, copper: 0, slots: [
    { slot: 100, id: create.AMULETS[2].id, count: 1 }, { slot: 101, id: MAT.tuLinhChau, count: 50 },
  ] });
  h.send(perform(KIND.AMULET, create.AMULETS[2].id, 100));
  assert.equal(readResult(h.last(S_RESULT)).ok, false);
  assert.equal(h.count(MAT.tuLinhChau), 50, "nothing spent");
  assert.equal(h.role.inventory.slots.find((s) => s.slot === 100).id, create.AMULETS[2].id);
});

test("a Xá Lợi keeps its võ công type through remove, re-embed and a failed advance", () => {
  const skill = create.SKILLS[3].id;
  const h = harness({ grade: 0, slots: [
    { slot: 100, id: create.AMULETS[4].id, count: 1 },
    { slot: 101, id: create.RELICS[0].id, count: 1, amuletSkill: create.SKILLS[1].id },
    { slot: 102, id: create.RELICS[0].id, count: 1, amuletSkill: skill },
    { slot: 103, id: MAT.tuLinhChau, count: 50 },
  ] });
  const embed = (slot) => h.send(new Writer().u8(OP.EMBED).i32(create.AMULETS[4].id).i16(100).i32(create.RELICS[0].id).i16(slot).bytes());
  const remove = () => h.send(new Writer().u8(OP.REMOVE).i32(create.AMULETS[4].id).i16(100).u8(0).bytes());
  embed(102);
  assert.equal(h.role.amulet.relics[0].skill, skill);
  assert.ok(h.role.inventory.slots.some((s) => s.slot === 101), "the other relic of the same id stays");
  assert.ok(!h.role.inventory.slots.some((s) => s.slot === 102), "the relic at the named slot was consumed");
  for (let i = 0; i < 5; i++) {
    remove();
    const back = h.role.inventory.slots.find((s) => s.id === create.RELICS[0].id && s.amuletSkill === skill);
    assert.ok(back, "the returned relic keeps its type");
    embed(back.slot);
    assert.equal(h.role.amulet.relics[0].skill, skill, "re-embedding is no free reroll");
  }
  // A failed advance spends only the material; the slotted relic and its type stay put.
  remove();
  const it = h.role.inventory.slots.find((s) => s.id === create.RELICS[0].id && s.amuletSkill === skill);
  h.send(perform(KIND.RELIC, create.RELICS[0].id, it.slot));
  assert.equal(readResult(h.last(S_RESULT)).ok, false);
  assert.equal(h.count(MAT.tuLinhChau), 50 - rules.relicAdvance.need["1"]);
  const same = h.role.inventory.slots.find((s) => s.slot === it.slot);
  assert.equal(same?.amuletSkill, skill, "the same instance, same type");
});

// --- over the wire ---------------------------------------------------------
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs/promises"), os = require("node:os"), path = require("node:path");
const { WebSocket } = require("ws");
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
function frame(id, body) { const b = Buffer.alloc(6 + body.length); b.writeUInt16BE(b.length); b.writeInt32BE(id, 2); body.copy(b, 6); return b; }
async function until(fn) { for (let i = 0; i < 300; i++) { if (fn()) return; await delay(10); } throw Error("Timed out waiting for packet"); }
const of = (list, id) => list.filter((p) => p.readInt32BE(2) === id);

test("amulet over the wire: query the worn amulet and preview an advance", { timeout: 20000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mct-amulet-")), port = 42511, state = path.join(dir, "state.json");
  await fs.writeFile(state, JSON.stringify({ next: 2, roles: [{
    id: 1, account: "am", name: "AM", party: 1, head: 10, sex: 0, body: 158, level: 90, scene: 20001, x: 85, y: 92, copper: 1e8,
    amulet: { grade: 3, legend: false, luck: 0, relics: [] },
    inventory: { pages: 1, cooldown: 0, originalCatalogVersion: 2, slots: [{ slot: 100, id: MAT.tuLinhChau, count: 50 }, { slot: 101, id: create.AMULETS[2].id, count: 1 }] },
  }] }));
  const child = spawn(process.execPath, ["server/index.cjs"], { env: { ...process.env, OPEN_LOGIN: "1", MYSQL_URL: "", REDIS_URL: "", PORT: String(port), STATE_FILE: state, SAVE_INTERVAL_MS: "60000" }, stdio: ["ignore", "pipe", "pipe"] });
  let ws;
  try {
    await once(child.stdout, "data");
    const { token } = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ account: "am" }) })).json();
    ws = new WebSocket(`ws://127.0.0.1:${port}/ws`); await once(ws, "open");
    const messages = []; ws.on("message", (b) => messages.push(b));
    const hello = Buffer.alloc(8 + Buffer.byteLength(token)); hello.writeUInt16BE(3); hello.writeUInt16BE(Buffer.byteLength(token), 2); hello.write(token, 4); hello.writeInt32BE(1, 4 + Buffer.byteLength(token));
    ws.send(frame(1, hello));
    await until(() => of(messages, 102).length);
    const ready = Buffer.alloc(4); ready.writeInt32BE(20001); ws.send(frame(2, ready));
    await until(() => of(messages, 380).length);
    // op 1 query the worn amulet → inlay (1091).
    ws.send(frame(C_REQ, new Writer().u8(OP.QUERY).i32(create.AMULETS[2].id).i16(101).bytes()));
    await until(() => of(messages, S_INLAY).length);
    const inlay = readInlay(of(messages, S_INLAY).at(-1).subarray(6));
    assert.equal(inlay.max, rules.capacity[3], "capacity for grade 3");
    // op 4 place to preview advancing grade 3 → 4.
    ws.send(frame(C_REQ, query(KIND.AMULET, create.AMULETS[2].id, 101)));
    await until(() => of(messages, S_QUERY).length);
    const q = readQuery(of(messages, S_QUERY).at(-1).subarray(6));
    assert.equal(q.ok, true);
    assert.equal(q.need, rules.amuletAdvance.need["3"]);
  } finally {
    ws?.terminate();
    if (child.exitCode === null) { const exit = once(child, "exit"); child.kill("SIGKILL"); await exit; }
    await fs.rm(dir, { recursive: true, force: true });
  }
});

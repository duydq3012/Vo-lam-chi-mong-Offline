const { test } = require("node:test"),
  assert = require("node:assert/strict");
const create = require("../src/gameplay/biguan.cjs");
const { Writer } = require("../src/network/codec.cjs");
const { reward } = require("../src/gameplay/progression.cjs");
const { itemDefinitions } = require("../src/gameplay/inventory.cjs");
const rules = require("../data/biguan-rules.json");
const {
  SYSTEM,
  C_OPEN,
  C_ACT,
  S_STATE,
  S_RESULT,
  OP,
  STATUS,
  MAX_SECONDS,
  DOUBLE_ITEM,
  DOUBLE_MULT,
  EXP_PER_HOUR,
  ZHENQI_PER_HOUR,
  sizes,
} = create.packets;

const byte = (v) => new Writer().u8(v).bytes();
// C740 Open body as the client writes it: u8 system, i32 counter.
const open = (system, counter = 0) => new Writer().u8(system).i32(counter).bytes();

// Readers mirroring the client's: BiguanState reader `y` {sec,exp,zhenqi}; Result reader `r`.
const readState = (b) => ({
  sec: b.readInt32BE(0),
  exp: b.readInt32BE(4),
  zhenqi: b.readInt32BE(8),
});
const readResult = (b) => ({
  system: b[0],
  op: b[1],
  status: b[2],
  exp: b.readInt32BE(3),
  zhenqi: b.readInt32BE(7),
});

const T = 1_700_000_000_000; // fixed clock
function harness(opts = {}) {
  const { slots = null, startAt, level = 50, exp = 0, zhenqi = 0 } = opts;
  const packets = [];
  let saves = 0,
    changes = 0,
    qi = 0;
  const role = {
    id: 42,
    name: "Hư Trúc",
    level,
    exp,
    copper: 0,
    zhenqi: { now: zhenqi, max: 1000000 },
  };
  if (slots) role.inventory = { pages: 1, slots };
  if (startAt !== undefined) role.biguan = { startAt };
  const ws = { ready: true, role };
  const m = create({
    send: (ws, id, fn) => {
      const w = new Writer();
      fn(w);
      packets.push({ id, b: w.bytes() });
    },
    save: () => saves++,
    reward,
    onChange: () => changes++,
    onZhenqi: () => qi++,
    now: () => T,
  });
  return {
    m,
    ws,
    role,
    packets,
    saves: () => saves,
    changes: () => changes,
    qi: () => qi,
    last: (id) => packets.filter((p) => p.id === id).at(-1),
    state: () => readState(packets.filter((p) => p.id === S_STATE).at(-1).b),
    result: () => readResult(packets.filter((p) => p.id === S_RESULT).at(-1).b),
    text: () => {
      const p = packets.filter((p) => p.id === 112).at(-1);
      return p ? p.b.subarray(3).toString() : "";
    },
    count: (id) =>
      role.inventory.slots
        .filter((it) => it.id === id)
        .reduce((n, it) => n + it.count, 0),
  };
}

test("captured constants: 12h cap and the real Bùa Bế Quan token", () => {
  assert.equal(MAX_SECONDS, 43200); // client r = 0xa8c0
  assert.equal(DOUBLE_ITEM, 1015);
  assert.equal(DOUBLE_MULT, 2);
  assert.equal(rules.maxSeconds, 43200);
  // Only a real catalog id is granted/consumed.
  const def = itemDefinitions.find((d) => d.id === 1015);
  assert.ok(def, "item 1015 must exist in the catalog");
  assert.equal(def.name, "Bùa Bế Quan");
});

test("sizes are exact and a wrong-length body throws", () => {
  assert.deepEqual(sizes, { [C_OPEN]: 5, [C_ACT]: 1 });
  const h = harness();
  assert.throws(() => h.m.handle(h.ws, C_OPEN, byte(SYSTEM)), /biguan open length/);
  assert.throws(() => h.m.handle(h.ws, C_ACT, Buffer.alloc(2)), /biguan action length/);
  assert.equal(h.m.handle(h.ws, 999, byte(0)), false);
});

test("C740 for another system chains (returns false)", () => {
  const h = harness();
  assert.equal(h.m.handle(h.ws, C_OPEN, open(1)), false); // meridian
  assert.equal(h.m.handle(h.ws, C_OPEN, open(2)), false); // dantian
  assert.equal(h.packets.length, 0);
});

test("C740 system 4 answers S756 with accrued sec/exp/zhenqi (12h cap)", () => {
  // One hour accrued.
  const h = harness({ startAt: T - 3600 * 1000 });
  assert.equal(h.m.handle(h.ws, C_OPEN, open(SYSTEM)), true);
  const s = h.state();
  assert.equal(s.sec, 3600);
  assert.equal(s.exp, Math.floor((3600 * EXP_PER_HOUR) / 3600));
  assert.equal(s.zhenqi, Math.floor((3600 * ZHENQI_PER_HOUR) / 3600));
  // Well past 12h is capped.
  const full = harness({ startAt: T - 100 * 3600 * 1000 });
  full.m.handle(full.ws, C_OPEN, open(SYSTEM));
  assert.equal(full.state().sec, MAX_SECONDS);
  assert.equal(full.state().exp, Math.floor((MAX_SECONDS * EXP_PER_HOUR) / 3600));
});

test("first view lazily starts the accumulator at 0 (dormant until opened)", () => {
  const h = harness();
  assert.equal(h.role.biguan, undefined);
  h.m.handle(h.ws, C_OPEN, open(SYSTEM));
  assert.equal(h.role.biguan.startAt, T);
  assert.equal(h.state().sec, 0);
  assert.equal(h.state().exp, 0);
});

test("Claim (op 1) grants exp + chân khí, resets, and reports the gains", () => {
  const h = harness({ startAt: T - 3600 * 1000, exp: 0, zhenqi: 10000 });
  const wantExp = Math.floor((3600 * EXP_PER_HOUR) / 3600);
  const wantZq = Math.floor((3600 * ZHENQI_PER_HOUR) / 3600);
  h.m.handle(h.ws, C_ACT, byte(OP.Claim));
  const r = h.result();
  assert.equal(r.system, SYSTEM);
  assert.equal(r.op, OP.Claim);
  assert.equal(r.status, STATUS.OK);
  assert.equal(r.exp, wantExp);
  assert.equal(r.zhenqi, wantZq);
  assert.equal(h.role.exp, wantExp); // progression.reward applied
  assert.equal(h.role.zhenqi.now, 10000 + wantZq);
  assert.equal(h.role.biguan.startAt, T); // reset
  assert.equal(h.state().sec, 0); // fresh state pushed after claim
  assert.ok(h.saves() >= 1 && h.qi() >= 1 && h.changes() >= 1);
});

test("Claim with nothing accrued is refused and spends nothing", () => {
  const h = harness({ startAt: T });
  h.m.handle(h.ws, C_ACT, byte(OP.Claim));
  assert.equal(h.result().status, STATUS.Refused);
  assert.equal(h.role.exp, 0);
});

test("ClaimDouble (op 2) consumes one Bùa Bế Quan and doubles the reward", () => {
  const h = harness({
    startAt: T - 3600 * 1000,
    slots: [{ slot: 100, id: DOUBLE_ITEM, count: 2 }],
  });
  const wantExp = Math.floor((3600 * EXP_PER_HOUR) / 3600) * DOUBLE_MULT;
  const wantZq = Math.floor((3600 * ZHENQI_PER_HOUR) / 3600) * DOUBLE_MULT;
  h.m.handle(h.ws, C_ACT, byte(OP.ClaimDouble));
  const r = h.result();
  assert.equal(r.status, STATUS.OK);
  assert.equal(r.op, OP.ClaimDouble);
  assert.equal(r.exp, wantExp);
  assert.equal(r.zhenqi, wantZq);
  assert.equal(h.count(DOUBLE_ITEM), 1); // one consumed
  assert.equal(h.role.exp, wantExp);
});

test("ClaimDouble without the token is refused and leaves everything untouched", () => {
  const h = harness({
    startAt: T - 3600 * 1000,
    slots: [{ slot: 1, id: DOUBLE_ITEM, count: 5 }], // worn slot < 100 does not count
  });
  h.m.handle(h.ws, C_ACT, byte(OP.ClaimDouble));
  assert.equal(h.result().status, STATUS.Refused);
  assert.match(h.text(), /Bùa Bế Quan/);
  assert.equal(h.role.exp, 0);
  assert.equal(h.role.biguan.startAt, T - 3600 * 1000); // not reset
  assert.equal(h.count(DOUBLE_ITEM), 5); // nothing spent
});

test("a one-hour Chân Khí pill boosts only the accrued hour it overlaps, not all 12h", () => {
  const h = harness({
    startAt: T - MAX_SECONDS * 1000,
    slots: [{ slot: 100, id: DOUBLE_ITEM, count: 1 }],
  });
  // Pill drunk just before claiming: its window [T - 1min, T + 59min] overlaps one minute.
  h.role.combat = { effects: { 1102: { id: 1102, until: T + 59 * 60000, duration: 3600000 } } };
  h.m.handle(h.ws, C_ACT, byte(OP.ClaimDouble));
  const want = (Math.floor((MAX_SECONDS * ZHENQI_PER_HOUR) / 3600) + Math.floor((60 * ZHENQI_PER_HOUR) / 3600)) * DOUBLE_MULT;
  assert.equal(h.result().zhenqi, want);
  // A pill whose whole hour fell inside the accrual doubles exactly that hour.
  const full = harness({ startAt: T - MAX_SECONDS * 1000 });
  full.role.combat = { effects: { 1102: { id: 1102, until: T - 3600000, duration: 3600000 } } };
  full.m.handle(full.ws, C_ACT, byte(OP.Claim));
  assert.equal(full.result().zhenqi, Math.floor((MAX_SECONDS * ZHENQI_PER_HOUR) / 3600) + Math.floor((3600 * ZHENQI_PER_HOUR) / 3600));
  // A pill that ran out before the accrual started adds nothing.
  const old = harness({ startAt: T - 3600 * 1000 });
  old.role.combat = { effects: { 1102: { id: 1102, until: T - 7200 * 1000, duration: 3600000 } } };
  old.m.handle(old.ws, C_ACT, byte(OP.Claim));
  assert.equal(old.result().zhenqi, Math.floor((3600 * ZHENQI_PER_HOUR) / 3600));
});

test("an unknown op is refused", () => {
  const h = harness({ startAt: T - 3600 * 1000 });
  h.m.handle(h.ws, C_ACT, byte(9));
  assert.equal(h.result().status, STATUS.Refused);
  assert.equal(h.role.exp, 0);
});

test("state and reward persist across a JSON round-trip", () => {
  const h = harness({ startAt: T - 7200 * 1000 });
  h.m.handle(h.ws, C_ACT, byte(OP.Claim));
  const saved = JSON.parse(JSON.stringify(h.role));
  assert.equal(saved.biguan.startAt, T);
  // Re-seat the saved role into a fresh module and confirm seconds recompute from startAt.
  const h2 = harness({ startAt: saved.biguan.startAt - 1800 * 1000 });
  h2.m.handle(h2.ws, C_OPEN, open(SYSTEM));
  assert.equal(h2.state().sec, 1800);
});

test("a role not using biguan is dormant: login is not auto-wired and no packet escapes", () => {
  // The module exposes login(ws) for admin/refresh but gameplay.cjs never calls it at login.
  const src = require("node:fs").readFileSync(
    require("node:path").join(__dirname, "../src/app.cjs"),
    "utf8",
  );
  assert.ok(!/biguan\.login/.test(src), "app.cjs must not push biguan state at login");
  // And nothing is sent until the client asks.
  const h = harness();
  assert.equal(h.packets.length, 0);
  h.ws.ready = false;
  assert.equal(h.m.handle(h.ws, C_OPEN, open(SYSTEM)), true);
  assert.equal(h.packets.length, 0); // pre-ready socket answered with nothing
});

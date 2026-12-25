const { test } = require("node:test"),
  assert = require("node:assert/strict");
const create = require("../src/gameplay/jingjie.cjs");
const { Writer } = require("../src/network/codec.cjs");
const cfg = require("../data/jingjie.json");
const { C_OPEN, C_ACT, S_CONFIG, S_STATE, S_RESULT, ACT, STATUS, SYSTEM, sizes } =
  create.packets;

const MAT = cfg.itemStone;

// Mirror of the client's readers (chunk-R36NKMCD `U` and `v`) so the test fails if the wire layout
// drifts, not just the numbers.
class Reader {
  constructor(b) {
    this.b = b;
    this.o = 0;
  }
  u8() {
    return this.b.readUInt8(this.o++);
  }
  u16() {
    const v = this.b.readUInt16BE(this.o);
    this.o += 2;
    return v;
  }
  u32() {
    const v = this.b.readUInt32BE(this.o);
    this.o += 4;
    return v;
  }
  i32() {
    const v = this.b.readInt32BE(this.o);
    this.o += 4;
    return v;
  }
  str() {
    const n = this.u16(),
      s = this.b.subarray(this.o, this.o + n).toString();
    this.o += n;
    return s;
  }
}

function readConfig(b) {
  const r = new Reader(b),
    system = r.u8(),
    version = r.u32(),
    top = r.u8(),
    levels = [];
  for (let i = 0; i < top; i++)
    levels.push({
      id: r.u8(),
      name: r.str(),
      desc: r.str(),
      descTupo: r.str(),
      atk: r.i32(),
      def: r.i32(),
      hp: r.i32(),
      mp: r.i32(),
      sp: r.i32(),
      attPhai: r.u8(),
      attGiangHo: r.u8(),
      attOther: r.u8(),
      itemId: r.i32(),
      itemCount: r.i32(),
      prob: r.u16(),
      zhufuMax: r.i32(),
    });
  const itemStone = r.i32(),
    n = r.u8(),
    items = [];
  for (let i = 0; i < n; i++)
    items.push({ id: r.i32(), name: r.str(), icon: r.i32() });
  assert.equal(r.o, b.length, "config reader consumed the whole body");
  return { system, version, top, levels, itemStone, items };
}

function readState(b) {
  const r = new Reader(b),
    out = {
      open: r.u8() !== 0,
      level: r.u8(),
      floor: r.u8(),
      zhufu: r.i32(),
      weilie: r.u8() !== 0,
    };
  assert.equal(r.o, b.length);
  assert.equal(b.length, 8, "S 755 is a fixed 8-byte body");
  return out;
}

const act = (op, value = 0) => new Writer().u8(op).i32(value).bytes();
const open = (system) => new Writer().u8(system).u32(0).bytes();

function harness(opts = {}) {
  const {
    level = 0,
    floor,
    zhufu = 0,
    weilie = false,
    slots = [],
    rolls = [],
    charLevel = 80,
    clock = [0],
    ...rest
  } = opts;
  const packets = [];
  let saves = 0,
    changes = 0;
  const role = {
    id: 5,
    name: "Dương Quá",
    level: charLevel,
    inventory: { pages: 1, slots: slots.map((s) => ({ ...s })) },
    jingjie: { level, floor: floor === undefined ? cfg.top : floor, zhufu, weilie, nextActionAt: 0 },
  };
  const ws = { ready: true, role };
  let i = 0;
  const m = create({
    send: (_ws, id, fn) => {
      const w = new Writer();
      fn(w);
      packets.push({ id, b: w.bytes() });
    },
    save: () => saves++,
    onChange: () => changes++,
    random: () => (i < rolls.length ? rolls[i++] : 0.999999),
    now: () => clock[0],
    ...rest,
  });
  return {
    m,
    ws,
    role,
    j: role.jingjie,
    packets,
    clock,
    saves: () => saves,
    changes: () => changes,
    last: (id) => packets.filter((p) => p.id === id).at(-1),
    state: () => readState(packets.filter((p) => p.id === S_STATE).at(-1).b),
    result: () => {
      const b = packets.filter((p) => p.id === S_RESULT).at(-1).b;
      return { system: b[0], act: b[1], status: b[2], a: b.readInt32BE(3), b: b.readInt32BE(7) };
    },
    text: () => {
      const p = packets.filter((p) => p.id === 112).at(-1);
      return p ? p.b.subarray(3).toString() : "";
    },
    count: (id) =>
      role.inventory.slots.filter((it) => it.id === id).reduce((n, it) => n + it.count, 0),
  };
}

test("captured constants survive into the config: ten realms topped by Vị Liệt Tiên Ban", () => {
  const h = harness();
  h.m.handle(h.ws, C_OPEN, open(SYSTEM));
  const c = readConfig(h.last(S_CONFIG).b);
  assert.equal(c.system, SYSTEM);
  assert.equal(c.top, 10);
  assert.equal(c.levels.length, 10);
  assert.deepEqual(c.levels.map((l) => l.id), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(c.levels[9].name, "Vị Liệt Tiên Ban");
  assert.equal(c.itemStone, 1318);
  assert.deepEqual(c.items, [{ id: 1318, name: "Tàng Kinh Bí Quyển", icon: 5611 }]);
  for (const l of c.levels) assert.equal(l.itemId, 1318);
});

test("the Vị Liệt Tiên Ban bonus is the captured one, to the number", () => {
  assert.deepEqual(
    { ...cfg.weilie, special: undefined },
    { atk: 8888, def: 5888, hp: 288888, crit: 288, dodge: 588, special: undefined },
  );
  assert.deepEqual(cfg.weilie.special.invincibleChance, 0.1);
  assert.equal(cfg.weilie.special.invincibleMs, 3000);
  assert.equal(cfg.weilie.special.defPercent, 20);
  assert.equal(cfg.weilie.special.hpPercent, 50);
});

test("no dungeon gate: floor defaults to the top so every realm is reachable", () => {
  const r = {};
  const j = create.init(r);
  assert.equal(j.floor, cfg.top);
  assert.equal(j.level, 0);
  assert.equal(j.weilie, false);
  const h = harness();
  h.m.handle(h.ws, C_OPEN, open(SYSTEM));
  assert.deepEqual(h.state(), { open: true, level: 0, floor: cfg.top, zhufu: 0, weilie: false });
});

test("C 740 for another system is not consumed, C 743 with a bad length throws", () => {
  const h = harness();
  assert.equal(h.m.handle(h.ws, C_OPEN, open(1)), false);
  assert.equal(h.m.handle(h.ws, C_OPEN, open(2)), false);
  assert.equal(h.m.handle(h.ws, 999, Buffer.alloc(0)), false);
  assert.throws(() => h.m.handle(h.ws, C_OPEN, Buffer.alloc(4)), /jingjie open length/);
  assert.throws(() => h.m.handle(h.ws, C_ACT, Buffer.alloc(4)), /jingjie action length/);
  assert.deepEqual(sizes, { [C_OPEN]: 5, [C_ACT]: 5 });
});

test("lĩnh ngộ spends Tàng Kinh Bí Quyển and raises the realm", () => {
  const h = harness({ slots: [{ slot: 100, id: MAT, count: 100 }], rolls: [0] });
  assert.equal(h.m.handle(h.ws, C_ACT, act(ACT.Upgrade, 1)), true);
  assert.equal(h.j.level, 1);
  assert.equal(h.j.zhufu, 0);
  assert.equal(h.count(MAT), 100 - cfg.levels[0].itemCount);
  assert.deepEqual(h.result(), { system: SYSTEM, act: ACT.Upgrade, status: STATUS.OK, a: 1, b: 0 });
  assert.equal(h.saves(), 1);
  assert.equal(h.changes(), 1);
});

test("the client always sends state.level + 1; any other target is refused", () => {
  const h = harness({ level: 2, slots: [{ slot: 100, id: MAT, count: 999 }] });
  h.m.handle(h.ws, C_ACT, act(ACT.Upgrade, 5));
  assert.equal(h.result().status, STATUS.Refused);
  assert.match(h.text(), /Lĩnh ngộ cảnh giới trước/);
  assert.equal(h.count(MAT), 999);
});

test("a failed breakthrough banks chúc phúc, and a full bar guarantees the next one", () => {
  const h = harness({ slots: [{ slot: 100, id: MAT, count: 999 }], rolls: [0.99], clock: [0] });
  h.m.handle(h.ws, C_ACT, act(ACT.Upgrade, 1));
  assert.equal(h.j.level, 0);
  assert.equal(h.j.zhufu, cfg.zhufuPerFail);
  assert.equal(h.result().status, STATUS.Fail);

  const full = harness({
    zhufu: cfg.levels[0].zhufuMax,
    slots: [{ slot: 100, id: MAT, count: 999 }],
    rolls: [0.9999999],
  });
  full.m.handle(full.ws, C_ACT, act(ACT.Upgrade, 1));
  assert.equal(full.j.level, 1);
  assert.equal(full.j.zhufu, 0);
});

test("chúc phúc lifts the rate between the floor and a certainty", () => {
  const row = cfg.levels[0],
    half = Math.floor(row.zhufuMax / 2);
  const chance = row.prob + Math.floor((half * (10000 - row.prob)) / row.zhufuMax);
  assert.ok(chance > row.prob && chance < 10000);
  const roll = (row.prob + chance) / 2 / 10000;
  const banked = harness({ zhufu: half, slots: [{ slot: 100, id: MAT, count: 999 }], rolls: [roll] });
  banked.m.handle(banked.ws, C_ACT, act(ACT.Upgrade, 1));
  assert.equal(banked.j.level, 1);
  const bare = harness({ slots: [{ slot: 100, id: MAT, count: 999 }], rolls: [roll] });
  bare.m.handle(bare.ws, C_ACT, act(ACT.Upgrade, 1));
  assert.equal(bare.j.level, 0);
});

test("costs rise and probabilities fall across the ten realms", () => {
  for (let i = 1; i < cfg.levels.length; i++) {
    assert.ok(cfg.levels[i].itemCount > cfg.levels[i - 1].itemCount, "cost rises at " + i);
    assert.ok(cfg.levels[i].prob < cfg.levels[i - 1].prob, "prob falls at " + i);
    assert.ok(cfg.levels[i].zhufuMax > cfg.levels[i - 1].zhufuMax, "zhufuMax rises at " + i);
    assert.ok(cfg.levels[i].atk > cfg.levels[i - 1].atk, "atk rises at " + i);
    assert.ok(cfg.levels[i].hp > cfg.levels[i - 1].hp, "hp rises at " + i);
  }
  assert.equal(cfg.levels.at(-1).zhufuMax, 900);
});

test("reaching the tenth realm turns Vị Liệt Tiên Ban on by itself", () => {
  const h = harness({
    level: cfg.top - 1,
    slots: [{ slot: 100, id: MAT, count: 9999 }],
    rolls: [0],
  });
  assert.equal(h.j.weilie, false);
  h.m.handle(h.ws, C_ACT, act(ACT.Upgrade, cfg.top));
  assert.equal(h.j.level, cfg.top);
  assert.equal(h.j.weilie, true);
  assert.equal(h.state().weilie, true);
  // The client never sends the Weilie op; asking for it explicitly is refused.
  h.clock[0] += 1000;
  h.m.handle(h.ws, C_ACT, act(ACT.Weilie));
  assert.equal(h.result().status, STATUS.Refused);
  assert.match(h.text(), /tự kích hoạt/);
});

test("upgrade is refused without materials, past the top, below the level gate and below the floor", () => {
  const broke = harness();
  broke.m.handle(broke.ws, C_ACT, act(ACT.Upgrade, 1));
  assert.match(broke.text(), /Không đủ Tàng Kinh Bí Quyển/);
  assert.equal(broke.j.level, 0);

  const maxed = harness({ level: cfg.top, slots: [{ slot: 100, id: MAT, count: 9999 }] });
  maxed.m.handle(maxed.ws, C_ACT, act(ACT.Upgrade, cfg.top + 1));
  assert.match(maxed.text(), /cảnh giới cao nhất/);
  assert.equal(maxed.count(MAT), 9999);

  const young = harness({ charLevel: 10, slots: [{ slot: 100, id: MAT, count: 9999 }] });
  young.m.handle(young.ws, C_ACT, act(ACT.Upgrade, 1));
  assert.match(young.text(), new RegExp("cấp " + cfg.minLevel));
  assert.equal(young.count(MAT), 9999);

  // An admin can still lower `floor` to re-impose the original Tàng Kinh Các requirement.
  const gated = harness({ floor: 0, slots: [{ slot: 100, id: MAT, count: 9999 }] });
  gated.m.handle(gated.ws, C_ACT, act(ACT.Upgrade, 1));
  assert.match(gated.text(), /Thông qua Tàng Kinh Các thứ 1/);
  assert.equal(gated.count(MAT), 9999);
});

test("a second action inside the throttle window is refused", () => {
  const clock = [5000];
  const h = harness({ clock, slots: [{ slot: 100, id: MAT, count: 9999 }], rolls: [0, 0] });
  h.m.handle(h.ws, C_ACT, act(ACT.Upgrade, 1));
  assert.equal(h.j.level, 1);
  h.m.handle(h.ws, C_ACT, act(ACT.Upgrade, 2));
  assert.match(h.text(), /Đợi thao tác/);
  assert.equal(h.j.level, 1);
  clock[0] += 300;
  h.m.handle(h.ws, C_ACT, act(ACT.Upgrade, 2));
  assert.equal(h.j.level, 2);
});

test("the client's auto-upgrade retry, 400 ms after a failed roll, is not throttled", () => {
  const clock = [5000];
  const h = harness({ clock, slots: [{ slot: 100, id: MAT, count: 9999 }], rolls: [0.99, 0.99] });
  h.m.handle(h.ws, C_ACT, act(ACT.Upgrade, 1));
  assert.equal(h.result().status, STATUS.Fail);
  clock[0] += 400;
  h.m.handle(h.ws, C_ACT, act(ACT.Upgrade, 1));
  assert.equal(h.result().status, STATUS.Fail, "a Refused result would stop the client's auto loop");
});

test("skillBonus() gives a skill the tiers() field of its tab, without touching the role", () => {
  const definitions = require("../data/skills.json");
  const r = { jingjie: { level: cfg.top, floor: cfg.top } },
    t = create.tiers({ jingjie: { level: cfg.top, floor: cfg.top } });
  const byTab = (tab) => definitions.find((s) => s.tab === tab)?.id;
  assert.equal(create.skillBonus(r, byTab(1)), t.attPhai);
  assert.equal(create.skillBonus(r, byTab(2)), t.attGiangHo);
  const other = byTab(3) ?? byTab(4) ?? byTab(5);
  if (other) assert.equal(create.skillBonus(r, other), t.attOther);
  assert.equal(create.skillBonus(r, byTab(9)), 0, "Đan Điền's own võ học are in no group");
  assert.equal(create.skillBonus({ jingjie: { level: 1 } }, byTab(1)), cfg.levels[0].attPhai);
  const bare = {};
  assert.equal(create.skillBonus(bare, byTab(1)), 0);
  assert.deepEqual(bare, {});
});

test("add() fills atk/def/hp/mp/pp from the realms and the five captured weilie numbers on top", () => {
  assert.deepEqual(create.add({ jingjie: { level: 0, floor: 0, weilie: false } }), Array(7).fill(0));
  const rows = cfg.levels.slice(0, 3);
  assert.deepEqual(create.add({ jingjie: { level: 3, floor: 3, weilie: false } }), [
    rows.reduce((n, r) => n + r.atk, 0),
    rows.reduce((n, r) => n + r.def, 0),
    0,
    0,
    rows.reduce((n, r) => n + r.hp, 0),
    rows.reduce((n, r) => n + r.mp, 0),
    rows.reduce((n, r) => n + r.sp, 0),
  ]);
  const top = create.add({ jingjie: { level: cfg.top, floor: cfg.top } }),
    all = cfg.levels;
  assert.equal(top[0], all.reduce((n, r) => n + r.atk, 0) + cfg.weilie.atk);
  assert.equal(top[1], all.reduce((n, r) => n + r.def, 0) + cfg.weilie.def);
  assert.equal(top[2], cfg.weilie.crit);
  assert.equal(top[3], cfg.weilie.dodge);
  assert.equal(top[4], all.reduce((n, r) => n + r.hp, 0) + cfg.weilie.hp);
});

test("special() exposes the weilie proc only once it is active", () => {
  assert.equal(create.special({ jingjie: { level: 1, floor: 1 } }), null);
  assert.deepEqual(create.special({ jingjie: { level: cfg.top, floor: cfg.top } }), cfg.weilie.special);
});

test("tiers() is the cumulative +N Tầng bonus and is never part of add()", () => {
  assert.deepEqual(create.tiers({ jingjie: { level: 0, floor: 0 } }), {
    attPhai: 0,
    attGiangHo: 0,
    attOther: 0,
  });
  const top = create.tiers({ jingjie: { level: cfg.top, floor: cfg.top } });
  assert.equal(top.attPhai, cfg.levels.reduce((n, r) => n + r.attPhai, 0));
  assert.equal(top.attGiangHo, cfg.levels.reduce((n, r) => n + r.attGiangHo, 0));
  assert.equal(top.attOther, cfg.levels.reduce((n, r) => n + r.attOther, 0));
  assert.ok(top.attPhai > 0 && top.attGiangHo > 0 && top.attOther > 0);
});

test("init clamps a corrupt or hand-edited role", () => {
  const r = { jingjie: { level: 99, floor: 99, zhufu: -3, weilie: false } };
  create.init(r);
  assert.equal(r.jingjie.level, cfg.top);
  assert.equal(r.jingjie.floor, cfg.top);
  assert.equal(r.jingjie.zhufu, 0);
  assert.equal(r.jingjie.weilie, true, "being at the top realm implies the banner");
});

test("login pushes the state so the tab is populated before it is opened", () => {
  const h = harness({ level: 4, floor: 6, zhufu: 120 });
  h.m.login(h.ws);
  assert.deepEqual(h.state(), { open: true, level: 4, floor: 6, zhufu: 120, weilie: false });
});

const { test } = require("node:test"),
  assert = require("node:assert/strict");
const create = require("../src/gameplay/meridian.cjs");
const { Writer } = require("../src/network/codec.cjs");
const cfg = require("../data/meridian.json");

function harness({ tier = 1, used = 0, hoThe = false, slots = [], ready = true } = {}) {
  const packets = [];
  let saves = 0;
  const role = {
    id: 1,
    copper: 0,
    zhenqi: { now: 1000, max: 1000000 },
    inventory: { pages: 1, slots: slots.map((s) => ({ ...s })) },
    meridian: {
      tier,
      process: Array(8).fill(0),
      qihai: Array.from({ length: 8 }, () => ({ done: false, zhufu: 0 })),
      longChauUsed: used,
      hoThe,
      nextActionAt: 0,
    },
  };
  const ws = { ready, role };
  const m = create({
    send: (_ws, id, fn) => {
      const w = new Writer();
      fn(w);
      packets.push({ id, b: w.bytes() });
    },
    save: () => saves++,
    onChange: () => {},
    now: () => 0,
  });
  return {
    m,
    ws,
    role,
    saves: () => saves,
    text: () => {
      const p = packets.filter((p) => p.id === 112).at(-1);
      return p ? p.b.subarray(3).toString() : "";
    },
    count: (id) => role.inventory.slots.filter((it) => it.id === id).reduce((n, it) => n + it.count, 0),
    slot: (id) => role.inventory.slots.find((it) => it.id === id) || { id, count: 0 },
  };
}

test("using Long Châu from the bag in Chân Long feeds one into the Hộ Thể progress", () => {
  const h = harness({ used: 10, slots: [{ slot: 100, id: cfg.itemLongChau, count: 3 }] });
  assert.equal(h.m.use(h.ws, h.slot(cfg.itemLongChau)), true);
  assert.equal(h.role.meridian.longChauUsed, 11);
  assert.equal(h.count(cfg.itemLongChau), 2);
  assert.equal(h.saves(), 1);
  assert.match(h.text(), /11\/100/);
});

test("Long Châu before Chân Long is left to the generic item path", () => {
  const h = harness({ tier: 0, slots: [{ slot: 100, id: cfg.itemLongChau, count: 3 }] });
  assert.equal(h.m.use(h.ws, h.slot(cfg.itemLongChau)), false);
  assert.equal(h.count(cfg.itemLongChau), 3);
});

test("Long Châu past the cap is refused and kept", () => {
  const h = harness({ used: cfg.longChauMax, slots: [{ slot: 100, id: cfg.itemLongChau, count: 3 }] });
  assert.equal(h.m.use(h.ws, h.slot(cfg.itemLongChau)), true);
  assert.equal(h.role.meridian.longChauUsed, cfg.longChauMax);
  assert.equal(h.count(cfg.itemLongChau), 3);
  assert.match(h.text(), /Long Châu/);
});

test("Khí Chân Long Hộ Thể activates only once Long Châu is full", () => {
  const early = harness({ used: 50, slots: [{ slot: 100, id: cfg.itemHoThe, count: 1 }] });
  assert.equal(early.m.use(early.ws, early.slot(cfg.itemHoThe)), true);
  assert.equal(early.role.meridian.hoThe, false);
  assert.equal(early.count(cfg.itemHoThe), 1);

  const full = harness({ used: cfg.longChauMax, slots: [{ slot: 100, id: cfg.itemHoThe, count: 1 }] });
  assert.equal(full.m.use(full.ws, full.slot(cfg.itemHoThe)), true);
  assert.equal(full.role.meridian.hoThe, true);
  assert.equal(full.count(cfg.itemHoThe), 0);
  assert.equal(create.immuneToDanChi(full.role), true);
});

test("other items are not claimed, and immunity needs both Chân Long and Hộ Thể", () => {
  const h = harness({ slots: [{ slot: 100, id: 1010, count: 1 }] });
  assert.equal(h.m.use(h.ws, h.slot(1010)), false);
  assert.equal(create.immuneToDanChi({ meridian: { tier: 1, hoThe: false } }), false);
  assert.equal(create.immuneToDanChi({ meridian: { tier: 0, hoThe: true } }), false);
  const bare = {};
  assert.equal(create.immuneToDanChi(bare), false);
  assert.deepEqual(bare, {});
});

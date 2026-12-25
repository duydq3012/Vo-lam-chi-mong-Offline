// Skill-bar item keys / Tâm pháp (C1402/C1403 -> S1404/S1405), Thiết lập + guide progress
// (C590/C592 -> S595/S596/S598) and the guild packets that used to go unanswered (C1802/1807/1808).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Writer, validate } = require("../src/network/codec.cjs");
const createQuickbar = require("../src/gameplay/quickbar.cjs");
const createSettings = require("../src/gameplay/settings.cjs");
const createGuild = require("../src/gameplay/guild.cjs");

const body = (fn) => { const w = new Writer(); fn?.(w); return w.bytes(); };
function sink() {
  const packets = [];
  return { packets, send: (ws, id, fn) => packets.push({ ws, id, b: body(fn) }), last: (id) => packets.filter((p) => p.id === id).at(-1) };
}
function readBar(b) {
  const out = [];
  for (let i = 0, o = 1; i < b[0]; i++, o += 5) out.push([b[o], b.readInt32BE(o + 1)]);
  return out;
}
const skills = new Map([[300, { id: 300, mode: 2, tab: 1 }], [301, { id: 301, mode: 1, tab: 1 }]]);

test("a bag item dragged onto the bar is stored, replaces the skill there and comes back in S1404", () => {
  const s = sink(); let saves = 0;
  const q = createQuickbar({ send: s.send, save: () => saves++, skill: (id) => skills.get(id) });
  const role = { known: { 300: { slot: 2 }, 301: { slot: 3 } }, inventory: { slots: [{ slot: 104, id: 16001, count: 5 }] } };
  const ws = { ready: true, role };
  assert.equal(q.handle(ws, 1403, body((w) => w.i16(104).u8(3))), true);
  assert.equal(saves, 1);
  assert.equal(role.quickItems[2], 16001);
  assert.equal(role.known[301].slot, 0);
  const bar = readBar(s.last(1404).b);
  assert.equal(bar.length, 10);
  assert.deepEqual(bar[1], [1, 300]);
  assert.deepEqual(bar[2], [2, 16001]);

  // Moving it keeps one key per item; position 0 takes it off.
  q.handle(ws, 1403, body((w) => w.i16(104).u8(5)));
  assert.deepEqual(role.quickItems.filter(Boolean), [16001]);
  assert.equal(role.quickItems[4], 16001);
  q.handle(ws, 1403, body((w) => w.i16(104).u8(0)));
  assert.deepEqual(role.quickItems.filter(Boolean), []);

  // A skill put on a position clears the item there.
  q.handle(ws, 1403, body((w) => w.i16(104).u8(7)));
  q.clear(role, 7);
  assert.equal(role.quickItems[6], 0);

  // An empty bag slot or a bad position changes nothing but still answers.
  const before = s.packets.length;
  q.handle(ws, 1403, body((w) => w.i16(150).u8(1)));
  q.handle(ws, 1403, body((w) => w.i16(104).u8(11)));
  assert.equal(s.packets.length, before + 2);
  assert.deepEqual(role.quickItems.filter(Boolean), []);
  assert.throws(() => q.handle(ws, 1403, Buffer.alloc(2)), /length/);
});

test("the Tâm pháp pick accepts only a known passive skill and is echoed in S1405", () => {
  const s = sink();
  const q = createQuickbar({ send: s.send, save: () => {}, skill: (id) => skills.get(id) });
  const role = { known: { 300: { slot: 0 }, 301: { slot: 0 } }, inventory: { slots: [] } };
  const ws = { ready: true, role };
  q.handle(ws, 1402, body((w) => w.i32(301)));
  assert.equal(role.mental, undefined);
  assert.equal(s.last(1405).b.readInt32BE(0), 0);
  q.handle(ws, 1402, body((w) => w.i32(300)));
  assert.equal(role.mental, 300);
  s.packets.length = 0;
  q.state(ws);
  assert.deepEqual(s.packets.map((p) => p.id), [1404, 1405]);
});

test("settings are validated against the client table, stored and replayed at login", () => {
  const s = sink(); let saves = 0;
  const st = createSettings({ send: s.send, save: () => saves++ });
  const role = {}, ws = { ready: true, role };
  st.handle(ws, 590, body((w) => w.u8(10).i32(1)));   // refuseTrade
  st.handle(ws, 590, body((w) => w.u8(101).i32(30))); // fpsCap
  st.handle(ws, 590, body((w) => w.u8(101).i32(45))); // not an allowed value
  st.handle(ws, 590, body((w) => w.u8(6).i32(1)));    // not a key
  assert.deepEqual(role.settings, { 10: 1, 101: 30 });
  assert.equal(saves, 2);
  assert.deepEqual(s.packets.filter((p) => p.id === 596).map((p) => [...p.b]), [[10, 0, 0, 0, 1, 0], [101, 0, 0, 0, 30, 0]]);
  assert.equal(createSettings.refuses(role, createSettings.REFUSE.trade), true);
  assert.equal(createSettings.refuses(role, createSettings.REFUSE.team), false);

  st.handle(ws, 592, Buffer.from([0, 1, 3, 24]));
  st.handle(ws, 592, Buffer.from([0, 0, 250, 1])); // unknown step
  assert.deepEqual(Object.keys(role.guide), ["3"]);

  s.packets.length = 0;
  st.login(ws);
  const list = s.last(595).b;
  assert.equal(list[0], 2);
  const guide = s.last(598).b, n = guide[0];
  assert.ok(n >= 26 + 17);
  const rows = Array.from({ length: n }, (_, i) => [...guide.subarray(1 + i * 4, 5 + i * 4)]);
  assert.deepEqual(rows.find((r) => r[2] === 3), [0, 1, 3, 24]);
  assert.deepEqual(rows.find((r) => r[2] === 101), [0, 0, 101, 0]);
  validate(590, Buffer.alloc(5)); validate(592, Buffer.alloc(4));
  assert.throws(() => validate(590, Buffer.alloc(4)), /length/);
});

test("the NPC-dialog guide arrows end after three showings and the feature tours never start by themselves", () => {
  const s = sink(), st = createSettings({ send: s.send, save: () => {} });
  const role = { guide: { 2: { type: 0, done: false, count: 1 }, 3: { type: 0, done: false, count: 7 }, 1: { type: 0, done: false, count: 2 } } };
  const ws = { ready: true, role };
  st.login(ws);
  const guide = s.last(598).b, rows = Array.from({ length: guide[0] }, (_, i) => [...guide.subarray(1 + i * 4, 5 + i * 4)]);
  const row = (id) => rows.find((r) => r[2] === id);
  assert.deepEqual(row(3), [0, 1, 3, 24], "seen 7 times: done at its full count");
  assert.deepEqual(row(2), [0, 0, 2, 1], "seen once: still shown");
  assert.deepEqual(row(1), [0, 0, 1, 2], "a step whose max is 3 keeps the client's own count");
  for (let id = 106; id <= 117; id++) assert.deepEqual(row(id), [0, 1, id, 1], `tour ${id} sent as seen`);
  assert.deepEqual(row(101), [0, 0, 101, 0]);
  s.packets.length = 0;
  st.handle(ws, 592, Buffer.from([0, 0, 2, 2]));
  assert.equal(s.packets.filter((p) => p.id === 599).length, 0);
  st.handle(ws, 592, Buffer.from([0, 0, 2, 3]));
  assert.deepEqual([...s.last(599).b], [0, 1, 2, 46], "the third showing ends the arrow at once");
});
function guildFixture() {
  const roles = [1, 2].map((id) => ({ id, name: "P" + id, level: 30, copper: 3000000, inventory: { slots: [{ slot: 100, id: 1209, count: 1 }] } }));
  const clients = new Set(roles.map((role) => ({ ready: true, role }))), s = sink();
  const api = createGuild({ send: s.send, clients, roles: () => roles, save: () => {} });
  const [a, b] = [...clients];
  api.handle(a, 1801, body((w) => w.str("Bang A").str("x").str("Cờ A").u8(1)));
  return { roles, s, api, a, b };
}
const result = (p) => [p.b[0], p.b[1]];

test("guild rename is leader-only, checks the name and charges the local price", () => {
  const { roles, s, api, a, b } = guildFixture();
  api.handle(b, 1808, body((w) => w.str("Bang B")));
  assert.deepEqual(result(s.last(481)), [22, 0]);
  api.handle(a, 1808, body((w) => w.str("X")));
  assert.deepEqual(result(s.last(481)), [22, 0]);
  assert.equal(roles[0].guildData.name, "Bang A");
  api.handle(a, 1808, body((w) => w.str("Bang B")));
  assert.deepEqual(result(s.last(481)), [22, 1]);
  assert.equal(roles[0].guildData.name, "Bang B");
  assert.equal(roles[0].copper, 3000000 - 1000000 - 1000000);
});

test("flag level-up and the expansion-charm exchange get a refusal instead of silence", () => {
  const { s, api, a } = guildFixture();
  api.handle(a, 1802, Buffer.from([1]));
  assert.deepEqual(result(s.last(481)), [18, 0]);
  api.handle(a, 1807, Buffer.alloc(0));
  assert.deepEqual(result(s.last(481)), [20, 0]);
  assert.throws(() => api.handle(a, 1807, Buffer.from([1])), /length/);
});

test("a guild invitation respects the target's refuse-guild setting", () => {
  const { roles, s, api, a } = guildFixture();
  roles[1].settings = { 11: 1 };
  api.handle(a, 458, body((w) => w.str("P2")));
  assert.equal(s.packets.some((p) => p.id === 482), false);
  assert.deepEqual(result(s.last(481)), [5, 0]);
  roles[1].settings = { 11: 0 };
  api.handle(a, 458, body((w) => w.str("P2")));
  assert.equal(s.packets.some((p) => p.id === 482), true);
});

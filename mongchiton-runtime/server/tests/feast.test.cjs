// Yến tiệc / Tiệc cưới (feast.cjs): the three reply readers round-trip, the couple-skill cast and
// cooldown, a held banquet shows in the list, give → dine grants EXP + chân khí with a daily cap,
// the gift list, state persistence and the login reminder.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const create = require("../src/gameplay/feast.cjs");
const { Writer } = require("../src/network/codec.cjs");
const rules = require("../data/feast-rules.json");

const { C_HOST, C_GIVE, C_DINE, C_CLAIM, C_GIFTS, C_INTERACT, C_LIST, C_SKILL, S_LEAD, S_GIFTS, S_VIEW, S_LIST, S_SKILL_CD } = create.packets;

class Reader {
  constructor(b) { this.b = b; this.o = 0; }
  u8() { return this.b.readUInt8(this.o++); }
  u16() { const v = this.b.readUInt16BE(this.o); this.o += 2; return v; }
  i16() { const v = this.b.readInt16BE(this.o); this.o += 2; return v; }
  i32() { const v = this.b.readInt32BE(this.o); this.o += 4; return v; }
  u32() { const v = this.b.readUInt32BE(this.o); this.o += 4; return v; }
  f64() { const v = this.b.readDoubleBE(this.o); this.o += 8; return v; }
  str() { const n = this.u16(), s = this.b.subarray(this.o, this.o + n).toString(); this.o += n; return s; }
}
function readGifts(b) { // y
  const r = new Reader(b), out = { name: r.str(), count: r.i32(), sum: r.f64(), mine: r.f64(), page: r.u8(), pages: r.u8(), rows: [] };
  for (let n = r.u8(); n > 0; n--) out.rows.push({ id: r.i32(), name: r.str(), level: r.u16(), online: r.u8() === 1, copper: r.f64() });
  assert.equal(r.o, b.length, "gifts reader consumed the whole body");
  return out;
}
function readView(b) { // v
  const r = new Reader(b), out = { feastId: r.i32(), type: r.u8(), tableId: r.i32(), name: r.str(), gave: r.u8() === 1, sceneId: r.i32(), x: r.i16(), y: r.i16(), dis: r.i16(), left: r.i32(), exp: r.f64(), zhenqi: r.i32(), gifts: r.i32(), minCopper: r.i32() };
  assert.equal(r.o, b.length, "view reader consumed the whole body");
  return out;
}
function readList(b) { // N
  const r = new Reader(b), out = { page: r.u8(), pages: r.u8(), rows: [] };
  for (let n = r.u8(); n > 0; n--) out.rows.push({ id: r.i32(), type: r.u8(), start: r.f64(), state: r.u8(), groom: r.str(), bride: r.str(), channel: r.u8() });
  assert.equal(r.o, b.length, "list reader consumed the whole body");
  return out;
}
function readCd(b) { const r = new Reader(b); return { skill: r.i32(), ms: r.u32() }; }
function readLead(b) { const r = new Reader(b); return { kind: r.u8(), arg1: r.i32(), type: r.u8(), channel: r.u8() }; }

function harness(opts = {}) {
  const { married = true, tier = 3, learned = [6003, 6004], copper = 1e9, clock = [1_000_000] } = opts;
  const packets = [];
  let saves = 0, changes = 0, zhenqis = 0;
  const role = { id: 10, name: "Chú Rể", level: 90, copper, zhenqi: { now: 0, max: 1_000_000 }, exp: 0,
    wedding: married ? { spouse: 20, spouseName: "Cô Dâu", husband: "Chú Rể", wife: "Cô Dâu", favor: 30000 } : { spouse: 0 } };
  const spouse = { id: 20, name: "Cô Dâu", level: 88, wedding: { spouse: 10 } };
  const wedding = {
    state: (r) => r.wedding,
    feastTier: () => tier,
    coupleSkills: () => learned.slice(),
  };
  const m = create({
    send: (_ws, id, fn) => { const w = new Writer(); fn(w); packets.push({ id, b: w.bytes() }); },
    save: () => saves++, roles: () => [role, spouse], wedding,
    reward: (r, exp) => { r.exp = (r.exp || 0) + exp; return 0; },
    onChange: () => changes++, onZhenqi: () => zhenqis++, now: () => clock[0], random: () => 0.5,
  });
  const ws = { ready: true, role };
  return { m, ws, role, spouse, packets, clock, saves: () => saves, changes: () => changes,
    last: (id) => packets.filter((p) => p.id === id).at(-1)?.b,
    send: (id, body) => m.handle(ws, id, body),
    text: () => { const p = packets.filter((p) => p.id === 112).at(-1); return p ? p.b.subarray(3).toString() : ""; } };
}

test("reply readers round-trip at the client's sizes", () => {
  const h = harness();
  assert.equal(h.m.host(h.ws, 2), null);
  h.send(C_LIST, new Writer().u8(1).bytes());
  const list = readList(h.last(S_LIST));
  assert.equal(list.rows.length, 1);
  assert.equal(list.rows[0].type, 2);
  assert.equal(list.rows[0].groom, "Chú Rể");
  const id = list.rows[0].id;
  h.send(C_INTERACT, new Writer().i32(id).i32(-1).bytes());
  const view = readView(h.last(S_VIEW));
  assert.equal(view.feastId, id);
  assert.equal(view.type, 2);
  assert.equal(view.minCopper, create.TYPES.find((t) => t.type === 2).minCopper);
  h.send(C_GIFTS, new Writer().u8(1).bytes());
  readGifts(h.last(S_GIFTS)); // round-trips (empty is fine)
});

test("couple skill cast answers with a cooldown and then throttles", () => {
  const h = harness();
  h.send(C_SKILL, new Writer().i32(6003).bytes());
  const cd = readCd(h.last(S_SKILL_CD));
  assert.equal(cd.skill, 6003);
  assert.equal(cd.ms, rules.coupleSkillCooldownMs);
  // A second cast inside the cooldown sends no new 1179.
  const before = h.packets.filter((p) => p.id === S_SKILL_CD).length;
  h.send(C_SKILL, new Writer().i32(6003).bytes());
  assert.equal(h.packets.filter((p) => p.id === S_SKILL_CD).length, before, "throttled");
  // An unlearned / wrong skill is refused with a notice.
  const no = harness({ learned: [] });
  no.send(C_SKILL, new Writer().i32(6003).bytes());
  assert.match(no.text(), /Chưa học/);
  assert.equal(no.last(S_SKILL_CD), undefined);
});

test("host is gated by favor tier; a single player cannot host", () => {
  assert.equal(harness({ married: false }).m.host({ role: { id: 10, wedding: { spouse: 0 } } }, 1), "Cần có phối ngẫu mới tổ chức được tiệc cưới.");
  const low = harness({ tier: 1 });
  assert.match(low.m.host(low.ws, 3), /thân mật chưa đủ/);
  assert.equal(low.m.host(low.ws, 1), null, "tier 1 is allowed");
});

test("give then dine grants EXP + chân khí, within the daily cap", () => {
  const h = harness();
  h.m.host(h.ws, 3);
  const id = [...h.m.banquets.keys()][0];
  h.send(C_INTERACT, new Writer().i32(id).i32(-1).bytes()); // open → attending
  assert.equal(readView(h.last(S_VIEW)).gave, false);
  const copper0 = h.role.copper;
  h.send(C_GIVE, new Writer().i32(id).i32(300000).bytes()); // a 300,000 đồng lì xì
  assert.equal(h.role.copper, copper0 - 300000, "lì xì deducted");
  assert.equal(readView(h.last(S_VIEW)).gave, true, "now may dine");
  // Dine: one serving grants type-3 exp + chân khí.
  h.send(C_INTERACT, new Writer().i32(0).i32(id).bytes());
  assert.equal(h.role.exp, rules.dine.expPerServing["3"], "exp granted");
  assert.equal(h.role.zhenqi.now, rules.dine.zhenqiPerServing["3"], "chân khí granted");
  assert.equal(h.role.feast.servings, 1);
  // The serving cooldown blocks an immediate second dine; after it, the cap is reached eventually.
  h.send(C_INTERACT, new Writer().i32(0).i32(id).bytes());
  assert.equal(h.role.feast.servings, 1, "cooldown held the second serving");
  h.clock[0] += rules.dine.cooldownMs + 1;
  h.send(C_INTERACT, new Writer().i32(0).i32(id).bytes());
  assert.equal(h.role.feast.servings, 2, "second serving after the cooldown");
});

test("giving records a claimable red packet for the host couple", () => {
  const h = harness();
  h.m.host(h.ws, 1);
  const id = [...h.m.banquets.keys()][0];
  h.send(C_INTERACT, new Writer().i32(id).i32(-1).bytes());
  h.send(C_GIVE, new Writer().i32(id).i32(80000).bytes());
  h.send(C_GIFTS, new Writer().u8(1).bytes());
  const gifts = readGifts(h.last(S_GIFTS));
  assert.ok(gifts.rows.length >= 1, "a lì xì row");
  assert.equal(gifts.sum, 40000, "half the lì xì is the couple's share");
});

test("C1160 hosts the chosen banquet type and charges only the host", () => {
  const h = harness();
  const copper0 = h.role.copper;
  h.send(C_HOST, new Writer().u8(3).bytes());
  assert.equal(h.m.banquets.size, 1, "a banquet now exists");
  assert.equal([...h.m.banquets.values()][0].type, 3);
  assert.equal(h.role.copper, copper0 - rules.hostCopper["3"], "the hosting fee, not a lì xì");
  assert.equal(readList(h.last(S_LIST)).rows.length, 1, "the list is pushed");
  // A second press does not open (or charge for) another banquet.
  h.send(C_HOST, new Writer().u8(3).bytes());
  assert.equal(h.m.banquets.size, 1);
  assert.equal(h.role.copper, copper0 - rules.hostCopper["3"]);
  // A guest who opened that banquet and presses host is refused, not charged.
  const guest = harness({ married: false });
  guest.m.banquets.set(1, { ...[...h.m.banquets.values()][0], guests: new Set() });
  guest.send(C_INTERACT, new Writer().i32(1).i32(-1).bytes());
  const g0 = guest.role.copper;
  guest.send(C_HOST, new Writer().u8(3).bytes());
  assert.equal(guest.role.copper, g0);
  assert.match(guest.text(), /phối ngẫu/);
});

test("C1161 answers the requested page, so the client accepts page 2", () => {
  const h = harness();
  const f = create.init(h.role);
  for (let i = 0; i < 12; i++) f.gifts.push({ id: i + 1, fromName: "K" + i, level: 1, copper: 1000 });
  h.send(C_GIFTS, new Writer().u8(2).bytes());
  const g = readGifts(h.last(S_GIFTS));
  assert.equal(g.page, 2);
  assert.equal(g.pages, 2);
  assert.equal(g.rows.length, 4);
});

test("C1163 gives a free amount of at least the banquet's minimum to the named banquet", () => {
  const h = harness();
  h.m.host(h.ws, 2);
  const id = [...h.m.banquets.keys()][0];
  const min = create.TYPES.find((t) => t.type === 2).minCopper;
  const copper0 = h.role.copper;
  h.send(C_GIVE, new Writer().i32(id).i32(min - 1).bytes());
  assert.equal(h.role.copper, copper0, "below the minimum is refused");
  h.send(C_GIVE, new Writer().i32(id).i32(min).bytes());
  assert.equal(h.role.copper, copper0 - min);
  assert.equal(readView(h.last(S_VIEW)).gave, true);
  const poor = harness();
  poor.m.host(poor.ws, 1);
  poor.role.copper = 10;
  poor.send(C_GIVE, new Writer().i32([...poor.m.banquets.keys()][0]).i32(60000).bytes());
  assert.equal(poor.role.copper, 10);
  assert.match(poor.text(), /Không đủ đồng/);
  assert.throws(() => h.send(C_GIVE, Buffer.alloc(1)), /feast packet length/);
});

test("C1164 dines at the view's table after giving", () => {
  const h = harness();
  h.m.host(h.ws, 1);
  const b = [...h.m.banquets.values()][0];
  h.send(C_GIVE, new Writer().i32(b.id).i32(60000).bytes());
  const view = readView(h.last(S_VIEW));
  h.send(C_DINE, new Writer().i32(view.tableId).bytes());
  assert.equal(h.role.feast.servings, 1);
  assert.equal(h.role.exp, rules.dine.expPerServing["1"]);
});

test("C1165 pays out the unclaimed red packets once", () => {
  const h = harness({ copper: 0 });
  const f = create.init(h.role);
  f.gifts.push({ id: 1, copper: 500, claimed: false }, { id: 2, copper: 700 }, { id: 3, copper: 900, claimed: true });
  h.send(C_CLAIM, Buffer.alloc(0));
  assert.equal(h.role.copper, 1200);
  assert.ok(f.gifts.every((g) => g.claimed));
  h.send(C_CLAIM, Buffer.alloc(0));
  assert.equal(h.role.copper, 1200, "nothing paid twice");
  // The login reminder no longer fires.
  const before = h.packets.filter((p) => p.id === S_LEAD).length;
  h.m.login(h.ws);
  assert.equal(h.packets.filter((p) => p.id === S_LEAD).length, before);
});

test("inbound sizes match the client's writers", () => {
  assert.deepEqual(create.packets.sizes, { 1160: 1, 1161: 1, 1162: 8, 1163: 8, 1164: 4, 1165: 0, 1166: 1, 1167: 4 });
});

test("state survives a save round trip and the login reminder fires on unclaimed gifts", () => {
  const h = harness();
  create.init(h.role);
  h.role.feast.gifts.push({ id: 1, from: 2, fromName: "X", level: 5, online: false, copper: 1000, claimed: false });
  const copy = JSON.parse(JSON.stringify(h.role));
  const f = create.init(copy);
  assert.equal(f.gifts.length, 1);
  // login pushes the reminder lead (kind 1) because a gift is unclaimed.
  h.m.login(h.ws);
  const lead = readLead(h.last(S_LEAD));
  assert.equal(lead.kind, 1);
});

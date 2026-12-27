const { test } = require('node:test'), assert = require('node:assert/strict');
const { Writer } = require('../src/network/codec.cjs');
const create = require('../src/gameplay/mentor.cjs');
const data = require('../../resolved-data/client-data/mentor.json');

const body = fn => { const w = new Writer(); fn?.(w); return w.bytes(); };
// S 879 readers, mirroring the ones in src/chunk-QKOR3L2W.js.
function read(b) {
  let p = 0;
  const take = n => { const at = p; p += n; return at; };
  return { u8: () => b.readUInt8(take(1)), u16: () => b.readUInt16BE(take(2)),
    i32: () => b.readInt32BE(take(4)), f64: () => b.readDoubleBE(take(8)),
    str: () => { const n = b.readUInt16BE(take(2)), at = take(n); return b.toString('utf8', at, at + n); },
    left: () => b.length - p };
}
function peer(id, name, extra = {}) {
  return { ready: true, role: { id, name, level: 20, party: 1, head: 10, body: 158, exp: 0, free: 0, known: {}, inventory: { pages: 1, slots: [] }, ...extra } };
}
function harness(peers, opts = {}) {
  const packets = [];
  const api = create({
    send: (p, id, fn) => packets.push({ p, id, b: body(fn) }),
    clients: new Set(peers), roles: () => peers.map(p => p.role),
    save: () => {}, stats: () => ({ hp: 100, atk: 10, def: 5 }),
    writeItem: (w, it) => w.i16(it.slot).i32(it.id).i32(it.count || 1).u8(0).u8(1).i32(0).u8(0).u8(0).u8(0).i32(0).u8(0).u8(0).u8(0).u8(0),
    ...opts,
  });
  const last = (id, who) => [...packets].reverse().find(x => x.id === 879 && x.b[0] === id && (!who || x.p === who));
  return { api, packets, last };
}

test('bái sư needs consent and both sides then see the sư môn roster', () => {
  const a = peer(1, 'Master'), b = peer(2, 'Disciple');
  const { api, last } = harness([a, b]);
  // b asks a to be its master: mode 0.
  api.handle(b, 878, body(w => w.u8(3).u8(0).i32(1)));
  const ask = last(3, a);
  assert.ok(ask, 'the master gets the Ask packet');
  const q = read(ask.b.subarray(1));
  assert.equal(q.u8(), 1, 'kind 1 = "wants to bái sư you"');
  assert.equal(q.i32(), 2);
  assert.equal(q.str(), 'Disciple');
  // Refusal leaves nobody bound.
  api.handle(a, 878, body(w => w.u8(4).u8(1).i32(2).u8(0)));
  assert.equal(api.state(b.role).master, 0);
  // A stale answer is ignored, a fresh accept binds.
  api.handle(b, 878, body(w => w.u8(3).u8(0).i32(1)));
  api.handle(a, 878, body(w => w.u8(4).u8(1).i32(2).u8(1)));
  assert.equal(api.state(b.role).master, 1);
  assert.deepEqual(api.state(a.role).disciples.map(d => d.id), [2]);

  api.handle(b, 878, body(w => w.u8(1)));
  const mine = read(last(1, b).b.subarray(1));
  assert.equal(mine.u8(), 0, 'type 0 = disciple view');
  assert.equal(mine.u8(), 1);
  assert.equal(mine.i32(), 1);
  assert.equal(mine.u8(), 1, 'the row flagged master is the sư phụ');

  api.handle(a, 878, body(w => w.u8(1)));
  const theirs = read(last(1, a).b.subarray(1));
  assert.equal(theirs.u8(), 1, 'type 1 = master view');
  assert.equal(theirs.u8(), 1);
  theirs.i32(); assert.equal(theirs.u8(), 0, 'disciples are not flagged master');
});

test('auto-accept, title, kick and leave', () => {
  const a = peer(1, 'Master'), b = peer(2, 'Disciple'), c = peer(3, 'Other');
  const { api } = harness([a, b, c]);
  api.handle(a, 878, body(w => w.u8(7).u8(1)));
  assert.equal(api.state(a.role).auto, true);
  api.handle(b, 878, body(w => w.u8(3).u8(0).i32(1)));
  assert.equal(api.state(b.role).master, 1, 'auto-accept skips the Ask round trip');

  api.handle(a, 878, body(w => w.u8(15).i32(2).str('Danh Hiệu Rất Dài')));
  assert.equal([...api.state(a.role).disciples[0].title].length, 8, 'title is clamped to 8 chars');
  api.handle(c, 878, body(w => w.u8(15).i32(2).str('x')));
  assert.notEqual(api.state(a.role).disciples[0].title, 'x', 'only the master may retitle');

  api.handle(c, 878, body(w => w.u8(6).i32(2)));
  assert.equal(api.state(b.role).master, 1, 'a stranger cannot kick');
  api.handle(b, 878, body(w => w.u8(5)));
  assert.equal(api.state(b.role).master, 0);
  assert.deepEqual(api.state(a.role).disciples, []);
});

test('rewards accrue every five disciple levels and claim through the captured ops', () => {
  const a = peer(1, 'Master'), b = peer(2, 'Disciple', { level: 20 });
  const { api, last } = harness([a, b]);
  api.bind(a.role, b.role);
  b.role.level = 31;
  api.tick(b);
  const m = api.state(b.role);
  assert.ok(m.pending.exp > 0 && m.pending.prestige > 0, 'the disciple accrues');
  const row = api.state(a.role).disciples[0];
  assert.ok(row.exp > 0 && row.prestige > 0, 'the master accrues per disciple');

  api.handle(a, 878, body(w => w.u8(9).u8(1)));
  const rewards = read(last(9, a).b.subarray(1));
  assert.equal(rewards.u8(), 1); assert.equal(rewards.u8(), 1); assert.equal(rewards.u8(), 1);
  assert.equal(rewards.i32(), 2); assert.equal(rewards.str(), 'Disciple'); assert.equal(rewards.u16(), 31);
  assert.equal(rewards.f64(), row.exp);

  const prestige = row.prestige;
  api.handle(a, 878, body(w => w.u8(8).i32(2)));
  assert.equal(api.state(a.role).prestige, prestige);
  assert.equal(api.state(a.role).disciples[0].exp, 0);
  assert.equal(last(8, a).b[1], 1, 'Claimed answers ok');

  const pending = m.pending.prestige;
  api.handle(b, 878, body(w => w.u8(11)));
  assert.equal(api.state(b.role).prestige, pending);
  assert.equal(api.state(b.role).pending.prestige, 0);
});

test('prestige shop charges the captured price and refuses when short', () => {
  const a = peer(1, 'Master'), row = data.shop[0];
  const granted = [];
  const { api, last } = harness([a], { grant: (r, id, n) => (granted.push([id, n]), true) });
  api.handle(a, 878, body(w => w.u8(17).u8(3)));
  const shop = read(last(17, a).b.subarray(1));
  assert.equal(shop.u8(), 3, 'the shop kind echoes mentor.json shop[].type');
  assert.equal(shop.u8(), data.shop.length);
  assert.equal(shop.i32(), row.id); assert.equal(shop.i32(), row.item); assert.equal(shop.i32(), row.price);

  api.handle(a, 878, body(w => w.u8(18).i32(row.id).u16(2)));
  assert.deepEqual(granted, [], 'no prestige, no purchase');
  api.state(a.role).prestige = row.price * 2;
  api.handle(a, 878, body(w => w.u8(18).i32(row.id).u16(2)));
  assert.deepEqual(granted, [[row.item, 2]]);
  assert.equal(api.state(a.role).prestige, 0);
  assert.ok(last(18, a), 'Bought is sent back');
});

test('Ân Sư Lệnh is consumed for the catalogued exp and only once reported used', () => {
  const a = peer(1, 'Master', { level: 50, inventory: { pages: 1, slots: [{ slot: 100, id: data.anSu.id, count: 1 }] } });
  const { api, last } = harness([a]);
  api.handle(a, 878, body(w => w.u8(14)));
  assert.deepEqual(a.role.inventory.slots, []);
  const progression = require('../src/gameplay/progression.cjs');
  assert.equal(a.role.level, 50);
  assert.equal(a.role.exp, progression.pillExp(50000000, 50), 'the catalogued drugValue, capped like every EXP pill');
  assert.equal(api.state(a.role).usedAnSu, true);
  assert.equal(last(15, a).b[5] & 2, 2, 'the Self flags byte reports usedAnSu');
  api.handle(a, 878, body(w => w.u8(14)));
  assert.equal(a.role.inventory.slots.length, 0, 'nothing left to spend');
});

test('candidate paging echoes the request mode and carries the claimable totals', () => {
  const a = peer(1, 'Seeker'), b = peer(2, 'Teacher'), c = peer(3, 'Young', { level: 10 });
  const { api, last } = harness([a, b, c]);
  api.state(a.role).pending = { exp: 1234, prestige: 7 };
  api.handle(a, 878, body(w => w.u8(2).u8(0).i32(1).u8(10)));
  const q = read(last(2, a).b.subarray(1));
  assert.equal(q.u8(), 0, 'mode echo');
  assert.equal(q.i32(), 1); assert.equal(q.i32(), 1);
  assert.equal(q.u8(), 1, 'only the level-15 candidate is listed');
  assert.equal(q.i32(), 2); assert.equal(q.str(), 'Teacher'); assert.equal(q.u16(), 20);
  assert.equal(q.u16(), 0); assert.equal(q.u16(), data.maxSlot); q.u8();
  assert.equal(q.f64(), 1234); assert.equal(q.i32(), 7);
  assert.equal(q.left(), 0, 'the Candidates body is fully consumed');
});

test('the level gate, self-targeting and malformed bodies are refused', () => {
  const a = peer(1, 'Low', { level: 14 }), b = peer(2, 'Teacher');
  const { api } = harness([a, b]);
  api.handle(a, 878, body(w => w.u8(3).u8(0).i32(2)));
  assert.equal(api.state(a.role).master, 0, 'below level 15 nobody may bái sư');
  a.role.level = 20;
  api.handle(a, 878, body(w => w.u8(3).u8(0).i32(1)));
  assert.equal(api.state(a.role).master, 0, 'self-targeting is refused');
  assert.throws(() => api.handle(a, 878, body(w => w.u8(1).u8(0))), /length/);
  assert.throws(() => api.handle(a, 878, body(w => w.u8(6))), /length/);
  assert.equal(api.handle(a, 877, body(w => w.u8(1))), false, 'other packets pass through');
});

test('Cường Thân Dược: the master hands it out daily and the disciple takes it', () => {
  const a = peer(1, 'Master'), b = peer(2, 'Disciple');
  const granted = [];
  const { api, packets } = harness([a, b], { grant: (r, id, n) => (granted.push([r.id, id, n]), true) });
  const id = create.constants.MEDICINE_ID_DEFAULT;
  const notices = who => packets.filter(x => x.id === 112 && x.p === who).length;
  // The item exists in the local catalog, so a splice of server/data/original-items.json
  // makes the grant land in a real bag slot.
  assert.ok(require('../data/original-items.json').items.some(d => d.id === id));

  // Without a disciple there is nothing to hand out; without a sư phụ nothing to take.
  api.handle(a, 878, body(w => w.u8(12)));
  api.handle(b, 878, body(w => w.u8(13)));
  assert.deepEqual(granted, []);

  api.bind(a.role, b.role);
  // The disciple cannot take it before the master has made it.
  api.handle(b, 878, body(w => w.u8(13)));
  assert.deepEqual(granted, []);
  assert.ok(notices(b) >= 2, 'refusals are explained in Vietnamese');

  api.handle(a, 878, body(w => w.u8(12)));
  assert.deepEqual(granted, [[1, id, 1]], 'the master keeps one dose');
  assert.equal(api.state(a.role).prestige, create.constants.MEDICINE_PRESTIGE);
  api.handle(a, 878, body(w => w.u8(12)));
  assert.equal(granted.length, 1, 'once a day only');

  api.handle(b, 878, body(w => w.u8(13)));
  assert.deepEqual(granted.at(-1), [2, id, 1]);
  api.handle(b, 878, body(w => w.u8(13)));
  assert.equal(granted.length, 2, 'once a day only');

  // The daily locks are separate, so a master who is also a disciple is not blocked.
  const m = api.state(a.role);
  assert.ok(m.craftDay && !m.takeDay);
  assert.equal(m.medicineDay, undefined, 'the pre-split field is folded away');
  // A full bag refuses without consuming the day.
  const c = peer(3, 'Full'), d = peer(4, 'Pupil');
  const full = harness([c, d], { grant: () => false });
  full.api.bind(c.role, d.role);
  full.api.handle(c, 878, body(w => w.u8(12)));
  assert.equal(full.api.state(c.role).craftDay, '');
});

test('a pre-split save keeps its Cường Thân Dược day', () => {
  const a = peer(1, 'Old');
  const { api } = harness([a]);
  a.role.mentor = { medicineDay: '2026-12-04' };
  const m = api.state(a.role);
  assert.equal(m.craftDay, '2026-12-04');
  assert.equal(m.takeDay, '2026-12-04');
});

test('Info answers with the client Ot layout and the mentor Info op', () => {
  const a = peer(1, 'Viewer'), b = peer(2, 'Shown', { look: [], inventory: { pages: 1, slots: [{ slot: 1, id: 2001, count: 1 }] } });
  const { api, last } = harness([a, b]);
  api.handle(a, 878, body(w => w.u8(16).i32(2)));
  const q = read(last(16, a).b.subarray(1));
  assert.equal(q.i32(), 2); assert.equal(q.i32(), 158);
  const look = q.u8(); for (let i = 0; i < look; i++) { q.u8(); q.i32(); }
  assert.ok(q.f64() >= 0, 'power'); assert.ok(q.f64() >= 0, 'realm');
  assert.equal(q.u8(), 1, 'one worn item');
  q.u16(); assert.equal(q.i32(), 2001);
});

test('a live bot asked to be sư phụ agrees at once, since the bot process never answers an ask', () => {
  const prefix = require('../data/economy.json').botAccountPrefixes[0];
  const bot = peer(1, 'Bot Sư Phụ', { account: prefix + '001' }), me = peer(2, 'Người Chơi');
  const { api, packets } = harness([bot, me]);
  api.handle(me, 878, body(w => w.u8(3).u8(0).i32(1)));
  assert.equal(api.state(me.role).master, 1, 'bound without waiting for an answer');
  assert.equal(packets.some(x => x.id === 879 && x.b[0] === 3 && x.p === bot), false, 'no Ask is sent to the bot');
  const told = packets.filter(x => x.id === 112 && x.p === me).map(x => x.b.toString('utf8', 3));
  assert.ok(told.some(t => t.includes('đã đồng ý')), 'the player is told');
});

test('an ask to a player says it was sent, and a refusal is reported back', () => {
  const a = peer(1, 'Master'), b = peer(2, 'Disciple');
  const { api, packets } = harness([a, b]);
  api.handle(b, 878, body(w => w.u8(3).u8(0).i32(1)));
  api.handle(a, 878, body(w => w.u8(4).u8(1).i32(2).u8(0)));
  const told = packets.filter(x => x.id === 112 && x.p === b).map(x => x.b.toString('utf8', 3));
  assert.ok(told.some(t => t.includes('Đã gửi lời mời')));
  assert.ok(told.some(t => t.includes('từ chối')));
});

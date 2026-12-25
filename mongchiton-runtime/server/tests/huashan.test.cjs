const test = require('node:test');
const assert = require('node:assert/strict');
const { Writer } = require('../src/network/codec.cjs');
const factory = require('../src/gameplay/huashan.cjs');

// A reader shaped like the client's: the readers in main.js (v$/T$/x$/_$/C$/E$/S$/A$) and the two cannon
// readers it shares with Bang Chiến (`D`/`g` in chunk-7OQ5SQ62.js) consume exactly these layouts.
function read(buffer) {
  let p = 0;
  const take = n => { assert.ok(p + n <= buffer.length, 'short packet'); const at = p; p += n; return at; };
  return {
    u8: () => buffer.readUInt8(take(1)),
    i16: () => buffer.readInt16BE(take(2)),
    u16: () => buffer.readUInt16BE(take(2)),
    i32: () => buffer.readInt32BE(take(4)),
    u32: () => buffer.readUInt32BE(take(4)),
    f64: () => buffer.readDoubleBE(take(8)),
    str: () => { const n = buffer.readUInt16BE(take(2)); return buffer.toString('utf8', take(n), p); },
    get left() { return buffer.length - p; },
  };
}

const DATA = factory.data;
const SCENE = DATA.scene;
const SWORD = type => DATA.swords.find(s => s.type === type);
// Captured window: Monday and Thursday, 21:00-22:00. 2026-01-05 is a Monday.
const openTime = () => new Date(2026, 0, 5, 21, 10, 0).getTime();
const closedTime = () => new Date(2026, 0, 6, 21, 10, 0).getTime();   // Tuesday, same hour

function harness(count = 3, overrides = {}, opts = {}) {
  const roleList = [];
  const clients = new Set();
  const sent = [];
  const hits = [];
  let clock = openTime();
  const added = new Map();
  for (let i = 0; i < count; i++) {
    const role = { id: 100 + i, name: 'Khach' + i, level: 60, scene: 1001, x: 10, y: 10,
      copper: 10000000, exp: 0, mounts: { list: [] }, free: 0 };
    roleList.push(role);
    clients.add({ ready: true, role });
  }
  const api = factory({
    send: (ws, id, fn) => { const w = new Writer(); fn(w); sent.push({ ws, id, body: w.bytes() }); },
    clients,
    roles: () => roleList,
    save: () => {},
    world: { add: e => added.set(e.id, e), remove: e => added.delete(e.id) },
    transfer: (ws, scene) => { ws.role.scene = scene; ws.role.x = 80; ws.role.y = 75; return true; },
    guildOf: opts.guildOf,
    earn: opts.earn,
    hurt: (target, amount, by) => { hits.push({ target, amount, by }); return !!opts.lethal; },
    maxHp: () => 10000,
    now: () => clock,
    random: opts.random || (() => 0.5),            // 0.5 → no scatter offset
    options: overrides,
  });
  return {
    api, sent, clients, roles: roleList, added, hits,
    peers: [...clients],
    advance: ms => { clock += ms; },
    set: t => { clock = t; },
    now: () => clock,
    of: (ws, id) => sent.filter(m => m.ws === ws && m.id === id),
    last: (ws, id) => { const rows = sent.filter(m => m.ws === ws && m.id === id); return rows[rows.length - 1]; },
    clear: () => { sent.length = 0; },
  };
}

const u8 = v => Buffer.from([v]);
const none = () => Buffer.alloc(0);
const i32 = v => { const b = Buffer.alloc(4); b.writeInt32BE(v); return b; };
const u32 = v => { const b = Buffer.alloc(4); b.writeUInt32BE(v); return b; };
const i16 = v => { const b = Buffer.alloc(2); b.writeInt16BE(v); return b; };
const str = s => { const b = Buffer.from(s); return Buffer.concat([(() => { const h = Buffer.alloc(2); h.writeUInt16BE(b.length); return h; })(), b]); };

// Walks a player all the way into the battlefield: Ask -> Enter.
function enter(h, ws) {
  assert.equal(h.api.handle(ws, 2601, u8(1)), true);
  assert.equal(h.api.handle(ws, 2602, u8(1)), true);
  assert.equal(h.api.inLine(ws), true);
}

test('opcode table matches the recovered client maps', () => {
  assert.deepEqual(factory.SIZES,
    { 2600: 0, 2601: 1, 2602: 1, 2603: 4, 2604: 4, 2605: 8, 2606: 8, 2608: 0, 2610: 0 });
  assert.deepEqual(factory.schedule, { days: [1, 4], from: 1260, to: 1320 });
  assert.equal(factory.data.scene, 20197);
  // Captured sword cfgIds/models: k$ in main.js and resolved-data/client-data/target.json.
  assert.deepEqual(DATA.swords.map(s => [s.type, s.cfgId, s.model]),
    [[1, 22401, 4778], [2, 22301, 4777], [3, 22201, 4776], [4, 22101, 4775]]);
  // Captured cannon NPCs and their Bang Chiến ammo kinds (client `nu`).
  assert.deepEqual(DATA.cannons.map(c => [c.npc, c.ammo]), [[1763, 501], [1764, 502]]);
});

test('unknown packets fall through and malformed bodies are refused', () => {
  const h = harness(1);
  const ws = h.peers[0];
  assert.equal(h.api.handle(ws, 900, Buffer.alloc(1)), false, 'arena owns 900-937');
  assert.equal(h.api.handle(ws, 2611, Buffer.alloc(0)), false);
  assert.throws(() => h.api.handle(ws, 2601, Buffer.alloc(0)), /huashan packet length/);
  assert.throws(() => h.api.handle(ws, 2603, Buffer.alloc(3)), /huashan packet length/);
  assert.throws(() => h.api.handle(ws, 2605, Buffer.alloc(4)), /huashan packet length/);
  assert.throws(() => h.api.handle(ws, 2606, Buffer.alloc(9)), /huashan packet length/);
  // C2607 carries a str, so its length is checked inside the module instead of validate().
  assert.throws(() => h.api.handle(ws, 2607, Buffer.alloc(1)), /huashan rank length/);
  assert.throws(() => h.api.handle(ws, 2607, Buffer.concat([i16(5), Buffer.from('ab')])), /huashan rank length/);
  assert.equal(h.api.handle(ws, 2607, str('')), true);
  // Declared in `To` but never sent by this build.
  assert.equal(h.api.handle(ws, 2609, Buffer.alloc(0)), true);
});

test('S2620 Lines follows the v$ reader and reports the line population', () => {
  const h = harness(2);
  const ws = h.peers[0];
  assert.equal(h.api.handle(ws, 2600, none()), true);
  let r = read(h.last(ws, 2620).body);
  assert.equal(r.u8(), 1, 'one line only: no instancing');
  assert.equal(r.u8(), 1, 'line id');
  assert.equal(r.str(), DATA.lineName);
  assert.equal(r.i32(), 0, 'nobody inside yet');
  assert.equal(r.left, 0);
  enter(h, ws);
  h.api.handle(ws, 2600, none());
  r = read(h.last(ws, 2620).body);
  r.u8(); r.u8(); r.str();
  assert.equal(r.i32(), 1, 'population is the line roster');
});

test('registration gates: level, the captured open hours and the optional mount rule', () => {
  const h = harness(1);
  const ws = h.peers[0];
  ws.role.level = 59;
  h.api.handle(ws, 2601, u8(1));
  assert.equal(h.of(ws, 2621).length, 0, 'no Confirm below the captured level 60');
  assert.match(h.last(ws, 112).body.toString('utf8', 3), /cấp 60/);
  ws.role.level = 60;
  h.api.handle(ws, 2601, u8(1));
  assert.equal(h.of(ws, 2621).length, 1, 'level 60 passes');

  h.set(closedTime());
  h.api.handle(ws, 2601, u8(1));
  assert.equal(h.of(ws, 2621).length, 1, 'outside Monday/Thursday 21:00-22:00 there is no Confirm');
  assert.match(h.last(ws, 112).body.toString('utf8', 3), /Chưa tới giờ/);

  // The mount rule is community-sourced, so it is off unless switched on.
  const g = harness(1, { requireMount: true });
  const p = g.peers[0];
  g.api.handle(p, 2601, u8(1));
  assert.equal(g.of(p, 2621).length, 0);
  assert.match(g.last(p, 112).body.toString('utf8', 3), /Viêm Báo/);
  p.role.mounts.list.push({ horseId: 12542 });
  g.api.handle(p, 2601, u8(1));
  assert.equal(g.of(p, 2621).length, 1, 'Viêm Báo (Thần) clears the gate');

  // No quest gate anywhere: a character with no task state at all still gets in.
  const q = harness(1);
  delete q.peers[0].role.tasks;
  enter(q, q.peers[0]);
});

test('the confirm handshake: C2601 answers S2621, C2602 transfers into scene 20197', () => {
  const h = harness(1);
  const ws = h.peers[0];
  h.api.handle(ws, 2601, u8(1));
  const c = read(h.last(ws, 2621).body);
  assert.equal(c.u8(), 1, 'line');
  assert.equal(c.u8(), 1, 'kind 1: plain confirm, no guild leader on another line');
  assert.equal(c.left, 0, 'kinds 2 and 3 are the only ones that carry leaderLine');

  h.api.handle(ws, 2602, u8(1));
  assert.equal(ws.role.scene, SCENE);
  const s = read(h.last(ws, 2624).body);
  assert.equal(s.u8(), 1, 'inLine');
  assert.equal(s.u8(), 1, 'line');
  assert.equal(s.str(), DATA.lineName);
  assert.equal(s.i16(), DATA.portal.x, 'the leave portal the client watches for');
  assert.equal(s.i16(), DATA.portal.y);
  // The four swords are on the ground as monster-kind entities.
  assert.deepEqual([...h.added.keys()].sort(), DATA.swords.map(v => v.entityId).sort());

  h.api.handle(ws, 2610, none());
  assert.equal(h.api.inLine(ws), false);
  assert.equal(read(h.last(ws, 2624).body).u8(), 0, 'State says out of the line');
  assert.equal(ws.role.scene, 1001, 'sent back where they came from');
});

test('S2622 Hud follows the x$ reader and carries the captured EXP formula', () => {
  const h = harness(1);
  const ws = h.peers[0];
  enter(h, ws);
  ws.role.x = 80; ws.role.y = 75;              // the sampled centre zone, rate 4
  h.advance(2000); h.api.tick();
  const r = read(h.last(ws, 2622).body);
  assert.equal(r.i16(), 1, 'swordRate is 1 while nobody holds a sword');
  assert.equal(r.str(), '', 'no holder');
  assert.equal(r.i16(), 4, 'zoneRate: centre ring');
  assert.equal(r.f64(), Math.floor(60 ** 2 * 1 * 4 * factory.balance.expScale));
  assert.ok(r.i32() >= 2, 'seconds spent in the Luận Kiếm Đài');
  assert.equal(r.u8(), 4, 'four swords');
  for (const s of DATA.swords) {
    assert.equal(r.u8(), s.type);
    assert.equal(r.i16(), s.x);
    assert.equal(r.i16(), s.y);
    assert.equal(r.u8(), 0, 'not held');
  }
  assert.equal(r.left, 0);
});

test('zone-based EXP: standing in a richer ring pays more per second', () => {
  const gains = [];
  const h = harness(1, {}, { earn: (r, g) => gains.push(g) });
  const ws = h.peers[0];
  enter(h, ws);
  ws.role.x = 80; ws.role.y = 75;                   // centre, rate 4
  h.advance(1000); h.api.tick();
  const centre = gains.pop().exp;
  ws.role.x = 0; ws.role.y = 75;                    // outside every ring, rate 1
  h.advance(1000); h.api.tick();
  const rim = gains.pop().exp;
  assert.equal(centre, Math.floor(60 ** 2 * 4 * factory.balance.expScale));
  assert.equal(rim, Math.floor(60 ** 2 * 1 * factory.balance.expScale));
  assert.ok(centre > rim, 'EXP depends on where you stand');
});

test('pulling a sword channels through S2625 Lock, then holding it accrues score', () => {
  const h = harness(2);
  const [a, b] = h.peers;
  enter(h, a);
  const than = SWORD(1);
  // Too far away: refused with a Vietnamese notice, no lock bar.
  a.role.x = 10; a.role.y = 10;
  h.api.handle(a, 2603, u32(than.entityId));
  assert.equal(h.of(a, 2625).length, 0);
  assert.match(h.last(a, 112).body.toString('utf8', 3), /tới gần/);

  a.role.x = than.x; a.role.y = than.y;
  h.api.handle(a, 2603, u32(than.entityId));
  const lock = read(h.last(a, 2625).body);
  assert.equal(lock.u8(), 1, 'bar on');
  assert.equal(lock.i16(), factory.balance.pullMs / 1000);
  assert.match(lock.str(), /Hiên Viên Thần Kiếm/);

  // Not finished yet.
  h.advance(1000); h.api.tick();
  assert.equal(h.api.state(a.role).pulls, 0);
  h.advance(factory.balance.pullMs); h.api.tick();
  assert.equal(h.api.state(a.role).pulls, 1, 'the pull landed');
  assert.equal(read(h.last(a, 2625).body).u8(), 0, 'bar off');
  assert.equal(h.added.has(than.entityId), false, 'the sword left the ground');

  // Holding it accrues the accumulated score, at the sword's own rate.
  const before = h.api.state(a.role).score;
  h.advance(10000); h.api.tick();
  assert.equal(h.api.state(a.role).score - before, than.score * 10);

  // ... and raises the carrier's own EXP coefficient.
  const hud = read(h.last(a, 2622).body);
  assert.equal(hud.i16(), than.expRate, 'swordRate');
  assert.equal(hud.str(), a.role.name, 'holder');

  // S2623 names the guilds holding a sword; with no guild the list is empty.
  assert.equal(read(h.last(a, 2623).body).u8(), 0);

  // Nobody else can pull a held sword.
  enter(h, b);
  b.role.x = than.x; b.role.y = than.y;
  h.api.handle(b, 2603, u32(than.entityId));
  assert.equal(h.of(b, 2625).length, 0);
  assert.match(h.last(b, 112).body.toString('utf8', 3), /đang có người giữ/);
});

test('a guildmate holding a sword lifts the whole guild EXP coefficient', () => {
  const guildData = { id: 7, name: 'Thiên Hạ', members: [{ id: 100 }, { id: 101 }] };
  const h = harness(2, {}, { guildOf: r => (guildData.members.some(m => m.id === r.id) ? guildData : null) });
  const [a, b] = h.peers;
  enter(h, a); enter(h, b);
  const dia = SWORD(3);
  a.role.x = dia.x; a.role.y = dia.y;
  h.api.handle(a, 2603, u32(dia.entityId));
  h.advance(factory.balance.pullMs); h.api.tick();
  h.advance(2000); h.api.tick();
  const hud = read(h.last(b, 2622).body);
  assert.equal(hud.i16(), dia.expRate, 'the guildmate inherits the sword rate');
  assert.equal(hud.str(), a.role.name);
  const g = read(h.last(b, 2623).body);
  assert.equal(g.u8(), 1);
  assert.equal(g.i32(), 7);
  assert.equal(g.str(), 'Thiên Hạ');
  // Only the carrier banks the accumulated score.
  assert.equal(h.api.state(b.role).score, 0);
  assert.ok(h.api.state(a.role).score > 0);
});

test('killing the carrier drops the sword back onto the ground', () => {
  const h = harness(2);
  const [a, b] = h.peers;
  enter(h, a); enter(h, b);
  const nhan = SWORD(4);
  a.role.x = nhan.x; a.role.y = nhan.y;
  h.api.handle(a, 2603, u32(nhan.entityId));
  h.advance(factory.balance.pullMs); h.api.tick();
  assert.equal(h.added.has(nhan.entityId), false);
  a.role.x = 70; a.role.y = 70;
  assert.equal(h.api.kill(b, a), true);
  assert.equal(h.api.state(b.role).score, factory.balance.killScore);
  const ground = h.added.get(nhan.entityId);
  assert.ok(ground, 'the sword is back on the map');
  assert.deepEqual([ground.x, ground.y], [70, 70], 'where the carrier fell');
  assert.equal(h.api.kill(b, b), false, 'no self kills');
});

test('cannon buy and fire use the shared Bang Chiến readers', () => {
  const h = harness(2);
  const [a, b] = h.peers;
  enter(h, a); enter(h, b);
  const cannon = DATA.cannons[0];

  h.api.handle(a, 2604, i32(cannon.npc));
  let info = read(h.last(a, 2626).body);
  assert.equal(info.i32(), cannon.npc);
  assert.equal(info.i32(), cannon.ammo);
  assert.equal(info.i32(), cannon.damage);
  assert.equal(info.i16(), cannon.miss);
  assert.equal(info.i16(), cannon.scope);
  assert.equal(info.i32(), 0, 'no ammo yet');
  assert.equal(info.i32(), cannon.price);
  assert.equal(info.left, 0);

  // Not enough copper is refused with a notice and no S2627.
  a.role.copper = 1;
  h.api.handle(a, 2605, Buffer.concat([i32(cannon.npc), i32(3)]));
  assert.equal(h.of(a, 2627).length, 0);
  assert.match(h.last(a, 112).body.toString('utf8', 3), /Không đủ đồng/);

  a.role.copper = 10000000;
  h.api.handle(a, 2605, Buffer.concat([i32(cannon.npc), i32(3)]));
  assert.equal(h.of(a, 2627).length, 1, 'S2627 has an empty body; the client then re-asks C2604');
  assert.equal(h.last(a, 2627).body.length, 0);
  assert.equal(a.role.copper, 10000000 - cannon.price * 3);
  h.api.handle(a, 2604, i32(cannon.npc));
  info = read(h.last(a, 2626).body);
  info.i32(); info.i32(); info.i32(); info.i16(); info.i16();
  assert.equal(info.i32(), 3, 'ammo owned');

  // Firing from across the map is refused: the client walks you to the cannon first.
  a.role.x = 10; a.role.y = 10;
  h.api.handle(a, 2606, Buffer.concat([i32(cannon.npc), i16(80), i16(75)]));
  let res = read(h.last(a, 2628).body);
  assert.equal(res.u8(), 0);
  assert.match(res.str(), /cạnh pháo/);

  a.role.x = cannon.x; a.role.y = cannon.y;
  b.role.x = 80; b.role.y = 75;
  h.api.handle(a, 2606, Buffer.concat([i32(cannon.npc), i16(80), i16(75)]));
  res = read(h.last(a, 2628).body);
  assert.equal(res.u8(), 1);
  assert.equal(res.i32(), cannon.ammo);
  assert.equal(res.i16(), 80);
  assert.equal(res.i16(), 75);
  res.i16();                                            // read and discarded by the client
  assert.equal(res.u16(), 1, 'one player in the blast');
  assert.equal(res.str(), b.role.name);
  assert.equal(res.u16(), 0, 'nobody died');
  assert.equal(res.left, 0);
  assert.equal(h.hits.length, 1);
  assert.equal(h.hits[0].amount, Math.floor(10000 * cannon.damage / 100), 'damage is a % of max HP');
  assert.equal(h.api.state(a.role).ammo[cannon.ammo], 2, 'one shell spent');

  // The sampled cooldown refuses the next shot.
  h.api.handle(a, 2606, Buffer.concat([i32(cannon.npc), i16(80), i16(75)]));
  res = read(h.last(a, 2628).body);
  assert.equal(res.u8(), 0);
  assert.match(res.str(), /hồi/);

  // Out of range of the blast, nobody is hit.
  h.advance(factory.balance.cannonCooldownMs);
  b.role.x = 0; b.role.y = 0;
  h.api.handle(a, 2606, Buffer.concat([i32(cannon.npc), i16(80), i16(75)]));
  res = read(h.last(a, 2628).body);
  assert.equal(res.u8(), 1);
  res.i32(); res.i16(); res.i16(); res.i16();
  assert.equal(res.u16(), 0);
});

test('S2629 rank board and S2630 my-rank follow the S$ / A$ readers', () => {
  const h = harness(3);
  const ws = h.peers[0];
  h.api.state(h.roles[0]).score = 40;
  h.api.state(h.roles[1]).score = 90;
  Object.assign(h.api.state(h.roles[1]), { wins: 2, runs: 4, pulls: 7, line: 1 });
  h.api.state(h.roles[2]).score = 0;

  assert.equal(h.api.handle(ws, 2607, str('')), true);
  const r = read(h.last(ws, 2629).body);
  r.u8();                                                // read and discarded by the client
  assert.equal(r.u8(), 2, 'my rank: 90 beats 40');
  assert.equal(r.u8(), 3, 'three rows');
  assert.equal(r.i32(), h.roles[1].id);
  assert.equal(r.str(), h.roles[1].name);
  assert.equal(r.str(), DATA.serverName);
  assert.equal(r.i16(), 60, 'level');
  assert.equal(r.str(), '50%', 'rate is a string in this packet, not a number');
  assert.equal(r.i32(), 90, 'score');
  assert.equal(r.u8(), 1, 'line');
  assert.equal(r.i32(), 7, 'pulls');
  assert.equal(r.i32(), 2, 'wins');

  // A non-empty filter is treated as a name search (the client only ever sends '').
  h.api.handle(ws, 2607, str(h.roles[2].name));
  const f = read(h.last(ws, 2629).body);
  f.u8(); f.u8();
  assert.equal(f.u8(), 1, 'filtered to one row');

  h.api.handle(ws, 2608, none());
  const m = read(h.last(ws, 2630).body);
  assert.equal(m.u8(), 1, 'on the board');
  assert.equal(m.u8(), 6, 'Lệnh Bài Vinh Dự claimable at rank 2');
  assert.equal(m.left, 0);

  // The honor claim is idempotent per day.
  h.api.handle(ws, 2609, none());
  assert.equal(h.api.state(ws.role).honor, 6);
  h.api.handle(ws, 2609, none());
  assert.equal(h.api.state(ws.role).honor, 6);
  assert.equal(read(h.last(ws, 2630).body).u8(), 1);
});

test('the session closes on the captured schedule and the Thần Kiếm holder is crowned', () => {
  const h = harness(1);
  const ws = h.peers[0];
  enter(h, ws);
  const than = SWORD(1);
  ws.role.x = than.x; ws.role.y = than.y;
  h.api.handle(ws, 2603, u32(than.entityId));
  h.advance(factory.balance.pullMs); h.api.tick();
  h.advance(5000); h.api.tick();
  assert.ok(h.api.state(ws.role).score > 0);

  // Past 22:00 the battlefield shuts, the swords despawn and everyone goes home.
  h.set(new Date(2026, 0, 5, 22, 0, 1).getTime());
  h.api.tick();
  assert.equal(h.api.inLine(ws), false);
  assert.equal(h.added.size, 0, 'no sword entities left in scene 20197');
  const a = h.api.state(ws.role);
  assert.equal(a.wins, 1);
  assert.equal(a.sword, 1, 'the sword is kept on the role');
  assert.ok(a.champion > 0, 'Thiên Hạ Đệ Nhất');
  assert.ok(a.seasonMs > 0, 'time in the battlefield is the second tie-break of the final');
  assert.equal(ws.role.scene, 1001);
});

test('logout drops the sword and leaves the line', () => {
  const h = harness(1);
  const ws = h.peers[0];
  enter(h, ws);
  const thien = SWORD(2);
  ws.role.x = thien.x; ws.role.y = thien.y;
  h.api.handle(ws, 2603, u32(thien.entityId));
  h.advance(factory.balance.pullMs); h.api.tick();
  assert.equal(h.added.has(thien.entityId), false);
  h.clients.delete(ws);
  h.api.logout(ws);
  assert.equal(h.api.inLine(ws), false);
  assert.ok(h.added.has(thien.entityId), 'the sword returns to the map');
});

test('login puts a player who reconnects inside scene 20197 back on the roster', () => {
  const h = harness(2);
  const [a, b] = h.peers;
  enter(h, a);                                  // keeps the session alive while b is away
  b.role.scene = SCENE; b.role.x = 80; b.role.y = 75;
  h.api.login(b);
  assert.equal(h.api.inLine(b), true);
  assert.equal(h.api.state(b.role).runs, 0, 'a reconnect is not a new run');
  // Outside the window a reconnect is not put back on the roster.
  const g = harness(1);
  g.set(closedTime());
  g.peers[0].role.scene = SCENE;
  g.api.login(g.peers[0]);
  assert.equal(g.api.inLine(g.peers[0]), false);
  assert.equal(read(g.last(g.peers[0], 2624).body).u8(), 0);
});

test('the season rolls on the 28th, which is what the community-documented final uses', () => {
  const h = harness(1);
  const ws = h.peers[0];
  h.api.state(ws.role).score = 500;
  h.set(new Date(2026, 0, 26, 21, 10, 0).getTime());
  assert.equal(h.api.state(ws.role).score, 500, 'still the same season on the 26th');
  h.set(new Date(2026, 0, 29, 21, 10, 0).getTime());
  assert.equal(h.api.state(ws.role).score, 0, 'cleared after the 28th');
});

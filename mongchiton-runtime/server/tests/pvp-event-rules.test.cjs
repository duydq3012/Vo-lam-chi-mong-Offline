// PvP rules inside the scheduled events: the Hoa Sơn cannon hits the right player, Hoa Sơn kills between
// the same pair cannot be farmed, Liên Đấu sides decide who may be hit, and a disconnect mid-match still
// sends the saved character home with its own PK mode.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Writer } = require('../src/network/codec.cjs');
const huashanFactory = require('../src/gameplay/huashan.cjs');
const arenaFactory = require('../src/gameplay/arena.cjs');
const createPvp = require('../src/gameplay/pvp.cjs');

const u8 = v => Buffer.from([v]);
const i32 = v => { const b = Buffer.alloc(4); b.writeInt32BE(v); return b; };
const i16 = v => { const b = Buffer.alloc(2); b.writeInt16BE(v); return b; };
function reader(buffer) {
  let p = 0;
  const take = n => { const at = p; p += n; return at; };
  return {
    u8: () => buffer.readUInt8(take(1)), i16: () => buffer.readInt16BE(take(2)),
    u16: () => buffer.readUInt16BE(take(2)), i32: () => buffer.readInt32BE(take(4)),
    str: () => { const n = buffer.readUInt16BE(take(2)); return buffer.toString('utf8', take(n), p); },
  };
}

// --- Hoa Sơn -----------------------------------------------------------------------------
// Monday 2026-01-05 21:10, inside the captured window.
function huashan({ hurt, options = {} } = {}) {
  const roleList = [], clients = new Set(), sent = [];
  let clock = new Date(2026, 0, 5, 21, 10, 0).getTime();
  for (let i = 0; i < 2; i++) {
    const role = { id: 100 + i, name: 'Khach' + i, level: 60, scene: 1001, x: 10, y: 10,
      copper: 10000000, exp: 0, mounts: { list: [] }, free: 0, combat: { hp: 5000 } };
    roleList.push(role);
    clients.add({ ready: true, role });
  }
  const earned = [];
  const api = huashanFactory({
    send: (ws, id, fn) => { const w = new Writer(); fn(w); sent.push({ ws, id, body: w.bytes() }); },
    clients, roles: () => roleList, save: () => {},
    world: { add: () => {}, remove: () => {} },
    transfer: (ws, scene) => { ws.role.scene = scene; ws.role.x = 80; ws.role.y = 75; return true; },
    earn: (role, gain) => earned.push({ role, gain }),
    hurt, maxHp: () => 5000, now: () => clock, random: () => 0.5, options,
  });
  const peers = [...clients];
  for (const ws of peers) { api.handle(ws, 2601, u8(1)); api.handle(ws, 2602, u8(1)); assert.equal(api.inLine(ws), true); }
  const last = (ws, id) => sent.filter(m => m.ws === ws && m.id === id).pop();
  return { api, peers, earned, last, advance: ms => { clock += ms; } };
}

test('Hoa Sơn cannon hurts the player in the blast, not the shooter, and reports the kill', () => {
  // Shaped like gameplay's hurt: (victim, amount), no return value.
  const calls = [];
  const hurt = (ws, amount) => {
    calls.push({ ws, amount });
    ws.role.combat.hp = Math.max(0, ws.role.combat.hp - amount);
  };
  const h = huashan({ hurt });
  const [a, b] = h.peers;
  const cannon = huashanFactory.data.cannons[0];
  h.api.handle(a, 2605, Buffer.concat([i32(cannon.npc), i32(2)]));
  a.role.x = cannon.x; a.role.y = cannon.y;
  b.role.x = 80; b.role.y = 75;
  b.role.combat.hp = 1;
  h.api.handle(a, 2606, Buffer.concat([i32(cannon.npc), i16(80), i16(75)]));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].ws, b, 'the victim is the first argument');
  assert.equal(typeof calls[0].amount, 'number');
  assert.equal(a.role.combat.hp, 5000, 'the shooter is untouched');
  assert.equal(b.role.combat.hp, 0);
  const res = reader(h.last(a, 2628).body);
  assert.equal(res.u8(), 1); res.i32(); res.i16(); res.i16(); res.i16();
  assert.equal(res.u16(), 1); assert.equal(res.str(), b.role.name);
  assert.equal(res.u16(), 1, 'one death'); assert.equal(res.str(), b.role.name);

  // A player already down is not hit again.
  h.advance(huashanFactory.balance.cannonCooldownMs);
  h.api.handle(a, 2606, Buffer.concat([i32(cannon.npc), i16(80), i16(75)]));
  assert.equal(calls.length, 1);
});

test('Hoa Sơn pays one scoring kill per killer and victim pair within the repeat window', () => {
  const h = huashan({ options: { killRepeatMs: 60000 } });
  const [a, b] = h.peers;
  const score = () => h.api.state(a.role).score;
  assert.equal(h.api.kill(a, b), true);
  assert.equal(h.api.kill(a, b), true, 'still a Hoa Sơn kill');
  assert.equal(score(), huashanFactory.balance.killScore, 'the repeat pays nothing');
  assert.equal(h.earned.length, 1);
  assert.equal(h.api.kill(b, a), true);
  assert.equal(h.api.state(b.role).score, huashanFactory.balance.killScore, 'the other direction is its own pair');
  h.advance(60000);
  h.api.kill(a, b);
  assert.equal(score(), huashanFactory.balance.killScore * 2, 'pays again once the window passes');
});

// --- Liên Đấu ----------------------------------------------------------------------------
function arena(count, overrides, party = () => []) {
  const roleList = [], clients = new Set(), sent = [];
  let clock = new Date(2026, 0, 5, 10, 0, 0).getTime();
  for (let i = 0; i < count; i++) {
    const role = { id: 100 + i, name: 'Khach' + i, level: 30, party: 1, head: 2, scene: 1001, x: 10 + i, y: 20,
      pkMode: 3, combat: { hp: 1000 }, inventory: { pages: 1, slots: [] } };
    roleList.push(role);
    clients.add({ ready: true, role });
  }
  const api = arenaFactory({
    send: (ws, id, fn) => { const w = new Writer(); fn(w); sent.push({ ws, id, body: w.bytes() }); },
    clients, roles: () => roleList, save: () => {}, writeItem: () => {},
    transfer: (ws, scene) => { ws.role.scene = scene; ws.role.x = 50; ws.role.y = 50; return true; },
    now: () => clock, options: overrides, party,
  });
  const peers = [...clients];
  const start = () => {
    for (const ws of peers) api.handle(ws, 900, u8(1));
    api.tick();
    for (const ws of peers) api.handle(ws, 901, Buffer.from([1, 1]));
    clock += 300; api.tick();
  };
  return { api, peers, clients, start };
}

test('Liên Đấu seats a party on one side and the arena side decides who may be hit', () => {
  // Khach0 and Khach1 queue one after the other and are in one party.
  const team = [100, 101];
  const h = arena(4, { perSide: 2, matchEvery: 0, warmup: 0 }, id => (team.includes(id) ? team : []));
  const [p0, p1, p2, p3] = h.peers;
  h.start();
  for (const ws of h.peers) assert.equal(h.api.inArena(ws), true);
  assert.equal(h.api.foe(p0, p1), false, 'the party fights on one side');
  assert.equal(h.api.foe(p2, p3), false);
  assert.equal(h.api.foe(p0, p2), true);
  assert.equal(h.api.foe(p0, { role: { id: 999 } }), null, 'not an arena pairing');

  // pvp.reason with the arena wired in: mode 1 (forced by the arena), party set from social.
  const scenes = new Map([[20215, { id: 20215, permitPvp: true }]]);
  for (const ws of h.peers) ws.entity = { id: ws.role.id, scene: 20215, x: 10, y: 10, peer: ws };
  const pvp = createPvp({
    send: () => {}, clients: h.clients, scenes, roles: () => h.peers.map(p => p.role), save: () => {},
    notice: () => {}, world: { observers: () => [] }, members: id => (team.includes(id) ? team : []),
    hp: r => r.combat.hp, maxHp: () => 1000, def: () => 0, died: () => {}, refresh: () => {},
    arenaMatch: (ws, peer) => h.api.inArena(ws) && h.api.inArena(peer),
    arenaFoe: (ws, peer) => h.api.foe(ws, peer),
  });
  assert.equal(p0.role.pkMode, 1);
  assert.match(pvp.reason(p2, p3), /cùng phe/, 'same side, no party: still spared');
  assert.match(pvp.reason(p0, p1), /cùng phe/);
  assert.equal(pvp.reason(p0, p2), '', 'the other side is a fair target');
});

test('Liên Đấu without parties still alternates sides in queue order', () => {
  const h = arena(4, { perSide: 2, matchEvery: 0, warmup: 0 });
  const [p0, p1, p2, p3] = h.peers;
  h.start();
  assert.equal(h.api.foe(p0, p1), true);
  assert.equal(h.api.foe(p0, p2), false);
  assert.equal(h.api.foe(p1, p3), false);
});

test('a disconnect mid-match sends the saved character home with its own PK mode', () => {
  const h = arena(2, { perSide: 1, matchEvery: 0, warmup: 0 });
  const [a] = h.peers;
  h.start();
  assert.equal(a.role.scene, 20215);
  assert.equal(a.role.pkMode, 1);
  a.role.combat.hp = 0;
  // app.cjs order: the socket leaves `clients` before logout runs.
  h.clients.delete(a);
  h.api.logout(a);
  assert.equal(h.api.inArena(a), false);
  assert.deepEqual([a.role.scene, a.role.x, a.role.y], [1001, 10, 20], 'back where the match began');
  assert.equal(a.role.pkMode, 3, 'own PK mode restored');
  assert.equal(a.role.combat.hp, 1, 'not saved as a corpse');
  assert.ok(h.api.state(a.role).lockedUntil > 0, 'leaving an undecided match still locks');
});

const { test } = require('node:test'), assert = require('node:assert/strict');
const { Writer } = require('../src/network/codec.cjs');
const createGuild = require('../src/gameplay/guild.cjs');
const createSocial = require('../src/gameplay/social.cjs');
const createMentor = require('../src/gameplay/mentor.cjs');
const createWedding = require('../src/gameplay/wedding.cjs');
const weddingData = require('../../resolved-data/client-data/wedding.json');

const body = fn => { const w = new Writer(); fn?.(w); return w.bytes(); };
function read(b) {
  let p = 0;
  const take = n => { const at = p; p += n; return at; };
  return { u8: () => b.readUInt8(take(1)), u16: () => b.readUInt16BE(take(2)),
    u32: () => b.readUInt32BE(take(4)), i32: () => b.readInt32BE(take(4)),
    str: () => { const n = b.readUInt16BE(take(2)), at = take(n); return b.toString('utf8', at, at + n); } };
}
const peerOf = role => ({ ready: true, role });

function guildFixture() {
  const roles = [1, 2, 3].map(id => ({ id, name: 'P' + id, level: 30, copper: 3000000,
    inventory: { slots: [{ slot: 100, id: 1209, count: 2 }] } }));
  const peers = roles.map(peerOf), packets = [];
  const api = createGuild({ send: (ws, id, fn) => packets.push({ ws, id, b: body(fn) }),
    clients: new Set(peers), roles: () => roles, save: () => {} });
  return { roles, peers, packets, api };
}
const guildBody = name => body(w => w.str(name).str('').str(name).u8(1));

test('handing over guild leadership moves the guild, so the old founder cannot wipe it by founding another', () => {
  const { roles, peers: [a, b, c], api } = guildFixture();
  api.handle(a, 1801, guildBody('Thien'));
  for (const p of [b, c]) api.handle(p, 455, body(w => w.i32(1)));
  api.handle(a, 457, body(w => w.i32(2).u8(1)));
  api.handle(a, 457, body(w => w.i32(3).u8(1)));
  api.handle(a, 462, body(w => w.i32(2).u8(1)));
  assert.equal(roles[0].guildData, undefined);
  assert.equal(roles[1].guildData.name, 'Thien');
  api.handle(a, 460, Buffer.alloc(0));
  api.handle(a, 1801, guildBody('Moi'));
  const thien = roles.map(r => r.guildData).find(g => g?.name === 'Thien');
  const moi = roles.map(r => r.guildData).find(g => g?.name === 'Moi');
  assert.deepEqual(thien.members.map(m => m.id + ':' + m.rank), ['2:1', '3:0']);
  assert.ok(moi, 'the old founder may still found a new guild');
  assert.notEqual(moi.id, thien.id, 'the two guilds keep distinct ids');
});

test('a role still holding a guild it no longer leads cannot found another over it', () => {
  const { roles, peers: [a, b], api } = guildFixture();
  api.handle(a, 1801, guildBody('Cu'));
  api.handle(b, 455, body(w => w.i32(1)));
  api.handle(a, 457, body(w => w.i32(2).u8(1)));
  // A save from before leadership moved the data: B leads, A still holds the record and left.
  const g = roles[0].guildData;
  g.members = [{ id: 2, rank: 1, title: '', gong: 0, copper: 0, at: 0 }];
  api.handle(a, 1801, guildBody('Moi'));
  assert.equal(roles[0].guildData, g);
  assert.equal(roles[0].guildData.name, 'Cu');
});

test('a deleted applicant no longer breaks the guild application list', () => {
  const { roles, peers: [a, b], packets, api } = guildFixture();
  api.handle(a, 1801, guildBody('Bang'));
  api.handle(b, 455, body(w => w.i32(1)));
  roles.splice(1, 1);
  api.handle(a, 453, Buffer.alloc(0));
  const list = packets.filter(p => p.id === 480).at(-1);
  assert.equal(list.b.readUInt16BE(8), 0);
  roles[0].guildData.applies.push({ id: 2, at: 0 });
  api.handle(a, 457, body(w => w.i32(2).u8(1)));
  assert.equal(roles[0].guildData.applies.length, 0);
  assert.equal(roles[0].guildData.members.length, 1);
});

function socialFixture(names) {
  const roles = names.map((name, i) => ({ id: i + 1, name, level: 10 + i, party: 1, scene: 1, x: 1, y: 1 }));
  const peers = roles.map(peerOf), packets = [];
  const api = createSocial({ send: (p, id, fn) => packets.push({ p, id, b: body(fn) }),
    clients: new Set(peers), roles: () => roles, save: () => {}, scenes: new Map(), stats: () => ({ hp: 100 }) });
  return { roles, peers, packets, api };
}

test('the team creator leaving and creating again leaves the old team intact', () => {
  const { peers: [a, b, c], api } = socialFixture(['A', 'B', 'C']);
  api.handle(a, 420, Buffer.alloc(0));
  for (const p of [b, c]) {
    api.handle(a, 421, body(w => w.u8(0).i32(p.role.id)));
    api.handle(p, 422, body(w => w.u8(1).i32(1)));
  }
  api.handle(a, 424, Buffer.alloc(0));
  api.handle(a, 420, Buffer.alloc(0));
  assert.deepEqual(api.team(b).members, [2, 3]);
  assert.equal(api.team(b).leader, 2);
  assert.deepEqual(api.team(a).members, [1]);
  assert.notEqual(api.team(a).id, api.team(b).id);
});

test('player search pages by five and the add button sends a friend request or blacklists by id', () => {
  const names = ['Me', ...Array.from({ length: 6 }, (_, i) => 'Kiem' + i)];
  const { roles, peers, packets, api } = socialFixture(names), me = peers[0];
  api.handle(me, 408, body(w => w.u16(1).str('Kiem')));
  let q = read(packets.at(-1).b);
  assert.equal(packets.at(-1).id, 415);
  assert.equal(q.u16(), 1); assert.equal(q.str(), 'Kiem'); assert.equal(q.u8(), 5);
  assert.equal(q.u32(), 2); assert.equal(q.str(), 'Kiem0'); assert.equal(q.u16(), 11); assert.equal(q.u8(), 1);
  api.handle(me, 408, body(w => w.u16(2).str('Kiem')));
  q = read(packets.at(-1).b); q.u16(); q.str(); assert.equal(q.u8(), 1);
  api.handle(me, 408, body(w => w.u16(1).str('Me')));
  q = read(packets.at(-1).b); q.u16(); q.str(); assert.equal(q.u8(), 0, 'the searcher is not listed');

  api.handle(me, 409, body(w => w.u8(0).u32(3)));
  assert.equal(packets.at(-1).id, 405);
  assert.equal(packets.at(-1).p, peers[2]);

  api.handle(me, 409, body(w => w.u8(2).u32(4)));
  assert.deepEqual(roles[0].blacklist, [4]);
  q = read(packets.at(-1).b);
  assert.equal(packets.at(-1).id, 402); assert.equal(q.u8(), 2); assert.equal(q.u32(), 4);
  api.handle(me, 392, body(w => w.u8(2).str('Kiem3')));
  assert.deepEqual(roles[0].blacklist, [4, 5]);
  api.handle(me, 407, body(w => w.u8(2).u8(0).u32(9).u16(0).u8(20).str('')));
  q = read(packets.at(-1).b);
  assert.equal(packets.at(-1).id, 414); assert.equal(q.u8(), 2); q.u32(); q.u8(); q.str();
  assert.equal(q.u16(), 2);
  api.handle(me, 393, body(w => w.u8(2).u32(4)));
  assert.deepEqual(roles[0].blacklist, [5]);
  q = read(packets.at(-1).b);
  assert.equal(packets.at(-1).id, 403); assert.equal(q.u8(), 2); assert.equal(q.u32(), 4);
});

function mentorFixture(count) {
  const roles = Array.from({ length: count }, (_, i) => ({ id: i + 1, name: 'M' + (i + 1), level: 20, party: 1,
    known: {}, inventory: { pages: 1, slots: [] } }));
  const peers = roles.map(peerOf), packets = [];
  const api = createMentor({ send: (p, id, fn) => packets.push({ p, id, b: body(fn) }),
    clients: new Set(peers), roles: () => roles, save: () => {} });
  return { roles, peers, packets, api };
}

test('two players cannot become each other\'s master', () => {
  const { peers: [a, b], packets, api } = mentorFixture(2);
  api.handle(b, 878, body(w => w.u8(3).u8(0).i32(1)));
  api.handle(a, 878, body(w => w.u8(4).u8(1).i32(2).u8(1)));
  assert.equal(api.state(b.role).master, 1);
  // A asks B (its disciple) to be its master.
  const before = packets.length;
  api.handle(a, 878, body(w => w.u8(3).u8(0).i32(2)));
  assert.ok(!packets.slice(before).some(p => p.p === b && p.id === 879 && p.b[0] === 3), 'no ask reaches B');
  api.handle(b, 878, body(w => w.u8(4).u8(1).i32(1).u8(1)));
  assert.equal(api.state(a.role).master, 0);
  assert.equal(api.bind(b.role, a.role), false);
  assert.equal(api.state(a.role).master, 0);
  // A's own disciple is not offered as a master candidate.
  api.handle(a, 878, body(w => w.u8(2).u8(0).i32(1).u8(10)));
  const q = read(packets.at(-1).b.subarray(1));
  q.u8(); q.i32(); q.i32();
  const ids = []; for (let n = q.u8(); n > 0; n--) { ids.push(q.i32()); q.str(); q.u16(); q.u16(); q.u16(); q.u8(); }
  assert.ok(!ids.includes(2));
});

test('a deleted master or disciple no longer blocks bái sư or a disciple slot', () => {
  const { roles, peers: [a, b, c], api } = mentorFixture(3);
  assert.equal(api.bind(a.role, b.role), true);
  roles.splice(0, 1);                         // the master's character is deleted
  api.handle(b, 878, body(w => w.u8(5)));
  assert.equal(api.state(b.role).master, 0, 'Leave clears the dangling master');
  assert.equal(api.bind(c.role, b.role), true, 'a new bái sư is possible');

  const two = mentorFixture(2), [m, d] = two.peers;
  two.api.bind(m.role, d.role);
  two.roles.splice(1, 1);                     // the disciple's character is deleted
  two.api.login(m);
  assert.deepEqual(two.api.state(m.role).disciples, []);
});

test('divorce takes the worn jade half and keeps a souvenir half in the bag', () => {
  const JADE = weddingData.jades[0];
  const roles = [{ id: 1, name: 'Chang', sex: 0 }, { id: 2, name: 'Nang', sex: 1 }]
    .map(r => ({ ...r, level: 60, copper: 0, known: {}, inventory: { pages: 1, slots: [] } }));
  const peers = roles.map(peerOf);
  const api = createWedding({ send: () => {}, clients: new Set(peers), roles: () => roles, save: () => {},
    scenes: new Map(), stats: () => ({}),
    grant: (r, id, n) => { r.inventory.slots.push({ slot: 100 + r.inventory.slots.length, id, count: n }); return true; } });
  const a = roles[0], half = JADE.good1;
  const count = (where) => a.inventory.slots.filter(it => it.id === half && where(it.slot)).length;

  api.marry(a, roles[1], JADE.id);
  api.divorce(a);
  assert.equal(api.state(a).reclaim, half);
  api.handle(peers[0], 893, body(w => w.u8(3).i32(0)));
  assert.equal(count(s => s >= 100), 1, 'the souvenir half is in the bag');

  api.marry(a, roles[1], JADE.id);
  const fresh = a.inventory.slots.filter(it => it.id === half).at(-1);
  fresh.slot = 15;                             // wear the new half
  api.divorce(a);
  assert.equal(count(s => s < 100), 0, 'the worn half is gone');
  assert.equal(count(s => s >= 100), 1, 'the souvenir half is kept');
  assert.equal(api.state(a).reclaim, half);

  // A reclaim never collected is handed out before the next one replaces it.
  api.marry(a, roles[1], JADE.id);
  api.divorce(a);
  assert.equal(count(s => s >= 100), 2);
  assert.equal(api.state(a).reclaim, half);
});

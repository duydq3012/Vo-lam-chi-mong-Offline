const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Sessions } = require('../src/session/sessions.cjs');
const { createPortal, TICKET_RATE } = require('../src/auth/portal.cjs');
const A = require('../src/auth/accounts.cjs');
const { Jump } = require('../src/movement/jump.cjs');
const { Grid } = require('../src/map/collision.cjs');
const createDeath = require('../src/gameplay/death.cjs');

test('a full ticket store drops its oldest ticket instead of refusing every login', () => {
  const tickets = new Sessions(60000, 3, { evictOldest: true });
  for (const t of ['a', 'b', 'c', 'd']) tickets.set(t, 'acc-' + t);
  assert.equal(tickets.get('a'), undefined, 'oldest ticket gave way');
  assert.equal(tickets.get('d'), 'acc-d');
  assert.equal(tickets.entries.size, 3);
  const sessions = new Sessions(60000, 1);
  sessions.set('x', 'acc');
  assert.throws(() => sessions.set('y', 'acc'), /Session capacity/, 'game sessions are never evicted');
});

function portalFixture() {
  const db = { roles: [], accounts: {} };
  const stores = {
    sessions: new Sessions(60000, 100, { tokenLength: 32 }),
    remember: new Sessions(60000, 100, { tokenLength: 64 }),
    tickets: new Sessions(60000, 100, { tokenLength: 69 }),
  };
  const accounts = new A.JsonAccounts(() => db, () => {});
  const portal = createPortal({ accounts, server: { id: 1000 }, roles: () => db.roles, ...stores });
  const call = (route, body = {}, { method = 'POST', token, ip = '1.2.3.4' } = {}) => portal.handle(route, method, body, token, ip);
  return { accounts, call };
}

test('portal tickets are rate-limited per account', async () => {
  const { call } = portalFixture();
  await call('register', { account: 'hero_01', password: 'longenough' });
  const { body: { session } } = await call('login', { account: 'hero_01', password: 'longenough' });
  for (let i = 0; i < TICKET_RATE.limit; i++) assert.equal((await call('ticket', {}, { token: session })).status, 200);
  const refused = await call('ticket', {}, { token: session });
  assert.equal(refused.status, 429);
  assert.ok(refused.retryAfter > 0);
});

test('a new password makes older remembered logins useless', async () => {
  const { accounts, call } = portalFixture();
  await call('register', { account: 'hero_01', password: 'longenough' });
  const { body } = await call('login', { account: 'hero_01', password: 'longenough', remember: true });
  assert.equal((await call('login', { account: 'hero_01', token: body.remember.token })).status, 200, 'same password: still valid');
  await accounts.setPassword('hero_01', await A.hashPassword('anotherpass'));
  const stale = await call('login', { account: 'hero_01', token: body.remember.token });
  assert.equal(stale.status, 401);
  assert.equal(stale.body.forget, true);
});

function jumpSetup({ x = 50, y = 50 } = {}) {
  const size = 200, bytes = Buffer.alloc(10 + size * size);
  bytes.write('VMAP'); bytes[4] = 1; bytes.writeUInt16BE(size, 6); bytes.writeUInt16BE(size, 8);
  const grid = new Grid(bytes), packets = [], moves = [];
  const ws = { ready: true, role: { id: 7, scene: 1, x, y, combat: {}, known: { 58007: { level: 1 } } } };
  ws.entity = { peer: ws };
  const jump = new Jump({ send: (peer, id, fn) => { const parts = []; const w = { u8: v => (parts.push(v), w), i16: v => (parts.push(v), w), i32: v => (parts.push(v), w), u32: v => (parts.push(v), w), u16: v => (parts.push(v), w) }; try { fn(w); } catch { /* appearance writer */ } packets.push({ id, parts }); },
    world: { observers: () => [ws], move: (e, mx, my) => moves.push([mx, my]) }, collision: { maps: new Map([[1, grid]]) },
    stats: () => ({ pp: 100, hp: 1000 }), effects: { permits: () => true }, save: () => {}, now: () => 1000,
    schedule: () => 1, cancel: () => {} });
  const command = (sx, sy, tx, ty, kind = 1) => { const b = Buffer.alloc(10); b.writeInt16BE(sx); b.writeInt16BE(sy, 2); b.writeInt16BE(tx, 4); b.writeInt16BE(ty, 6); b[8] = kind; jump.handle(ws, b); };
  return { jump, ws, grid, packets, moves, command };
}

test('jumping mid-walk starts from the tile the client shows, not the end of the route', () => {
  const s = jumpSetup({ x: 50, y: 10 });                 // server already at the end of a 38-tile route
  try {
    s.command(12, 10, 17, 10);
    assert.equal(s.jump.flying(s.ws), true);
    assert.equal(s.packets.some(p => p.id === 823), false, 'not refused');
    assert.deepEqual([s.ws.role.x, s.ws.role.y], [12, 10]);
    assert.deepEqual(s.moves[0], [12, 10]);
    assert.equal(s.ws.role.combat.pp, 80);
  } finally { s.jump.close(); }
  const far = jumpSetup({ x: 180, y: 10 });              // more than one route chunk away: forged
  try {
    far.command(12, 10, 17, 10);
    assert.equal(far.jump.flying(far.ws), false);
    assert.deepEqual(far.packets.find(p => p.id === 823).parts, [1]);
  } finally { far.jump.close(); }
  const wall = jumpSetup({ x: 50, y: 10 });
  wall.grid.cells[10 * 200 + 12] = 1;                   // a solid start tile is never accepted
  try { wall.command(12, 10, 17, 10); assert.equal(wall.jump.flying(wall.ws), false); } finally { wall.jump.close(); }
});

test('full-range jumps toward the north-west survive the client tile truncation', () => {
  const s = jumpSetup({ x: 100, y: 100 });
  try { s.command(100, 100, 85, 85); assert.equal(s.jump.flying(s.ws), true, 'd = 21.21 is the client maximum'); } finally { s.jump.close(); }
  const over = jumpSetup({ x: 100, y: 100 });
  try {
    over.command(100, 100, 84, 84);                      // d = 22.6: beyond any client landing
    assert.equal(over.jump.flying(over.ws), false);
    assert.deepEqual(over.packets.find(p => p.id === 823).parts, [2]);
  } finally { over.jump.close(); }
});

test('a refused jump pushes the server PP back to the client', () => {
  const s = jumpSetup({ x: 100, y: 100 });
  s.ws.role.combat.pp = 19;
  try {
    s.command(100, 100, 105, 100);
    const pp = s.packets.find(p => p.id === 822);
    assert.ok(pp, 'S822 sent with the refusal');
    assert.deepEqual(pp.parts, [19, 100]);
  } finally { s.jump.close(); }
});

test('the auto town revive never lets a throw escape its timer', () => {
  const timers = [], errors = [];
  const death = createDeath({
    send: () => {}, world: { observers: () => [] }, stats: () => ({ hp: 100, mp: 10 }), save: () => {},
    transfer: () => { throw new TypeError("Cannot read properties of null (reading 'place')"); },
    landing: () => null, refresh: () => {}, notice: () => {},
    schedule: fn => { timers.push(fn); return timers.length; }, cancel: () => {},
  });
  const ws = { readyState: 1, entity: null, role: { id: 1, level: 1, scene: 20050, combat: { hp: 100 } } };
  death.died(ws, {});
  const original = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try { assert.doesNotThrow(() => timers[0]()); } finally { console.error = original; }
  assert.equal(errors.length, 1);
  assert.match(errors[0], /auto revive/);
});

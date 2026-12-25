// "Xem tin" (C1500 -> S1510), parsed with a port of the client readers: chunk-66XOTRMY `D`, and
// chunk-LTSCT4IL `I` (item record) and `dt` (optional couple trailer).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Writer, validate } = require('../src/network/codec.cjs');
const createGameplay = require('../src/gameplay/gameplay.cjs');
const { itemDefinitions, coreDefinitions } =require('../src/gameplay/inventory.cjs');

// Like the client's reader: a short read sets `bad` and yields an empty value.
function reader(b) {
  let p = 0;
  const q = { bad: false, get left() { return b.length - p; } };
  const take = (n, fn, empty) => () => {
    if (q.bad || p + n > b.length) { q.bad = true; return empty; }
    const v = fn(p); p += n; return v;
  };
  q.u8 = take(1, at => b.readUInt8(at), 0);
  q.u16 = take(2, at => b.readUInt16BE(at), 0);
  q.i16 = take(2, at => b.readInt16BE(at), 0);
  q.u32 = take(4, at => b.readUInt32BE(at), 0);
  q.i32 = take(4, at => b.readInt32BE(at), 0);
  q.f64 = take(8, at => b.readDoubleBE(at), 0);
  q.str = () => { const n = q.u16(); return take(n, at => b.toString('utf8', at, at + n), '')(); };
  return q;
}

// The flag-gated tails of `I` are only set by systems writeInstanceTail does not emit (the flags byte
// is the bind bit alone), so any other flag fails the test.
function readItem(q) {
  const it = { slot: q.i16(), id: q.i32(), count: q.i32(), quality: q.u8() };
  const flags = q.u8();
  assert.ok(flags <= 1, 'unexpected item flags ' + flags);
  Object.assign(it, { bind: (flags & 1) !== 0, dur: q.i32(), innate: q.u8(), stars: [], opts: [], gems: [] });
  for (let n = q.u8(); n > 0 && !q.bad; n--) it.stars.push(q.u8());
  for (let n = q.u8(); n > 0 && !q.bad; n--) it.opts.push({ type: q.u8(), val: q.i32() });
  it.durMax = q.i32();
  for (let n = q.u8(); n > 0 && !q.bad; n--) it.gems.push({ id: q.i32(), type: q.u8(), val: q.i32() });
  Object.assign(it, { cvType: q.u8(), cvVal: q.u8(), ascend: q.u8() });
  return it;
}

function readCouple(q, items, slot) {
  if (q.left <= 0) return;
  const couple = { husband: q.str(), wife: q.str(), at: q.f64() };
  const item = items.find(it => it.slot === slot);
  if (item && !q.bad && couple.husband !== '') item.couple = couple;
}

function readPlayer(q) {
  const r = {};
  const fields = 'id:i32 name:str level:u16 party:u8 guild:str spouse:str exp:f64 expNeed:f64 qi:i32 qiMax:i32 ' +
    'hp:i32 maxHp:i32 mp:i32 mpMax:i32 pp:i32 ppMax:i32 atk:i32 def:i32 crit:i32 dodge:i32 attackSpeed:u16 ' +
    'moveSpeed:u16 kungfu:f64 kungfuMax:f64 meridian:u16 meridianMax:u16 achieve:i32 achieveMax:i32 ' +
    'prestige:i32 body:i32';
  for (const field of fields.split(' ')) { const [name, type] = field.split(':'); r[name] = q[type](); }
  Object.assign(r, { look: [], items: [], sets: [] });
  for (let n = q.u8(); n > 0 && !q.bad; n--) r.look.push({ kind: q.u8(), avatar: q.i32() });
  for (let n = q.u8(); n > 0 && !q.bad; n--) { const it = readItem(q); if (!q.bad) r.items.push(it); }
  for (let n = q.u8(); n > 0 && !q.bad; n--) r.sets.push(q.u8());
  Object.assign(r, { pages: q.u32(), flag: q.u8(), away: q.u8(), seen: q.f64() });
  readCouple(q, r.items, 16);
  return r;
}

const gear = itemDefinitions.find(d => d.kind === 2 && d.position === 1 && d.model > 0);
const body = fn => { const w = new Writer(); fn(w); return w.bytes(); };

function setup() {
  const character = (id, name, extra) => ({ id, name, level: 30, party: 1, sex: 0, head: 10, scene: 20001, x: 90, y: 90, ...extra });
  const wear = () => ({
    pages: 1, cooldown: 0, originalCatalogVersion: 2,
    slots: [
      { slot: 1, id: gear.id, count: 1, bind: true, dur: 50, durMax: 60, innate: 2, stars: [1, 2], opts: [{ type: 1, val: 7 }], gems: [{ id: 5, type: 1, val: 3 }], ascend: 1 },
      { slot: 100, id: 900001, count: 3 },
    ],
  });
  const viewer = character(1, 'Người Xem');
  const online = character(2, 'Đang Chơi', { inventory: wear(), wedding: { spouse: 3, spouseName: 'cũ' } });
  const offline = character(3, 'Vắng Mặt', { inventory: wear(), meditating: true, body: 158 });
  online.guildData = { name: 'Bang Thử', members: [{ id: 2 }, { id: 3 }] };
  const roles = [viewer, online, offline];
  const ws = { ready: true, readyState: 1, role: viewer };
  const peer = { ready: true, readyState: 1, role: online };
  const packets = [];
  const game = createGameplay({
    send: (to, id, fn) => packets.push({ to, id, b: body(fn) }),
    clients: new Set([ws, peer]), roles: () => roles, save() {},
    world: { observers: () => [], add() {}, remove() {}, move() {} },
  });
  const look = (id, extra) => {
    packets.length = 0;
    const b = body(w => { w.i32(id); if (extra !== undefined) w.u8(extra); });
    validate(1500, b);
    assert.equal(game.handle(ws, 1500, b), true);
    return packets.slice();
  };
  return { game, ws, look, online, offline };
}

function parse(packets, ws) {
  const answers = packets.filter(p => p.id === 1510);
  assert.equal(answers.length, 1);
  assert.equal(answers[0].to, ws);
  const q = reader(answers[0].b);
  const info = readPlayer(q);
  assert.equal(q.bad, false, 'reader ran short');
  assert.equal(q.left, 0, 'bytes left over');
  return info;
}

test('an online character with equipment is described byte for byte', () => {
  const { ws, look, online } = setup();
  const packets = look(2);
  const info = parse(packets, ws);
  assert.equal(info.id, 2);
  assert.equal(info.name, 'Đang Chơi');
  assert.equal(info.level, 30);
  assert.equal(info.guild, 'Bang Thử');
  assert.equal(info.spouse, 'Vắng Mặt');
  assert.equal(info.away, 0);
  assert.equal(info.pages, 0);
  assert.equal(info.body, 158);
  assert.ok(info.maxHp > 0 && info.hp > 0 && info.hp <= info.maxHp);
  assert.ok(info.kungfu > 0 && info.kungfu <= info.kungfuMax);
  assert.equal(info.meridian, 0);
  assert.ok(info.meridianMax > 0);
  assert.equal(info.sets.length, 5);
  assert.equal(info.items.length, 1, 'bag items stay private');
  assert.deepEqual(info.items[0], {
    slot: 1, id: gear.id, count: 1, quality: info.items[0].quality, bind: true, dur: 50, innate: 2, stars: [1, 2],
    opts: [{ type: 1, val: 7 }], gems: [{ id: 5, type: 1, val: 3 }], durMax: 60, cvType: 0, cvVal: 0, ascend: 1,
  });
  assert.ok(info.look.some(e => e.avatar === gear.model));
  const defs = packets.findIndex(p => p.id === 240), answer = packets.findIndex(p => p.id === 1510);
  // S240 is only sent for items outside the login catalog; when sent, it has to come first.
  assert.ok(defs < answer, 'item definitions precede the sheet');
  if (!coreDefinitions.some(d => d.id === gear.id)) assert.ok(defs >= 0, 'item definitions were sent');
  assert.equal(online.inventory.slots.length, 2);
});

test('an offline character is viewable from the ranking and shown as away', () => {
  const { ws, look } = setup();
  const info = parse(look(3, 1), ws);
  assert.equal(info.id, 3);
  assert.equal(info.away, 1);
  assert.equal(info.seen, 0);
  assert.equal(info.spouse, '');
  assert.equal(info.items.length, 1);
  assert.ok(!info.look.some(e => e.kind === 7), 'no stale sitting pose');
});

test('unknown ids get a notice, self gets nothing, bad sizes are rejected', () => {
  const { game, ws, look } = setup();
  const unknown = look(99);
  assert.deepEqual(unknown.map(p => p.id), [112]);
  assert.deepEqual(look(1), []);
  for (const size of [0, 3, 6]) assert.throws(() => validate(1500, Buffer.alloc(size)), /length/);
  validate(1501, Buffer.alloc(9));
  assert.throws(() => validate(1501, Buffer.alloc(8)), /length/);
  assert.equal(game.handle(ws, 1501, Buffer.alloc(9)), true);
});

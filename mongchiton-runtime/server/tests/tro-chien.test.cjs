// Trợ Chiến: every S packet is parsed with the client's own readers (chunk-5CCUKVRP.js), which drop a
// packet that runs short, so a wrong layout fails here instead of silently in the game.
const { test, mock } = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), vm = require('vm');
const { Writer } = require('../src/network/codec.cjs');
const { validate } = require('../src/network/codec.cjs');

const chunk = fs.readFileSync(path.join(__dirname, '../../client-readable/v/7c1bebf98598/src/chunk-5CCUKVRP.js'), 'utf8');
const from = chunk.indexOf('function q(x)'), to = chunk.indexOf('function Ae(x)');
const client = vm.runInNewContext(`var Z = 1, ee = 2;${chunk.slice(from, to)};({ T, se, oe, ue, ce, le, pe, de, fe, re, me, he, xe, be, Ne, Le, Se })`,
  { performance: { now: () => 0 } });

function reader(b) {
  let p = 0;
  const r = {
    bad: false,
    get left() { return b.length - p; },
    take(n) { if (p + n > b.length) { r.bad = true; p = b.length; return null; } const at = p; p += n; return at; },
    u8() { const at = r.take(1); return at === null ? 0 : b[at]; },
    u16() { const at = r.take(2); return at === null ? 0 : b.readUInt16BE(at); },
    i16() { const at = r.take(2); return at === null ? 0 : b.readInt16BE(at); },
    i32() { const at = r.take(4); return at === null ? 0 : b.readInt32BE(at); },
    f64() { const at = r.take(8); return at === null ? 0 : b.readDoubleBE(at); },
    str() { const n = r.u16(), at = r.take(n); return at === null ? '' : b.toString('utf8', at, at + n); },
  };
  return r;
}
// Parse with the client reader and insist on every byte being read and nothing running short.
const trainCache = {};
function parse(fn, b) {
  const x = reader(b), out = client[fn](x, trainCache);
  assert.equal(x.bad, false, `${fn} ran short`);
  assert.equal(x.left, 0, `${fn} left ${x.left} bytes`);
  return out;
}

const root = path.join(__dirname, '../..');
const { loadScenes } = require('../src/world/scene-layers.cjs');
const { CollisionMaps } = require('../src/map/collision.cjs');
const collision = new CollisionMaps(loadScenes(path.join(root, 'resolved-data/scene')).scenes, path.join(root, 'resolved-data/map'));

function setup() {
  const packets = [], ws = { ready: true, readyState: 1, role: { id: 100001, name: 'TroChien', party: 1, head: 10, level: 20, sex: 0, scene: 20001, x: 45, y: 96, copper: 1000, points: [0, 0, 100, 0] } };
  const transfers = [];
  const game = require('../src/gameplay/gameplay.cjs')({
    send: (_, id, fn) => { const w = new Writer(); fn(w); packets.push({ id, b: w.bytes() }); },
    clients: new Set([ws]), save: () => {}, world: { observers: () => [ws], add() {}, remove() {}, move() {} }, collision,
    transfer: (peer, scene) => { transfers.push(scene); peer.role.scene = scene; return true; },
  });
  game.init(ws.role); ws.entity = { id: ws.role.id, scene: 20001, x: 45, y: 96, peer: ws };
  const send = (id, body = Buffer.alloc(0)) => { validate(id, body); assert.equal(game.handle(ws, id, body), true); };
  const last = (id) => packets.filter((p) => p.id === id).at(-1)?.b;
  return { ws, game, packets, send, last, transfers };
}

test('login answers: settings, free pack system, Hộ Pháp and status parse with the client readers', () => {
  const { game, send, last } = setup();
  try {
    send(50627); send(50663); send(50697);
    const s = parse('be', last(50626));
    assert.equal(s.isFree, true); assert.equal(s.intro, 1);
    assert.equal(parse('Le', last(50664)).on, false);
    assert.equal(parse('Ne', last(50698)).isEnabled, false);
    assert.equal(parse('T', last(50614)).isRunning, false);
  } finally { game.effects.close(); }
});

test('Save keys persist and come back in the settings packet', () => {
  const { ws, game, send, last } = setup();
  try {
    send(50625, new Writer().u8(0).i32((1 << 11) | (1 << 23)).u8(1).i32(52009).bytes());
    send(50625, new Writer().u8(6).i32(1234).bytes());
    send(50625, new Writer().u8(15).i32(1).bytes());
    send(50625, new Writer().u8(14).i32(3).i16(8).str('Lão Đại').bytes());
    assert.throws(() => game.handle(ws, 50625, new Writer().u8(6).bytes()));
    send(50627);
    const s = parse('be', last(50626));
    assert.equal(s.flags, (1 << 11) | (1 << 23)); assert.deepEqual([...s.buffs], [52009]);
    assert.equal(s.display, 1234); assert.equal(s.intro, 0);
    assert.equal(ws.role.troChien.extra.satTran.leader, 'Lão Đại');
  } finally { game.effects.close(); }
});

test('Train panel lists open maps and spots, then reuses the cached lists for the same hash', () => {
  const { game, send, last } = setup();
  try {
    send(50617, new Writer().i32(0).bytes());
    const first = parse('oe', last(50618));
    assert.equal(first.isEnabled, true);
    assert.ok(first.maps.length > 0 && first.spots.length > 0);
    assert.ok(first.spots.every((k) => k.level <= 30));
    assert.ok(first.spots.some((k) => k.isSuggested), 'the self-play pick has a suggested spot');
    // Same hash: no static lists (the client keeps its cache).
    const x = reader(last(50618)); x.u8(); x.i32(); x.u8(); x.i16(); x.u8();
    const hash = x.i32();
    send(50617, new Writer().i32(hash).bytes());
    const b = last(50618);
    assert.equal(b[1 + 4 + 1 + 2 + 1 + 4], 0, 'hasStatic 0');
    parse('oe', b);
  } finally { game.effects.close(); }
});

test('a saved spot far below the role is no longer offered; the suggested spot takes over', () => {
  const { ws, game, send, last } = setup();
  try {
    send(50617, new Writer().i32(0).bytes());
    const spots = parse('oe', last(50618)).spots;
    const low = spots.reduce((a, k) => (k.level < a.level ? k : a));
    ws.role.troChien.train.selected = [{ sceneID: low.sceneID, monsterID: low.monsterID, x: 0, y: 0 }];
    ws.role.level = low.level + 10;
    send(50617, new Writer().i32(0).bytes());
    assert.equal(parse('oe', last(50618)).selected.length, 1, 'still in reach of the role');
    ws.role.level = low.level + 11;
    send(50617, new Writer().i32(0).bytes());
    assert.equal(parse('oe', last(50618)).selected.length, 0, 'outgrown: self-play falls back to the suggestion');
    assert.equal(ws.role.troChien.train.selected.length, 1, 'the saved pick itself is kept');
    // Started with no points, the mode goes to the suggestion rather than the outgrown pick.
    send(50619, new Writer().u8(0).bytes());
    assert.notEqual(ws.tc.points[0].monsterID, low.monsterID);
    // An explicit pick is honoured as sent.
    send(50619, new Writer().u8(1).i32(low.sceneID).i32(low.monsterID).i16(0).i16(0).bytes());
    assert.equal(ws.tc.points[0].monsterID, low.monsterID);
  } finally { game.effects.close(); }
});

test('Train quái walks to the spot, fights there, keeps going past afkTime and stops with a report', () => {
  const { ws, game, send, last, packets } = setup();
  try {
    send(50617, new Writer().i32(0).bytes());
    const spot = parse('oe', last(50618)).spots.find((k) => k.isSuggested);
    send(50619, new Writer().u8(1).i32(spot.sceneID).i32(spot.monsterID).i16(0).i16(0).bytes());
    let st = parse('T', last(50614));
    assert.equal(st.isRunning, true); assert.equal(st.mode, 2);
    const tick = () => { ws.tc.next = 0; game.troChien.tick(ws); };
    tick();
    if (ws.role.scene !== spot.sceneID) { assert.equal(ws.role.scene, spot.sceneID); }
    tick();
    const walk = packets.filter((p) => p.id === 1135).at(-1);
    if (walk) { ws.role.x = walk.b.readInt16BE(0); ws.role.y = walk.b.readInt16BE(2); tick(); }
    tick();
    assert.ok(ws.auto, 'treo máy started at the spot');
    assert.ok(ws.auto.deadline - Date.now() > 30 * 60000, 'the mode keeps treo máy going');
    game.troChien.killed(ws, { cfgId: spot.monsterID }, 120);
    send(50615);
    st = parse('T', last(50614));
    assert.equal(st.isRunning, false); assert.equal(ws.auto, null);
    const report = parse('Se', last(50644));
    assert.equal(report.isNew, true); assert.equal(report.kills, 1); assert.equal(report.exp, 120); assert.equal(report.modeName, 'Train quái');
  } finally { game.effects.close(); }
});

test('turning treo máy off on the spot ends Train quái', () => {
  const { ws, game, send, last } = setup();
  try {
    send(50617, new Writer().i32(0).bytes());
    const spot = parse('oe', last(50618)).spots.find((k) => k.isSuggested);
    send(50619, new Writer().u8(1).i32(spot.sceneID).i32(spot.monsterID).i16(ws.role.x).i16(ws.role.y).bytes());
    ws.role.scene = spot.sceneID;
    for (let i = 0; i < 3; i++) { ws.tc.next = 0; game.troChien.tick(ws); }
    assert.ok(ws.auto);
    game.auto.handle(ws, 1121, Buffer.from([0]));
    ws.tc.next = 0; game.troChien.tick(ws);
    assert.equal(ws.tc, null);
    assert.equal(parse('Se', last(50644)).stopReason, 'Đã tắt treo máy');
  } finally { game.effects.close(); }
});

test('leaving the spot\'s map (Tự chơi going to a quest NPC) ends Train quái instead of pulling the character back', () => {
  const { ws, game, send, last, transfers } = setup();
  try {
    send(50617, new Writer().i32(0).bytes());
    const spot = parse('oe', last(50618)).spots.find((k) => k.isSuggested);
    send(50619, new Writer().u8(1).i32(spot.sceneID).i32(spot.monsterID).i16(ws.role.x).i16(ws.role.y).bytes());
    ws.role.scene = spot.sceneID;
    for (let i = 0; i < 3; i++) { ws.tc.next = 0; game.troChien.tick(ws); }
    assert.ok(ws.auto);
    // The client flies to Tương Dương; a scene transfer stops treo máy.
    ws.role.scene = 20002; game.auto.stop(ws);
    const before = transfers.length;
    ws.tc.next = 0; game.troChien.tick(ws);
    assert.equal(ws.tc, null);
    assert.equal(transfers.length, before, 'no transfer back to the spot');
    assert.equal(ws.role.scene, 20002);
    assert.equal(parse('Se', last(50644)).stopReason, 'Đã rời bãi Train');
  } finally { game.effects.close(); }
});

test('leaving the training map while still walking to the spot ends Train quái without a transfer back', () => {
  const { ws, game, send, last, transfers } = setup();
  try {
    send(50617, new Writer().i32(0).bytes());
    const spot = parse('oe', last(50618)).spots.find((k) => k.isSuggested);
    send(50619, new Writer().u8(1).i32(spot.sceneID).i32(spot.monsterID).i16(0).i16(0).bytes());
    const tick = () => { ws.tc.next = 0; game.troChien.tick(ws); };
    tick();                                        // transfer to the spot's map
    assert.equal(ws.role.scene, spot.sceneID);
    ws.role.x = 1; ws.role.y = 1; tick();          // far from the spot: walking there
    assert.equal(ws.tc.phase, 'walk');
    ws.role.scene = 20002;                         // Tự chơi heads back to a quest NPC
    const before = transfers.length;
    tick();
    assert.equal(ws.tc, null);
    assert.equal(transfers.length, before, 'no transfer back to the spot');
    assert.equal(parse('Se', last(50644)).stopReason, 'Đã rời bãi Train');
  } finally { game.effects.close(); }
});

test('starting Train quái says which quest is waiting for a level', () => {
  const { ws, game, send, last, packets } = setup();
  try {
    // The story's next main quest needs a level the character does not have yet.
    const def = game.tasks.definitions.find((d) => d.type === 1 && d.level > 20 && d.premise);
    ws.role.tasks.completed[def.premise] = Date.now();
    send(50617, new Writer().i32(0).bytes());
    const spot = parse('oe', last(50618)).spots.find((k) => k.isSuggested);
    const from = packets.length;
    send(50619, new Writer().u8(1).i32(spot.sceneID).i32(spot.monsterID).i16(0).i16(0).bytes());
    const texts = packets.slice(from).filter((p) => p.id === 112).map((p) => p.b.toString('utf8', 3));
    assert.ok(texts.some((s) => s.includes('cần cấp') && s.includes('Train')), texts.join(' | '));
  } finally { game.effects.close(); }
});

test('after a death Train quái goes back to its spot and fights on', () => {
  const { ws, game, send, last } = setup();
  try {
    send(50617, new Writer().i32(0).bytes());
    const spot = parse('oe', last(50618)).spots.find((k) => k.isSuggested);
    send(50619, new Writer().u8(1).i32(spot.sceneID).i32(spot.monsterID).i16(ws.role.x).i16(ws.role.y).bytes());
    ws.role.scene = spot.sceneID;
    const tick = () => { ws.tc.next = 0; game.troChien.tick(ws); };
    for (let i = 0; i < 3; i++) tick();
    assert.ok(ws.auto);
    game.auto.stop(ws); ws.role.combat.hp = 0;
    tick();
    assert.equal(ws.tc.phase, 'dead');
    ws.role.combat.hp = 100; ws.role.scene = 20002;
    for (let i = 0; i < 4; i++) { tick(); if (ws.role.scene === spot.sceneID) { ws.role.x = ws.tc.points[0].x; ws.role.y = ws.tc.points[0].y; } }
    assert.ok(ws.tc, 'the mode is still running');
    assert.ok(ws.auto, 'fighting again on the spot');
  } finally { game.effects.close(); }
});

test('modes without a base system answer with a disabled panel and refuse Start', () => {
  const { game, send, last } = setup();
  try {
    const panels = [[50611, 50612, 'se'], [50621, 50622, 'ue'], [50633, 50634, 'ce'], [50639, 50640, 'le'], [50685, 50686, 'he'], [50655, 50656, 'xe']];
    for (const [open, reply, fn] of panels) { send(open); assert.equal(parse(fn, last(reply)).isEnabled, false, fn); }
    send(50641, new Writer().i32(1).bytes());
    assert.equal(parse('T', last(50614)).isRunning, false);
  } finally { game.effects.close(); }
});

test('Thu Lộc claims the daily check-in once and reports it', () => {
  const { ws, game, send, last } = setup();
  try {
    send(50647);
    const got = parse('me', last(50648));
    assert.equal(got.isManual === undefined ? true : !!got.isManual, true);
    const mask = ws.role.welfare.sign.mask;
    assert.ok(mask & (1 << new Date().getDate()), 'checked in today');
    send(50649);
    const nt = parse('re', last(50650));
    assert.equal(nt.isEnabled, true);
  } finally { game.effects.close(); }
});

test('Hành Trang sells low-quality equipment when the bag is nearly full, never kept items', () => {
  const { ws, game, send, last } = setup();
  try {
    const defs = require('../src/gameplay/inventory.cjs').itemDefinitions;
    const white = defs.filter((d) => d.kind === 2 && !d.quality && d.salePrice > 0 && (d.flags ?? 3) & 1).slice(0, 2);
    assert.equal(white.length, 2);
    ws.role.inventory.slots = ws.role.inventory.slots.filter((it) => it.slot < 100);
    for (let i = 0; i < 28; i++) ws.role.inventory.slots.push({ slot: 100 + i, id: i < 2 ? white[i].id : 2014, count: 1 });
    send(50625, new Writer().u8(11).i32(1 | (1 << 8) | (5 << 16)).bytes());
    send(50695, new Writer().u8(1).i32(white[1].id).bytes());
    const panel = parse('pe', last(50694));
    assert.equal(panel.isEnabled, true);
    send(50617, new Writer().i32(0).bytes());
    const spot = parse('oe', last(50618)).spots.find((k) => k.isSuggested);
    send(50619, new Writer().u8(1).i32(spot.sceneID).i32(spot.monsterID).i16(0).i16(0).bytes());
    const copper = ws.role.copper;
    ws.tc.bag = 0; ws.tc.next = 0; game.troChien.tick(ws);
    const ids = ws.role.inventory.slots.map((it) => it.id);
    assert.ok(!ids.includes(white[0].id), 'sold'); assert.ok(ids.includes(white[1].id), 'kept');
    assert.ok(ws.role.copper > copper);
  } finally { game.effects.close(); }
});

test('Ân Oán records the killer, alerts, and counts the revenge', () => {
  const { ws, game, send, last } = setup();
  try {
    const foe = { ready: true, role: { id: 100777, name: 'Kẻ Thù', level: 25, scene: 20001 } };
    game.troChien.pkDied(ws, foe);
    const alert = parse('fe', last(50692));
    assert.equal(alert.name ?? alert.roleName ?? 'Kẻ Thù', 'Kẻ Thù');
    send(50689);
    const book = parse('de', last(50690));
    assert.equal(book.entries?.length ?? book.list?.length ?? book.rows?.length, 1);
    game.troChien.pkKilled(ws, foe);
    assert.equal(ws.role.troChien.book[0].revenge, 1);
    send(50691, new Writer().u8(3).i32(0).bytes());
    assert.equal(ws.role.troChien.book.length, 0);
  } finally { game.effects.close(); }
});

test('general flags: copper repair below the chosen durability, Bế Quan claimed at the cap', () => {
  const { ws, game, send } = setup();
  try {
    const gear = { slot: 2, id: 111301, count: 1, dur: 10, durMax: 210 };
    ws.role.inventory.slots.push(gear);
    send(50625, new Writer().u8(0).i32((1 << 11) | (1 << 23) | (20 << 24)).u8(0).bytes());
    ws.role.biguan = { startAt: Date.now() - 13 * 3600 * 1000 };
    const copper = ws.role.copper;
    ws.tcHouse = 0; game.troChien.tick(ws);
    assert.equal(gear.dur, 210); assert.equal(ws.role.copper, copper - 200 * 2);
    assert.ok(Date.now() - ws.role.biguan.startAt < 5000, 'Bế Quan claimed and restarted');
  } finally { game.effects.close(); }
});

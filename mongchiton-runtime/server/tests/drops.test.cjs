const { test } = require('node:test'), assert = require('node:assert/strict');
const { World } = require('../src/world/world.cjs');
const { Writer } = require('../src/network/codec.cjs');
const createDrops = require('../src/gameplay/drops.cjs');
const createInventory = require('../src/gameplay/inventory.cjs');
const { defaults } = require('../src/gameplay/auto.cjs');
const rules = require('../data/drop-rules.json');

function readGround(b) {
  let p = 0;
  const u8 = () => b[p++], u16 = () => { p += 2; return b.readUInt16BE(p - 2); }, i16 = () => { p += 2; return b.readInt16BE(p - 2); };
  const u32 = () => { p += 4; return b.readUInt32BE(p - 4); }, i32 = () => { p += 4; return b.readInt32BE(p - 4); };
  const str = () => { const n = u16(); p += n; return b.toString('utf8', p - n, p); };
  const out = [];
  for (let n = u16(); n > 0; n--) out.push({ id: u32(), fresh: u8(), x: i16(), y: i16(), item: i32(), count: i32(), quality: u8(), avatar: i32(), label: str(), flags: u8() });
  assert.equal(p, b.length, 'S250 body fully consumed');
  return out;
}

// `queue` feeds the RNG; once empty it returns `rest` (0.99 misses every roll).
function setup({ queue = [], rest = 0.99, members } = {}) {
  let time = 1_000_000;
  const packets = [], world = new World({ enter: () => {}, leave: () => {} });
  const send = (ws, id, fn) => { const w = new Writer(); fn(w); packets.push({ ws, id, b: w.bytes() }); };
  const inventory = createInventory({ send, save: () => {}, self: () => {}, sheet: () => {} });
  const notices = [];
  const drops = createDrops({ send, world, save: () => {}, notice: (ws, text) => notices.push({ ws, text }),
    members, random: () => queue.length ? queue.shift() : rest, now: () => time,
    grant: (r, id, n) => inventory.grant(r, id, n) });
  const player = (id, x = 80, y = 20) => {
    const ws = { ready: true, readyState: 1, role: { id, name: 'P' + id, party: 1, level: 10, copper: 0, scene: 20001, x, y } };
    inventory.init(ws.role);
    ws.entity = { id, scene: 20001, x, y, peer: ws };
    world.add(ws.entity);
    return ws;
  };
  const monster = (over = {}) => ({ id: 10020001001, cfgId: 1000, name: 'Cáo Trắng', level: 10, exp: 185, x: 80, y: 20, entity: { scene: 20001 }, ...over });
  const move = (ws, x, y) => { ws.role.x = x; ws.role.y = y; world.move(ws.entity, x, y); };
  return { drops, world, packets, notices, inventory, player, monster, move,
    advance: ms => { time += ms; }, now: () => time, pick: (ws, id) => { const b = Buffer.alloc(4); b.writeInt32BE(id); return drops.handle(ws, 270, b); } };
}

test('every drop id is an original catalogue item, never a local 900xxx one', () => {
  const defs = new Map(createInventory.itemDefinitions.map(d => [d.id, d]));
  const original = new Set([...require('../../resolved-data/original-mall.json').items, ...require('../data/original-items.json').items,
    ...require('../../resolved-data/captured/item-defs.json').items].map(d => d.id));   // the level-tiered gear sets come from the captured client tables
  for (const pool of rules.pools) for (const e of pool.items) {
    assert.ok(original.has(e.id), `${e.id} comes from captured data`);
    assert.ok(e.id < 900000 || e.id > 999999, `${e.id} is not a local id`);
    assert.equal(defs.get(e.id)?.name, e.name, `${e.id} is in the item catalogue under the same name`);
    if (pool.category === 'equip') assert.ok(e.minLevel >= (defs.get(e.id).limitGrade || 0) - 5, `${e.id} matches monster level`);
  }
  assert.match(rules.source, /LOCAL/);
});

test('a kill drops level-appropriate items on walkable tiles, visible through the AOI as S250', () => {
  const h = setup({ rest: 0 });
  const a = h.player(1), b = h.player(2, 85, 22), far = h.player(3, 300, 300);
  const list = h.drops.killed(a, h.monster());
  assert.equal(list.length, rules.normal.maxPerKill);
  assert.deepEqual(list.map(i => i.itemId), [2014, 1001, 1201], 'first eligible row of each pool at level 10');
  assert.equal(new Set(list.map(i => i.x + ':' + i.y)).size, list.length, 'one drop per tile');
  for (const peer of [a, b]) {
    const shown = h.packets.filter(p => p.ws === peer && p.id === 250).flatMap(p => readGround(p.b));
    assert.deepEqual(shown.map(s => s.id), list.map(i => i.id));
    assert.ok(shown.every(s => s.fresh === 1 && s.avatar === rules.itemAvatar));
    assert.equal(shown[0].label, 'Tục Mệnh Đơn');
  }
  assert.equal(h.packets.some(p => p.ws === far && p.id === 250), false, 'outside the AOI sees nothing');
  // Walking into range later shows the same items, no longer fresh.
  h.packets.length = 0; h.move(far, 82, 21);
  const late = h.packets.filter(p => p.ws === far && p.id === 250).flatMap(p => readGround(p.b));
  assert.equal(late.length, 3); assert.ok(late.every(s => s.fresh === 0));
});

test('equipment needs a monster near its level and a boss rolls more and better', () => {
  // Gear of level N drops from monsters of level N-5 to N+20: a level-10 monster only rolls level-1 gear.
  const defs = new Map(createInventory.itemDefinitions.map(d => [d.id, d]));
  const low = [0, 0.5, 0.9999].flatMap(pick => setup({ queue: [0.99, 0.99, 0.99, 0, pick, 0] }).drops.roll({ cfgId: 1000, level: 10 }, { party: 1 }));
  assert.equal(low.length, 3);
  assert.ok(low.every(d => defs.get(d.itemId).limitGrade === 1));
  const boss = setup({ rest: 0 });
  const bossId = [...require('../../resolved-data/client-data/mobs.json').types['2']][0];
  assert.ok(boss.drops.isBoss({ cfgId: bossId }));
  assert.equal(boss.drops.isBoss({ cfgId: bossId, questOwner: {} }), false, 'a private quest copy drops on the normal tier');
  const loot = boss.drops.roll({ cfgId: bossId, level: 40 }, { party: 1 });
  assert.equal(loot.length, rules.boss.maxPerKill);
  const normal = boss.drops.roll({ cfgId: 1000, level: 40 }, { party: 1 });
  assert.ok(normal.length < loot.length);
  // At level 40 both the level-20 and the level-40 sets are in range; only the level-40 pieces are rare.
  const first = setup({ queue: [0.99, 0.99, 0.99, 0, 0, 0] }).drops.roll({ cfgId: 1000, level: 40 }, { party: 1 });
  assert.deepEqual(first.map(d => [d.itemId, d.category, d.rare]), [[101211, 'equip', false]]);
  const last = setup({ queue: [0.99, 0.99, 0.99, 0, 0.9999, 0] }).drops.roll({ cfgId: 1000, level: 40 }, { party: 1 });
  assert.deepEqual(last.map(d => [d.itemId, d.category, d.rare]), [[124301, 'equip', true]]);
  // Sect gear only rolls for its own sect.
  const sects = [0, 0.25, 0.5, 0.75, 0.9999].flatMap(pick => setup({ queue: [0.99, 0.99, 0.99, 0, pick, 0] }).drops.roll({ cfgId: 1000, level: 40 }, { party: 2 }));
  assert.equal(sects.length, 5);
  assert.ok(sects.every(d => [0, 2].includes(defs.get(d.itemId).party || 0)));
});

test('money drops as the client money item (-1) and adds copper on pickup', () => {
  // Level 10: drug, material, other and equipment each miss one roll, then the money roll hits and
  // 0.5 makes the amount exactly floor((5 + 2 × 10) × 1.5) = 37.
  const h = setup({ queue: [0.99, 0.99, 0.99, 0.99, 0, 0.5] });
  const a = h.player(1);
  const [coin] = h.drops.killed(a, h.monster());
  assert.equal(coin.itemId, -1); assert.equal(coin.count, 37); assert.equal(coin.label, '37 đồng');
  h.move(a, coin.x, coin.y);
  h.pick(a, coin.id);
  assert.equal(a.role.copper, 37);
  const gain = h.packets.find(p => p.id === 244);
  assert.deepEqual([gain.b.readInt32BE(0), gain.b.readInt32BE(4), gain.b[8]], [-1, 37, 1]);
  assert.match(h.notices.at(-1).text, /Nhặt được 37 đồng/);
});

test('the killer and their team are protected for the window, then anyone may pick up', () => {
  const h = setup({ rest: 0, members: ws => ws.role.id === 1 ? [1, 2] : [ws.role.id] });
  const a = h.player(1), mate = h.player(2), other = h.player(3);
  const [first, second] = h.drops.killed(a, h.monster());
  h.move(other, first.x, first.y); h.pick(other, first.id);
  assert.ok(h.drops.items.has(first.id), 'stranger refused');
  assert.match(h.notices.at(-1).text, /bảo hộ.*30 giây/);
  h.move(mate, second.x, second.y); h.pick(mate, second.id);
  assert.equal(h.drops.items.has(second.id), false, 'team member may pick up at once');
  h.advance(rules.protectMs);
  h.pick(other, first.id);
  assert.equal(h.drops.items.has(first.id), false, 'free-for-all after the window');
  assert.equal(other.role.inventory.slots.find(s => s.id === first.itemId)?.count, first.count);
});

test('pickup goes into the bag, checks distance, and removes the item for every viewer', () => {
  const h = setup({ rest: 0 });
  const a = h.player(1, 70, 20), b = h.player(2, 82, 22);
  const [item] = h.drops.killed(a, h.monster());
  h.pick(a, item.id);
  assert.match(h.notices.at(-1).text, /quá xa/);
  h.move(a, item.x + 2, item.y);
  h.packets.length = 0; h.pick(a, item.id);
  assert.equal(a.role.inventory.slots.find(s => s.id === 2014)?.count, 1 + 0, 'into the bag');
  assert.ok(a.role.inventory.slots.find(s => s.id === 2014).slot >= 100);
  for (const peer of [a, b]) {
    const gone = h.packets.find(p => p.ws === peer && p.id === 251);
    assert.equal(gone.b.readUInt32BE(2), item.id);
  }
  const gain = h.packets.find(p => p.ws === a && p.id === 244);
  assert.deepEqual([gain.b.readInt32BE(0), gain.b.readInt32BE(4), gain.b[8]], [2014, 1, 1]);
  h.pick(a, item.id);
  assert.match(h.notices.at(-1).text, /biến mất/);
  h.pick(a, -1);
  assert.match(h.notices.at(-1).text, /không có vật phẩm/);
  assert.throws(() => h.drops.handle(a, 270, Buffer.alloc(3)), /pickup length/);
});

test('a full bag refuses the pickup and leaves the item on the ground', () => {
  const h = setup({ rest: 0 });
  const a = h.player(1);
  a.role.inventory.slots = Array.from({ length: 30 }, (_, i) => ({ slot: 100 + i, id: 1003, count: 99999 }));
  const [item] = h.drops.killed(a, h.monster());
  h.move(a, item.x, item.y); h.pick(a, item.id);
  assert.match(h.notices.at(-1).text, /Túi đồ đã đầy/);
  assert.ok(h.drops.items.has(item.id));
  assert.equal(a.role.inventory.slots.length, 30);
});

test('drops despawn after the timer', () => {
  const h = setup({ rest: 0 });
  const a = h.player(1);
  const list = h.drops.killed(a, h.monster());
  h.advance(rules.despawnMs - 1); h.drops.tick();
  assert.equal(h.drops.items.size, list.length);
  h.packets.length = 0; h.advance(1000); h.drops.tick();
  assert.equal(h.drops.items.size, 0);
  assert.deepEqual(h.packets.filter(p => p.id === 251).map(p => p.b.readUInt32BE(2)).sort(), list.map(i => i.id).sort());
  assert.equal(h.world.instance(20001).entities.has(list[0].id), false);
});

test('guards, the training dummy and rewardless kills drop nothing', () => {
  const h = setup({ rest: 0 });
  const a = h.player(1);
  for (const d of [h.monster({ cfgId: 2456 }), h.monster({ cfgId: 2457 }), h.monster({ id: 500001, cfgId: 0 }), h.monster({ exp: 0 })])
    assert.deepEqual(h.drops.killed(a, d), []);
  assert.equal(h.drops.items.size, 0);
});

test('auto-pickup follows the auto config and walks with the auto move packet', () => {
  const h = setup({ rest: 0 });
  const a = h.player(1, 70, 20), auto = { x: 70, y: 20, next: 0 };
  const list = h.drops.killed(a, h.monster());
  const c = defaults();
  assert.equal(h.drops.autoPick(a, c, auto, h.now()), false, 'nothing ticked, nothing picked');
  c.isAutoPickUpDrug = 1;
  h.packets.length = 0;
  assert.equal(h.drops.autoPick(a, c, auto, h.now()), true);
  const move = h.packets.find(p => p.id === 1135);
  const drug = list.find(i => i.itemId === 2014);
  assert.deepEqual([move.b.readInt16BE(0), move.b.readInt16BE(2)], [drug.x, drug.y]);
  assert.equal(h.drops.autoPick(a, c, auto, h.now()), true, 'still walking');
  h.move(a, drug.x, drug.y);
  assert.equal(h.drops.autoPick(a, c, auto, h.now()), true);
  assert.equal(h.drops.items.has(drug.id), false);
  assert.equal(a.role.inventory.slots.find(s => s.id === 2014)?.count, 1);
  assert.equal(h.drops.autoPick(a, c, auto, h.now()), false, 'materials and others stay: their boxes are off');
  c.isAutoPickUpCaiLiao = 1; c.afkRangeCount = 1; auto.x = 0; auto.y = 0;
  assert.equal(h.drops.autoPick(a, c, auto, h.now()), false, 'outside the AFK range');
});

test('auto-pickup gives up an unreachable drop within 3 s and a stuck one at once', () => {
  const h = setup({ rest: 0 });
  const a = h.player(1, 70, 20), auto = { x: 70, y: 20, next: 0 };
  h.drops.killed(a, h.monster());
  const c = Object.assign(defaults(), { isAutoPickUpDrug: 1 });
  const moves = () => h.packets.filter(p => p.id === 1135).length;
  h.packets.length = 0;
  // The player does not move at all: the first wait runs out and the item is skipped, no second try.
  assert.equal(h.drops.autoPick(a, c, auto, h.now()), true);
  assert.equal(moves(), 1);
  const first = a.loot.id;
  h.advance(3000);
  assert.equal(h.drops.autoPick(a, c, auto, h.now()), false, 'skipped after one wait of at most 3 s');
  assert.equal(moves(), 1);
  assert.ok(a.lootSkip.has(first));
  // A player who walks but never arrives gets two tries in all.
  const b = h.player(2, 70, 20), autoB = { x: 70, y: 20, next: 0 };
  h.drops.killed(b, h.monster({ id: 10020001002 }));
  h.packets.length = 0;
  assert.equal(h.drops.autoPick(b, c, autoB, h.now()), true);
  const chased = b.loot.id;
  h.move(b, 71, 20); h.advance(3000);
  assert.equal(h.drops.autoPick(b, c, autoB, h.now()), true, 'moved, so a second try');
  assert.equal(moves(), 2);
  h.move(b, 72, 20); h.advance(3000);
  h.drops.autoPick(b, c, autoB, h.now());
  assert.ok(b.lootSkip.has(chased), 'never more than two tries per item');
  assert.notEqual(b.loot?.id, chased);
});

test('gameplay wires kills, pickup and auto together', t => {
  t.mock.method(Math, 'random', () => 0);
  const packets = [], world = new World({ enter: () => {}, leave: () => {} });
  const ws = { ready: true, readyState: 1, role: { id: 100001, name: 'A', level: 1, party: 1, head: 10, scene: 20001, x: 85, y: 92 } };
  const game = require('../src/gameplay/gameplay.cjs')({ send: (peer, id, fn) => { const w = new Writer(); fn(w); packets.push({ peer, id, b: w.bytes() }); },
    clients: new Set([ws]), world, save: () => {}, trainingDummy: false,
    scenes: new Map([[20001, require('../../resolved-data/scene/20001.json')]]),
    collision: new (require('../src/map/collision.cjs').CollisionMaps)(new Map([[20001, require('../../resolved-data/scene/20001.json')]]), require('node:path').join(__dirname, '../../resolved-data/map')) });
  try {
    game.init(ws.role); ws.entity = { id: ws.role.id, scene: 20001, x: 85, y: 92, peer: ws }; world.add(ws.entity); game.dummy(ws);
    const mob = [...world.instance(20001).entities.values()].find(e => e.actor?.exp);
    Object.assign(ws.role, { x: mob.x, y: mob.y }); world.move(ws.entity, mob.x, mob.y);
    mob.actor.hp = 1;
    const b = Buffer.alloc(4); b.writeUInt32BE(mob.id); game.handle(ws, 6, b);
    assert.equal(mob.actor.hp, 0);
    const shown = packets.filter(p => p.id === 250).flatMap(p => readGround(p.b));
    assert.ok(shown.length > 0, 'the kill dropped ground items');
    const item = game.drops.items.get(shown[0].id);
    Object.assign(ws.role, { x: item.x, y: item.y }); world.move(ws.entity, item.x, item.y);
    const p = Buffer.alloc(4); p.writeInt32BE(item.id);
    assert.equal(game.handle(ws, 270, p), true);
    assert.equal(game.drops.items.has(item.id), false);
    assert.ok(ws.role.inventory.slots.some(s => s.id === item.itemId));
    // The rest is left to auto: with every pickup box ticked it walks to the next drop first.
    const left = [...game.drops.items.values()];
    assert.ok(left.length > 0);
    ws.role.autoConfig = Object.assign(defaults(), { isAutoPickUpDrug: 1, isAutoPickUpCaiLiao: 1, isAutoPickUpOther: 1, isAutoPickUpMoney: 1 });
    Object.assign(ws.role, { x: item.x + 3, y: item.y }); world.move(ws.entity, item.x + 3, item.y);
    game.auto.handle(ws, 1121, Buffer.from([1]));
    packets.length = 0; game.auto.tick(ws);
    const move = packets.find(p => p.id === 1135);
    assert.ok(move && left.some(i => i.x === move.b.readInt16BE(0) && i.y === move.b.readInt16BE(2)), 'auto walks to a drop');
    assert.equal(packets.some(p => p.id === 200 || p.id === 214), false, 'and does not start a fight first');
  } finally { game.effects.close(); game.jump.close(); }
});

test('a drop inside a private dungeon copy stays in that copy', () => {
  const h = setup({ queue: [0.99, 0.99, 0.99, 0.99, 0, 0.5] });
  const outside = h.player(1);
  // A second player at the same tile of the same scene id, but inside a dungeon copy (world key '20001#7').
  const inside = { ready: true, readyState: 1, role: { id: 2, name: 'P2', party: 1, level: 10, copper: 0, scene: 20001, x: 80, y: 20 } };
  h.inventory.init(inside.role);
  inside.entity = { id: 2, scene: 20001, place: '20001#7', x: 80, y: 20, peer: inside };
  h.world.add(inside.entity);
  h.packets.length = 0;
  const [coin] = h.drops.killed(inside, h.monster({ entity: { scene: 20001, place: '20001#7' } }));
  assert.equal(coin.place, '20001#7');
  assert.ok(h.world.instances.get('20001#7').entities.has(coin.id), 'ground item lives in the copy');
  assert.ok(!h.world.instances.get(20001)?.entities.has(coin.id), 'and not in the shared scene');
  assert.ok(h.packets.some(p => p.id === 250 && p.ws === inside));
  assert.ok(!h.packets.some(p => p.id === 250 && p.ws === outside), 'the shared scene never sees it');
  h.advance(rules.protectMs + 1);
  h.move(outside, coin.x, coin.y);
  h.pick(outside, coin.id);
  assert.equal(outside.role.copper, 0, 'a player outside the copy cannot pick it up');
  h.move(inside, coin.x, coin.y);
  h.pick(inside, coin.id);
  assert.equal(inside.role.copper, 37);
});

test('auto pickup gives up on a drop when the bag is full and lets the fight go on', () => {
  const s = setup(), ws = s.player(1);
  const owner = createDrops({ send: () => {}, world: s.world, save: () => {}, notice: (_, text) => s.notices.push({ text }), grant: () => false,
    random: () => 0, itemDefs: [{ id: 1001, kind: 3, name: 'Thuốc' }], questDrops: [{ sceneId: 20001, cfgId: 1000, item: 1001 }] });
  const [first] = owner.killed(ws, s.monster({ cfgId: 1000 })).filter((i) => i.itemId === 1001);
  for (const id of [...owner.items.keys()]) if (id !== first.id) owner.items.delete(id);
  assert.equal(owner.items.size, 1);
  const c = { ...defaults(), isAutoPickUpMoney: 0, isAutoPickUpDrug: 1, isAutoPickUpOther: 1, isAutoPickUpCaiLiao: 1, isAutoPickUpTask: 1 };
  const anchor = { x: 80, y: 20 };
  assert.equal(owner.autoPick(ws, c, anchor), true);
  assert.equal(owner.autoPick(ws, c, anchor), false, 'the drop is skipped, not retried every tick');
  assert.ok(s.notices.some((n) => /đầy/.test(n.text)));
});

test('a quest item drops only while the killer has a quest that still needs it', () => {
  const s = setup(), ws = s.player(1);
  let needed = false;
  const owner = createDrops({ send: () => {}, world: s.world, save: () => {}, notice: () => {}, grant: () => true,
    random: () => 0.999, itemDefs: [{ id: 1001, kind: 3, name: 'Thư' }], questDrops: [{ sceneId: 20001, cfgId: 1000, item: 1001 }],
    wants: (peer, id) => peer === ws && id === 1001 && needed });
  assert.equal(owner.killed(ws, s.monster({ cfgId: 1000 })).filter((i) => i.itemId === 1001).length, 0, 'no quest: no item');
  needed = true;
  assert.equal(owner.killed(ws, s.monster({ cfgId: 1000 })).filter((i) => i.itemId === 1001).length, 1, 'quest open: guaranteed');
});

test('auto pickup equipment filter follows level, faction and quality', () => {
  const equip = { id: 5, kind: 2, name: 'Đao', limitGrade: 40, party: 2 };
  const pickedWith = (over) => {
    const world = new World({ enter: () => {}, leave: () => {} }), sent = [];
    const drops = createDrops({ send: (_, id) => sent.push(id), world, save: () => {}, notice: () => {}, grant: () => true,
      itemDefs: [equip], random: () => 0, questDrops: [{ sceneId: 20001, cfgId: 77, item: 5 }] });
    const ws = { ready: true, role: { id: 1, scene: 20001, x: 80, y: 20, copper: 0, level: 10 } };
    ws.entity = { id: 1, scene: 20001, x: 80, y: 20, peer: ws };
    world.add(ws.entity);
    const item = drops.killed(ws, { cfgId: 77, level: 10, exp: 1, x: 80, y: 20, entity: { scene: 20001 } }).find((i) => i.itemId === 5);
    for (const id of [...drops.items.keys()]) if (id !== item.id) drops.items.delete(id);
    Object.assign(item, { category: 'equip', quality: 2 });
    return drops.autoPick(ws, { ...defaults(), isAutoPickUpEquip: 1, ...over }, { x: 80, y: 20 });
  };
  assert.equal(pickedWith({}), true);
  assert.equal(pickedWith({ isAutoPickUpEquip: 0 }), false);
  assert.equal(pickedWith({ equipLevel: 40, equipMenpai: 2, equipPinZhi: 2 }), true);
  assert.equal(pickedWith({ equipLevel: 41 }), false);
  assert.equal(pickedWith({ equipMenpai: 1 }), false);
  assert.equal(pickedWith({ equipPinZhi: 3 }), false);
});

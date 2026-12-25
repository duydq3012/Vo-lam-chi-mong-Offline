// Per-band and per-boss drop tables (server/data/drop-tables.json), layered on the generic
// drop-rules.json pools by server/src/gameplay/drops.cjs. Pure-module tests, no spawning.
const { test } = require('node:test'), assert = require('node:assert/strict');
const createDrops = require('../src/gameplay/drops.cjs');
const createInventory = require('../src/gameplay/inventory.cjs');
const { World } = require('../src/world/world.cjs');
const rules = require('../data/drop-rules.json');
const tables = require('../data/drop-tables.json');
const monsters = require('../../resolved-data/original-monsters.json');

const defs = new Map(createInventory.itemDefinitions.map(d => [d.id, d]));
const original = new Set([...require('../../resolved-data/original-mall.json').items, ...require('../data/original-items.json').items,
  // Item defs captured from the original server (S240), e.g. the skill books the S202 skill table names.
  ...[].concat(require('../../resolved-data/captured/item-defs.json').items || require('../../resolved-data/captured/item-defs.json'))].map(d => d.id));
const genericIds = new Set(rules.pools.flatMap(p => p.items.map(i => i.id)));

// A pure drops instance with a scripted RNG: `queue` feeds each random() in order, then `rest`.
function drops({ queue = [], rest = 0.99 } = {}) {
  return createDrops({ send: () => {}, world: { add() {}, remove() {}, instances: new Map() },
    save() {}, notice() {}, random: () => (queue.length ? queue.shift() : rest), now: () => 1, grant: () => true });
}

test('every band and boss-bonus entry is a real, level-appropriate catalog item, marked local', () => {
  assert.match(tables.source, /LOCAL/);
  const check = (e, maxLevel, where) => {
    assert.ok(original.has(e.id), `${where} ${e.id} comes from captured data`);
    assert.ok(e.id < 900000 || e.id > 999999, `${where} ${e.id} is not a local id`);
    assert.equal(defs.get(e.id)?.name, e.name, `${where} ${e.id} matches the catalog name`);
    assert.ok((e.minLevel || 0) <= maxLevel, `${where} ${e.id} min ${e.minLevel || 0} fits level <= ${maxLevel}`);
  };
  for (const band of tables.bands) for (const pool of band.pools) for (const e of pool.items) check(e, band.maxLevel, band.name);
  // Boss bonus is gated only by the boss level; its ceiling is the top band's maxLevel.
  const top = Math.max(...tables.bands.map(b => b.maxLevel));
  // The skill-book pool follows each book's learn level instead (its own window, checked below).
  for (const pool of tables.boss.bonus) for (const e of pool.items) check(e, pool.name === 'skill-books' ? e.maxLevel : top, 'boss-bonus');
});

test('bosses drop the skill books that no shop or quest gives, around the level that learns them', () => {
  const pool = tables.boss.bonus.find(p => p.name === 'skill-books');
  assert.ok(pool && pool.bossChance > 0 && pool.chance === 0, 'boss-only pool');
  const skills = new Map(require('../data/skills.json').filter(s => s.book).map(s => [s.book, s]));
  assert.ok(pool.items.length >= 30);
  for (const e of pool.items) {
    const skill = skills.get(e.id);
    assert.ok(skill, `${e.id} teaches a skill`);
    assert.equal(defs.get(e.id).kind, 5, `${e.name} is a usable book`);
    assert.ok(e.minLevel <= skill.needLevel && skill.needLevel <= e.maxLevel, `${e.name} window`);
  }
});

test("a monster's cfgId picks its captured level band; guards and unknowns get none", () => {
  const level = new Map();
  for (const list of Object.values(monsters.scenes)) for (const m of list) level.set(m.cfgId, m.level);
  const d = drops();
  for (const band of tables.bands) for (const cfg of band.cfgIds) {
    assert.equal(d.bandFor({ cfgId: cfg })?.name, band.name, `cfg ${cfg} -> ${band.name}`);
    const lv = level.get(cfg);
    if (lv !== undefined) assert.ok(lv >= band.minLevel && lv <= band.maxLevel, `cfg ${cfg} level ${lv} fits ${band.name} ${band.minLevel}-${band.maxLevel}`);
  }
  assert.equal(d.bandFor({ cfgId: 2456 }), undefined, 'a guard is in no band');
  assert.equal(d.bandFor({ cfgId: 999999 }), undefined, 'an unknown monster is in no band');
  // Every band's zone names are the real captured scene names.
  const world = new Map(require('../../resolved-data/world.json').scenes.map(s => [s.id, s.name]));
  for (const band of tables.bands) assert.deepEqual(band.zoneNames, band.zones.map(z => world.get(z)));
});

test("drops match the monster's level band: a band item drops only from its own band", () => {
  const bandB = tables.bands.find(b => b.name === 'Sơ Nhập');
  // The band pools roll before the generic ones: force the band-B drug pool to hit (chance, pick, count),
  // then everything else misses. It yields its own cultivation pill.
  const got = drops({ queue: [0, 0, 0] }).roll({ cfgId: 1050, level: 12 }, { party: 1 });
  assert.deepEqual(got.map(d => d.itemId), [2001], 'Sơ Tu Đơn, the band-B pill, dropped');
  // Sơ Tu Đơn (2001) is exclusive to band B: it is in no other band, nor the generic pools.
  const owners = tables.bands.filter(b => b.pools.some(p => p.items.some(i => i.id === 2001)));
  assert.deepEqual(owners.map(b => b.name), ['Sơ Nhập']);
  assert.equal(genericIds.has(2001), false);
  // Flooding a band-B monster never yields a foreign band's loot.
  const allowed = new Set([...genericIds, ...bandB.pools.flatMap(p => p.items.map(i => i.id)), -1]);
  for (const d of drops({ rest: 0 }).roll({ cfgId: 1070, level: 16 }, { party: 1 }))
    assert.ok(allowed.has(d.itemId), `${d.itemId} is generic or band-B`);
});

test('a type-2 boss drops more, and pulls band + bonus loot a same-level normal does not', () => {
  // Kiếm Đồng Tử (1280): a type-2 boss at level 30 in Tuyệt Tình Cốc (band Cao Cấp).
  const boss = drops({ rest: 0 });
  assert.ok(boss.isBoss({ cfgId: 1280 }), '1280 is a boss');
  const bossLoot = boss.roll({ cfgId: 1280, level: 30 }, { party: 1 });
  assert.equal(bossLoot.length, rules.boss.maxPerKill, 'a boss fills its larger cap');
  const normal = drops({ rest: 0 }).roll({ cfgId: 1240, level: 32 }, { party: 1 }); // Gấu Xám, normal, same band
  assert.equal(normal.length, rules.normal.maxPerKill);
  assert.ok(normal.length < bossLoot.length, 'a boss drops more than a normal');
  // "Better": at least one drop is band/bonus loot (not a generic-pool item).
  assert.ok(bossLoot.some(d => d.itemId !== -1 && !genericIds.has(d.itemId)), 'boss loot reaches the band/bonus pools');
  // Only catalog ids (or money) ever appear.
  for (const d of [...bossLoot, ...normal]) assert.ok(d.itemId === -1 || defs.has(d.itemId), `${d.itemId} is a catalog id`);
});

test('guards and the training dummy drop nothing; a banded monster drops', () => {
  const world = new World({ enter() {}, leave() {} });
  const inv = createInventory({ send() {}, save() {}, self() {}, sheet() {} });
  const d = createDrops({ send() {}, world, save() {}, notice() {}, random: () => 0, now: () => 1, grant: (r, id, n) => inv.grant(r, id, n) });
  const ws = { ready: true, role: { id: 1, party: 1, level: 30, scene: 20005, x: 10, y: 10 } };
  inv.init(ws.role);
  ws.entity = { id: 1, scene: 20005, x: 10, y: 10, peer: ws };
  world.add(ws.entity);
  const mon = over => ({ id: 10, cfgId: 1280, level: 30, exp: 100, x: 10, y: 10, entity: { scene: 20005 }, ...over });
  assert.deepEqual(d.killed(ws, mon({ cfgId: 2456 })), [], 'guard 2456 drops nothing');
  assert.deepEqual(d.killed(ws, mon({ cfgId: 2457 })), [], 'guard 2457 drops nothing');
  assert.ok(d.killed(ws, mon()).length > 0, 'a boss monster drops');
});

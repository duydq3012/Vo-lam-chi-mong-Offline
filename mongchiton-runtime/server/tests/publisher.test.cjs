// The optional authoritative PUBLISHER layer (server/src/data/publisher.cjs, docs/PUBLISHER-DATA.md):
// loader precedence, graceful absence, catalog merge, publisher shops, preset forge state on bought
// weapons, quest drops through the existing pipeline, and that every referenced id resolves.
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { Writer } = require('../src/network/codec.cjs');
const { World } = require('../src/world/world.cjs');
const publisher = require('../src/data/publisher.cjs');
const createInventory = require('../src/gameplay/inventory.cjs');
const createDrops = require('../src/gameplay/drops.cjs');

const present = publisher.present;           // these files guard on the layer so the suite is green with or without it
const catalogById = new Map(createInventory.itemDefinitions.map(d => [d.id, d]));

test('the loader degrades gracefully when the directory is absent or a file is malformed', () => {
  const missing = publisher.load(path.join(os.tmpdir(), 'vlcm-no-such-publisher-dir-' + Date.now()));
  assert.equal(missing.present, false);
  assert.equal(missing.catalog.size, 0);
  assert.equal(missing.shops.size, 0);
  assert.deepEqual(missing.questDrops, []);
  assert.equal(missing.clientItemIds.size, 0);

  // A directory whose goods.json is malformed disables the layer (one warning, no throw).
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vlcm-pub-'));
  fs.writeFileSync(path.join(dir, 'goods.json'), '{ this is not json');
  const broken = publisher.load(dir);
  assert.equal(broken.present, false);
  fs.rmSync(dir, { recursive: true, force: true });

  // A directory with a valid goods.json but a malformed sidecar still loads the catalog.
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'vlcm-pub-'));
  fs.writeFileSync(path.join(dir2, 'goods.json'), JSON.stringify([{ id: 5, name: 'X', icon: 1 }]));
  fs.writeFileSync(path.join(dir2, 'shop-items.json'), 'nope');
  const partial = publisher.load(dir2);
  assert.equal(partial.present, true);
  assert.equal(partial.catalog.get(5).name, 'X');
  assert.equal(partial.shops.size, 0, 'the malformed shop file is skipped, the catalog still loads');
  fs.rmSync(dir2, { recursive: true, force: true });
});

test('catalog merge: a publisher field overrides the project, a local-only id survives', { skip: !present }, () => {
  // A goods id overrides the project's field (name comes straight from the publisher).
  const good = [...publisher.catalog.values()].find(d => !createInventory.coreDefinitions.some(c => c.id === d.id));
  assert.ok(good && catalogById.get(good.id), 'a new publisher id is in the catalog');
  assert.equal(catalogById.get(good.id).name, good.name, 'the publisher name wins');
  // task-items (richest) carry preset forge state the catalog now exposes.
  const taskId = [...publisher.taskItemIds][0];
  const tdef = catalogById.get(taskId);
  assert.ok(tdef, 'task-item id is in the catalog');
  assert.ok(tdef.optMax || tdef.presetStars || tdef.presetOpts, 'the richest fields reached the catalog');
  // A project-authored local id the publisher does not define survives (900001 Kim Sang Dược).
  assert.ok(/local/i.test(catalogById.get(900001).name), 'local 900001 survives');
  // The guild token (1209) keeps its local economy so a guild can still be founded.
  assert.equal(catalogById.get(1209).buyPrice, 100000, 'local guild-token price is kept');
});

test('every shop, quest-drop and task-item id resolves in the catalog', { skip: !present }, () => {
  for (const [scene, ids] of publisher.shops) for (const id of ids)
    assert.ok(catalogById.has(id), `shop ${scene} item ${id} resolves`);
  for (const q of publisher.questDrops) assert.ok(catalogById.has(q.item), `quest-drop item ${q.item} resolves`);
  for (const id of publisher.taskItemIds) assert.ok(catalogById.has(id), `task-item ${id} resolves`);
});

test('client-item-ids is the client whitelist; every quest-drop/collect item is client-known', { skip: !present }, () => {
  assert.ok(publisher.clientItemIds.size > 0);
  for (const q of publisher.questDrops)
    assert.ok(publisher.clientItemIds.has(q.item), `quest item ${q.item} is a client-known id`);
  // It is a whitelist of a subset, not the full catalog: the catalog is far larger.
  assert.ok(createInventory.itemDefinitions.length > publisher.clientItemIds.size);
});

// --- Shops -------------------------------------------------------------------------------------
function invWithShops(role) {
  const packets = [];
  const inv = createInventory({ send: (_, id, fn) => { const w = new Writer(); fn(w); packets.push({ id, b: w.bytes() }); },
    save: () => {}, self: () => {}, sheet: () => {}, publisherShops: publisher.shops });
  inv.init(role);
  const ws = { role };                       // one ws across calls so ws.itemShop survives from C266 to C267
  const call = (id, fn) => { const w = new Writer(); fn?.(w); inv.handle(ws, id, w.bytes()); };
  const openGoods = npcId => { packets.length = 0; call(266, w => w.i32(npcId)); const b = packets.find(p => p.id === 246).b;
    const n = b.readUInt16BE(5), ids = []; for (let i = 0; i < n; i++) ids.push(b.readInt32BE(7 + i * 8)); return ids; };
  return { inv, call, packets, openGoods };
}

test('a publisher scene sells exactly its shop-items list, split across its merchants', { skip: !present }, () => {
  const scene = 20001;
  const npcs = require('../../resolved-data/scene/' + scene + '.json').npcs
    .filter(n => n.type === 3 && ['Thuốc', 'Tạp Hóa', 'Thợ Rèn', 'Gấm Vóc', 'Trang Sức', 'Luyện Ngựa', 'Thú Cưỡi'].includes(n.nickname));
  const union = new Set();
  for (const npc of npcs) {
    const role = { scene, x: npc.x, y: npc.y, copper: 0 };
    const { openGoods } = invWithShops(role);
    for (const id of openGoods(npc.id)) union.add(id);
  }
  assert.deepEqual([...union].sort((a, b) => a - b), [...publisher.shops.get(scene)].sort((a, b) => a - b),
    'the union across the scene merchants is exactly the publisher list');
});

test('every NPC whose captured menu has a shop row opens it, with the captured shopType (Vũ Khí, Bí Kíp, Chủ Tiệm Tạp Hóa...)', { skip: !present }, () => {
  // These used to be refused because the server only knew seven merchant nicknames.
  const menus = require('../../resolved-data/captured/npc-menus.json').menus;
  const shopNpcs = Object.entries(menus).filter(([, m]) => m.shopType > 0 && (m.funcs || []).some(f => f.kind === 1));
  assert.ok(shopNpcs.length >= 13);
  for (const [id, m] of shopNpcs) {
    const npc = require('../../resolved-data/scene/' + m.scene + '.json').npcs.find(n => n.id === Number(id));
    const { packets, openGoods } = invWithShops({ scene: m.scene, x: npc.x, y: npc.y, copper: 0 });
    openGoods(npc.id);
    const shop = packets.find(p => p.id === 246);
    assert.equal(shop.b[4], m.shopType, npc.name + ' shopType');
  }
  const vuongQuan = require('../../resolved-data/scene/20002.json').npcs.find(n => n.id === 1638);
  const { openGoods } = invWithShops({ scene: 20002, x: vuongQuan.x, y: vuongQuan.y, copper: 0 });
  assert.ok(openGoods(1638).includes(101111), 'Vương Quần (Vũ Khí) sells weapons');
});

test('selling to an NPC follows the client: flag bit 1 sells (even at salePrice 0), no bit 1 is refused with a notice', { skip: !present }, () => {
  const npc = require('../../resolved-data/scene/20001.json').npcs.find(n => n.id === 1030);
  const defs = new Map(createInventory.itemDefinitions.map(d => [d.id, d]));
  const free = [...defs.values()].find(d => (d.flags & 1) && !d.salePrice && d.kind !== 2);
  const priced = [...defs.values()].find(d => (d.flags & 1) && d.salePrice > 0 && d.kind !== 2);
  const locked = [...defs.values()].find(d => d.flags !== undefined && !(d.flags & 1) && d.kind !== 2);
  const role = { scene: 20001, x: npc.x, y: npc.y, copper: 0, inventory: { pages: 1, originalCatalogVersion: 2,
    slots: [{ slot: 100, id: free.id, count: 3 }, { slot: 101, id: priced.id, count: 2, bind: true }, { slot: 102, id: locked.id, count: 1 }] } };
  const { call, packets, openGoods } = invWithShops(role);
  openGoods(1030);
  const sell = (id, slot, n) => { packets.length = 0; call(268, w => w.i32(1030).i32(id).i32(n).i16(slot)); };
  sell(free.id, 100, 3);
  assert.ok(!role.inventory.slots.some(s => s.slot === 100), free.name + ' (salePrice 0) is sold');
  assert.equal(role.copper, 0);
  sell(priced.id, 101, 2);
  // LOCAL sale-price overrides (economy.json, e.g. Đĩnh Sắt) replace the catalog price.
  assert.equal(role.copper, Math.floor(require('../src/gameplay/item-rules.cjs').salePriceOf(priced) * 2 * 0.5), priced.name + ' pays half price (bound)');
  sell(locked.id, 102, 1);
  assert.ok(role.inventory.slots.some(s => s.slot === 102), locked.name + ' (no flag bit 1) stays');
  assert.match(packets.find(p => p.id === 112).b.toString(), /không thể bán/);
});

test('opening a shop sends the S240 defs of its goods first, so the client list shows them (Linh Lộ at Lưu Thủ Nghĩa)', { skip: !present }, () => {
  // The client's shop list skips any row whose definition it does not hold; Linh Lộ (30301) is the
  // Mua Thuốc quest item and is not part of the login defs.
  const npc = require('../../resolved-data/scene/20001.json').npcs.find(n => n.id === 1030);
  const { packets, openGoods } = invWithShops({ scene: 20001, x: npc.x, y: npc.y, copper: 0 });
  assert.ok(openGoods(1030).includes(30301), 'Lưu Thủ Nghĩa sells Linh Lộ');
  const shopAt = packets.findIndex(p => p.id === 246), defs = packets.slice(0, shopAt).filter(p => p.id === 240);
  const { parseDefs } = require('../src/data/item-def-wire.cjs');
  const sent = new Set(defs.flatMap(p => parseDefs(p.b).map(d => d.id)));
  assert.ok(sent.has(30301), 'Linh Lộ definition goes out before the S246 shop list');
});

test('a preset-star/opt weapon bought from a publisher shop arrives with its presets on the instance', { skip: !present }, () => {
  // 101111 Mộc Côn (task-items.json): presetStars [1,1,1], presetOpts, presetInnate 6, a Thợ Rèn weapon at 20001.
  const def = catalogById.get(101111);
  assert.ok(def.presetStars && def.presetOpts, 'the catalog carries the presets');
  const smith = require('../../resolved-data/scene/20001.json').npcs.find(n => n.nickname === 'Thợ Rèn');
  const role = { scene: 20001, x: smith.x, y: smith.y, copper: 1000000 };
  const { call } = invWithShops(role);
  call(266, w => w.i32(smith.id));
  call(267, w => w.i32(smith.id).i32(101111).i32(1));
  const bought = role.inventory.slots.find(s => s.id === 101111 && s.slot >= 100);
  assert.ok(bought, 'the weapon is in the bag');
  assert.deepEqual(bought.stars, def.presetStars.map(s => s | 0), 'preset stars carried onto the instance');
  assert.equal(bought.opts.length, def.presetOpts.length, 'preset opts carried');
  assert.equal(bought.innate, def.presetInnate | 0, 'preset innate carried');
  assert.equal(role.copper, 1000000 - def.buyPrice, 'the publisher buy price was charged');
});

// --- Quest drops -------------------------------------------------------------------------------
test('a listed monster drops its quest item through the ordinary drop pipeline', { skip: !present }, () => {
  const qd = publisher.questDrops.find(q => catalogById.has(q.item));
  assert.ok(qd, 'there is a quest-drop whose item resolves');
  const world = new World({ enter: () => {}, leave: () => {} });
  const packets = [];
  const inventory = createInventory({ send: () => {}, save: () => {}, self: () => {}, sheet: () => {} });
  const drops = createDrops({ send: (ws, id, fn) => { const w = new Writer(); fn(w); packets.push({ id, b: w.bytes() }); },
    world, save: () => {}, notice: () => {}, random: () => 0.99 /* miss every rolled pool */, now: () => 1e6,
    grant: (r, id, n) => inventory.grant(r, id, n), questDrops: [qd] });
  const ws = { ready: true, readyState: 1, role: { id: 1, name: 'P', party: 1, level: 10, scene: qd.sceneId, x: 50, y: 50 } };
  inventory.init(ws.role);
  ws.entity = { id: 1, scene: qd.sceneId, x: 50, y: 50, peer: ws }; world.add(ws.entity);
  const dropped = drops.killed(ws, { id: 999, cfgId: qd.cfgId, exp: 100, x: 50, y: 50, entity: { scene: qd.sceneId } });
  assert.ok(dropped.some(d => d.itemId === qd.item), 'the quest item was dropped on the kill');
  // A monster that is NOT the listed cfgId drops no quest item.
  const none = drops.killed(ws, { id: 998, cfgId: qd.cfgId + 987654, exp: 100, x: 60, y: 60, entity: { scene: qd.sceneId } });
  assert.ok(!none.some(d => d.itemId === qd.item), 'an unlisted monster does not drop it');
});

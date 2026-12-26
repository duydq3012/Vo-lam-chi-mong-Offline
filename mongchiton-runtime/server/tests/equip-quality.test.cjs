// Colour and extra lines of dropped equipment (server/data/equip-quality.json, LOCAL).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const settings = require('../src/config/store.cjs');
const { validate } = require('../src/config/validate.cjs');
const { World } = require('../src/world/world.cjs');
const { Writer } = require('../src/network/codec.cjs');
const createDrops = require('../src/gameplay/drops.cjs');
const createInventory = require('../src/gameplay/inventory.cjs');
const createMail = require('../src/gameplay/mail.cjs');
const equipQuality = require('../src/gameplay/equip-quality.cjs');
const equipUpgrade = require('../src/gameplay/equip-upgrade.cjs');
const { writeRecord } = require('../src/gameplay/economy-wire.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vlcm-equip-quality-'));
settings.init(dir);
test.after(() => {
  if (settings.overridden('equip-quality')) settings.reset('equip-quality');
  fs.rmSync(dir, { recursive: true, force: true });
});

const defs = new Map(createInventory.itemDefinitions.map(d => [d.id, d]));
const FIXED_PURPLE = 103311;
// A dropped piece with no catalog colour and no preset lines (many captured pieces have both).
const rules = require('../data/drop-rules.json');
const plainRows = rules.pools.find(p => p.category === 'equip').items.filter(e => {
  const d = defs.get(e.id);
  return d && equipQuality.rollable(d) && !d.presetOpts?.length && d.position <= 12;
});
// Preferably a row the pool does not flag rare, so the colour alone has to raise the alert.
const plain = plainRows.find(e => e.rare === false) || plainRows[0];
const POOL_RARE = plain.rare === false ? 0 : 1;
const PLAIN = plain.id, PLAIN_DEF = defs.get(PLAIN);
const WHITE_GEAR = PLAIN;
const lcg = seed => () => (seed = (seed * 48271) % 2147483647) / 2147483647;

// Reads one item record (the client's ItemStore reader) starting at `p`.
function record(b, p) {
  const r = { slot: b.readInt16BE(p), id: b.readInt32BE(p + 2), count: b.readInt32BE(p + 6), quality: b[p + 10], flags: b[p + 11], opts: [] };
  p += 17;
  p += 1 + b[p];
  for (let n = b[p++]; n > 0; n--, p += 5) r.opts.push({ type: b[p], val: b.readInt32BE(p + 1) });
  p += 4;
  p += 1 + b[p] * 9;
  return { r, end: p + 3 };
}
function bagRecords(b) {
  const out = [];
  let p = 4;
  for (let n = b.readUInt16BE(2); n > 0; n--) { const { r, end } = record(b, p); out.push(r); p = end; }
  assert.equal(p, b.length, 'S241 body fully consumed');
  return out;
}
function setup({ queue = [] } = {}) {
  const packets = [], world = new World({ enter: () => {}, leave: () => {} });
  const send = (ws, id, fn) => { const w = new Writer(); fn(w); packets.push({ ws, id, b: w.bytes() }); };
  const inventory = createInventory({ send, save: () => {}, self: () => {}, sheet: () => {} });
  const drops = createDrops({ send, world, save: () => {}, notice: () => {}, random: () => (queue.length ? queue.shift() : 0.99),
    grant: (r, id, n, mint) => inventory.grant(r, id, n, false, mint), itemDefs: [PLAIN_DEF] });
  const player = id => {
    const ws = { ready: true, readyState: 1, role: { id, name: 'P' + id, party: PLAIN_DEF.party || 1, level: 10, copper: 0, scene: 20001, x: 80, y: 20 } };
    inventory.init(ws.role);
    ws.entity = { id, scene: 20001, x: 80, y: 20, peer: ws };
    world.add(ws.entity);
    return ws;
  };
  const kill = ws => drops.killed(ws, { id: 1, cfgId: 1000, level: plain.minLevel, exp: 1, x: 80, y: 20, entity: { scene: 20001 } });
  return { packets, inventory, drops, player, kill };
}
// Only the equipment pool has a known item: hit, pick, count, no money, then the colour draw.
const equipKill = colourDraw => [0, 0, 0, 0.99, colourDraw];

test('a seeded roll follows the configured weights for normal monsters and bosses', () => {
  const d = PLAIN_DEF;
  assert.ok(equipQuality.rollable(d));
  for (const boss of [false, true]) {
    const random = lcg(boss ? 11 : 7), seen = { 1: 0, 2: 0, 3: 0, 4: 0 }, N = 100000;
    for (let i = 0; i < N; i++) {
      const { quality, state } = equipQuality.roll(d, { boss, random });
      seen[quality]++;
      assert.equal(state.opts?.length || 0, equipQuality.linesFor(quality));
    }
    const w = boss ? equipQuality.config.boss : equipQuality.config.normal;
    for (const [q, name] of [[1, 'white'], [2, 'blue'], [3, 'green'], [4, 'purple']])
      assert.ok(Math.abs(seen[q] / N * 100 - w[name]) < 1, `${boss ? 'boss' : 'normal'} ${name}: ${seen[q]}`);
  }
});

test('the ground label, the bag record and the combat stats keep the rolled colour and lines', () => {
  for (const [draw, quality, lines, rare] of [[0.1, 2, 2, POOL_RARE], [0.05, 3, 4, 1], [0, 4, 6, 1]]) {
    const h = setup({ queue: equipKill(draw) }), ws = h.player(1);
    const [item] = h.kill(ws);
    assert.equal(item.quality, quality);
    const s250 = h.packets.find(p => p.id === 250).b;
    assert.equal(s250[2 + 17], quality, 'S250 quality byte');
    assert.equal(s250.at(-1), rare, 'rare-drop flag');
    assert.equal(h.drops.pickup(ws, item.id), null);
    h.packets.length = 0;
    h.inventory.snapshot(ws);
    const got = bagRecords(h.packets.find(p => p.id === 241).b).find(r => r.id === item.itemId);
    assert.equal(got.quality, quality, 'S241 quality byte');
    assert.equal(got.opts.length, lines);
    const worn = ws.role.inventory.slots.find(it => it.id === item.itemId);
    worn.slot = defs.get(item.itemId).position;
    const stats = equipUpgrade.bonuses(ws.role);
    for (const o of worn.opts) assert.ok(stats[equipUpgrade.TYPE_STAT[o.type]] >= o.val, `line ${o.type} counts in combat`);
  }
});

test('catalog-coloured equipment is not rolled and keeps its colour', () => {
  assert.equal(equipQuality.roll(defs.get(FIXED_PURPLE), { random: () => 0 }), null);
  const h = setup(), ws = h.player(1);
  assert.ok(h.inventory.grant(ws.role, FIXED_PURPLE, 1, false, d => equipQuality.roll(d)?.state));
  const it = ws.role.inventory.slots.find(v => v.id === FIXED_PURPLE);
  assert.equal(it.quality, undefined);
  assert.deepEqual(it.opts, createInventory.presetTail(defs.get(FIXED_PURPLE)).opts, 'only its own preset lines');
  assert.equal(createInventory.qualityOf(it), 4);
});

test('a grant without a roll stays white, and sorting keeps each rolled piece apart', () => {
  const h = setup(), ws = h.player(1), r = ws.role;
  h.inventory.grant(r, WHITE_GEAR, 1, false);
  h.inventory.grant(r, WHITE_GEAR, 2, false, () => ({ quality: 2, opts: [{ type: 1, val: 5 }] }));
  h.inventory.handle(ws, 264, Buffer.alloc(0));
  const mine = r.inventory.slots.filter(it => it.id === WHITE_GEAR);
  assert.deepEqual(mine.map(it => [it.count, it.quality || 0]).sort((a, b) => a[1] - b[1]), [[1, 0], [1, 2], [1, 2]]);
});

test('trade, stall and mail move a piece with its colour and lines', () => {
  const h = setup(), a = h.player(1), b = h.player(2);
  const state = { quality: 3, opts: [{ type: 2, val: 40 }] };
  h.inventory.grant(a.role, WHITE_GEAR, 1, false, () => state);
  const slot = a.role.inventory.slots.find(it => it.id === WHITE_GEAR).slot;
  // Trade and stall both move instances with take()/receive() and draw them with writeRecord.
  const [moved] = h.inventory.take(a.role, [{ slot, id: WHITE_GEAR, count: 1 }]);
  const w = new Writer(); writeRecord(w, moved);
  assert.deepEqual([record(w.bytes(), 0).r.quality, record(w.bytes(), 0).r.opts], [3, state.opts]);
  const mail = createMail({ send: (ws, id, fn) => { const out = new Writer(); fn(out); h.packets.push({ ws, id, b: out.bytes() }); },
    clients: new Set([b]), roles: () => [b.role], save: () => {}, inventory: h.inventory });
  const id = mail.deliver(b.role, { title: 'Thư', items: [moved] });
  const body = new Writer(); body.i32(id);
  mail.handle(b, 2401, body.bytes());
  assert.ok(h.packets.some(p => p.id === 2422));
  mail.handle(b, 2402, body.bytes());
  const got = b.role.inventory.slots.find(it => it.id === WHITE_GEAR);
  assert.deepEqual([got.quality, got.opts], [3, state.opts]);
});

test('a system mail grant of a catalog purple piece arrives bound with its preset stars and lines', () => {
  const h = setup(), b = h.player(2), d = defs.get(FIXED_PURPLE);
  const mail = createMail({ send: (ws, id, fn) => { const out = new Writer(); fn(out); h.packets.push({ ws, id, b: out.bytes() }); },
    clients: new Set([b]), roles: () => [b.role], save: () => {}, inventory: h.inventory });
  const id = mail.deliver(b.role, { title: 'Quà tân thủ', items: [{ id: FIXED_PURPLE, count: 1, bind: true }] });
  const body = new Writer(); body.i32(id);
  mail.handle(b, 2402, body.bytes());
  const got = b.role.inventory.slots.find(it => it.id === FIXED_PURPLE);
  assert.equal(got.bind, true);
  assert.deepEqual(got.opts, d.presetOpts);
  assert.deepEqual(got.stars, d.presetStars);
});

test('an admin edit of the weights and line counts applies to the next roll', () => {
  const v = settings.defaults('equip-quality');
  v.normal = { white: 0, blue: 0, green: 0, purple: 1 };
  v.lines.purple = 3;
  const items = new Map(defs);
  assert.deepEqual(validate('equip-quality', v, settings.defaults('equip-quality'), { items }).errors, []);
  settings.set('equip-quality', v, 'test');
  const got = equipQuality.roll(PLAIN_DEF, { random: lcg(3) });
  assert.deepEqual([got.quality, got.state.opts.length], [4, 3]);
  settings.reset('equip-quality', 'test');
  v.normal = { white: 0, blue: 0, green: 0, purple: 0 };
  v.lines.blue = 9;
  const { errors } = validate('equip-quality', v, settings.defaults('equip-quality'), { items });
  assert.ok(errors.some(e => e.startsWith('normal:')) && errors.some(e => e.startsWith('lines.blue')));
});

test('the drop simulator reports equipment colours and sample attributes', async () => {
  const admin = require('../src/admin/http.cjs')({ local: true, roles: () => [], scenes: new Map(), save() {}, flush() {}, log() {} });
  const bytes = Buffer.from(JSON.stringify({ level: 40, kills: 5000, boss: true, party: 1 }));
  const req = { method: 'POST', headers: { host: 'localhost:3100', 'x-vlcm-admin': '1' }, async *[Symbol.asyncIterator]() { yield bytes; } };
  let text = '';
  await admin.handle(req, { writeHead() {}, end(b) { text = String(b); } }, '/admin-api/config/drop-rules/simulate', '127.0.0.1');
  const { result } = JSON.parse(text);
  assert.ok(result.equips > 0);
  assert.equal(result.colours.reduce((n, c) => n + c.count, 0), result.equips);
  assert.deepEqual(result.colours.map(c => c.name), ['Trắng', 'Lam', 'Lục', 'Tím']);
  assert.ok(result.samples.length > 0 && result.samples.length <= 20);
  for (const s of result.samples) {
    const d = defs.get(s.id);
    if (!equipQuality.rollable(d)) continue;
    const rolled = s.quality > equipQuality.floorOf(d) ? equipQuality.linesFor(s.quality) : 0;
    assert.equal(s.lines.length, Math.min(8, (d.presetOpts?.length || 0) + rolled), s.name);
    assert.ok(s.lines.every(l => l.label && l.value > 0));
  }
});

test('a catalog colour is the floor: low-level gear still rolls up, never below, at the admin rates', () => {
  const blue = [...defs.values()].find(d => d.kind === 2 && equipQuality.catalogColour(d) === 2 && d.position <= 12);
  const green = [...defs.values()].find(d => d.kind === 2 && equipQuality.catalogColour(d) === 3 && d.position <= 12);
  for (const [d, floor] of [[blue, 2], [green, 3]]) {
    assert.ok(equipQuality.rollable(d), d.name);
    const random = lcg(11), seen = { 2: 0, 3: 0, 4: 0 };
    for (let i = 0; i < 20000; i++) {
      const { quality, state } = equipQuality.roll(d, { boss: true, random });
      assert.ok(quality >= floor, d.name);
      seen[quality]++;
      if (quality === floor) assert.deepEqual(state, {});
      else assert.equal(state.opts.length, equipQuality.linesFor(quality));
    }
    // Boss weights 30/40/22/8: purple keeps its 8 % whatever the floor.
    assert.ok(Math.abs(seen[4] / 20000 - 0.08) < 0.01, `${d.name} purple ${seen[4]}`);
  }
  assert.equal(equipQuality.roll(defs.get(FIXED_PURPLE), { random: () => 0 }), null);
});
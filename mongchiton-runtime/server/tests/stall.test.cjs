const { test } = require('node:test'), assert = require('node:assert/strict');
const { Writer } = require('../src/network/codec.cjs');
const createStall = require('../src/gameplay/stall.cjs');
const createMail = require('../src/gameplay/mail.cjs');
const createInventory = require('../src/gameplay/inventory.cjs');
const { C, S, KIND, LISTING_MS } = createStall;

const body = fn => { const w = new Writer(); fn?.(w); return w.bytes(); };
const POTION = 900001, SWORD = 900101;
function role(id, name, slots = []) {
  return { id, name, level: 20, copper: 1000, wallet: { gold: 100, locked: 0 },
    inventory: { pages: 1, slots, cooldown: 0, originalCatalogVersion: 2 } };
}
function harness(roles, online = []) {
  const packets = [], clients = new Set(online), clock = { t: Date.parse('2026-12-01T00:00:00Z') };
  let saves = 0;
  const send = (p, id, fn) => packets.push({ p, id, b: body(fn) });
  const save = () => { saves++; }, now = () => clock.t;
  const inventory = createInventory({ send, save });
  const mail = createMail({ send, clients, roles: () => roles, save, inventory, now });
  const api = createStall({ send, clients, roles: () => roles, save, inventory, mail, now });
  const last = (id, who) => [...packets].reverse().find(x => x.id === id && (!who || x.p === who));
  return { api, mail, packets, clients, clock, last, saves: () => saves };
}
function read(b) {
  let p = 0;
  const take = n => { const at = p; p += n; return at; };
  return { u8: () => b.readUInt8(take(1)), u16: () => b.readUInt16BE(take(2)), i16: () => b.readInt16BE(take(2)),
    i32: () => b.readInt32BE(take(4)), u32: () => b.readUInt32BE(take(4)),
    str: () => { const n = b.readUInt16BE(take(2)), at = take(n); return b.toString('utf8', at, at + n); }, left: () => b.length - p };
}
// Rows as the client's `p()` reader in chunk-BIDSEZE7 sees them.
function rows(r) {
  const out = [];
  for (let n = r.u8(); n > 0; n--) {
    const item = { slot: r.i16(), id: r.i32(), count: r.i32() };
    r.u8(); item.bind = r.u8(); r.i32(); r.u8(); r.u8(); r.u8(); r.i32(); r.u8(); r.u8(); r.u8(); r.u8();
    out.push({ item, copper: r.i32(), gold: r.i32(), lot: r.u32() });
  }
  return out;
}
const mine = (h, ws) => { const r = read(h.last(S.Mine, ws).b); const name = r.str(), list = rows(r); return { name, rows: list, open: r.u8() }; };
const buy = (h, ws, owner, row, patch = {}) => h.api.handle(ws, C.Buy, body(w => {
  const x = { ...row.item, ...row, ...patch };
  w.i32(owner).i16(x.slot).u32(x.lot).i32(x.id).i32(x.copper).i32(x.gold).i32(x.count);
}));
const noticeOf = (h, ws) => h.last(112, ws).b.toString('utf8', 3);

test('listing escrows the stack; the market lists, searches and shows the stall', () => {
  const seller = role(1, 'Lão Bán', [{ slot: 100, id: POTION, count: 20 }, { slot: 101, id: SWORD, count: 1, bind: true }]);
  const buyer = role(2, 'Khách');
  const s = { ready: true, role: seller }, b = { ready: true, role: buyer };
  const h = harness([seller, buyer], [s, b]);
  h.api.handle(s, C.Name, body(w => w.str('  Tiệm Thuốc Của Lão Bán Rất Dài  ')));
  h.api.handle(s, C.List, body(w => w.i16(100).i32(500).i32(0)));
  h.api.handle(s, C.List, body(w => w.i16(101).i32(5).i32(0)));
  assert.match(noticeOf(h, s), /khóa/);
  h.api.handle(s, C.List, body(w => w.i16(102).i32(0).i32(0)));
  assert.match(noticeOf(h, s), /không được là 0/);
  const m = mine(h, s);
  assert.equal([...m.name].length, 18);
  assert.equal(m.open, 10);
  assert.deepEqual(m.rows.map(r => [r.item.id, r.item.count, r.copper, r.gold]), [[POTION, 20, 500, 0]]);
  assert.equal(seller.inventory.slots.some(it => it.id === POTION), false, 'the stack left the bag');

  for (const [kind, key, n] of [[KIND.None, '', 1], [KIND.Seller, 'lão', 1], [KIND.Item, 'kim sang', 1], [KIND.Item, 'kiếm', 0], [KIND.Soul, 'ngựa', 0]]) {
    h.api.handle(b, C.Market, body(w => w.i16(1).u8(kind).str(key)));
    const r = read(h.last(S.Market, b).b);
    assert.deepEqual([r.i16(), r.i16()], [1, 1]);
    const count = r.u8();
    assert.equal(count, n, `${kind}:${key}`);
    if (n) { assert.equal(r.i32(), 1); assert.equal(r.str(), 'Lão Bán'); r.i32(); r.str(); assert.equal(r.u8(), 1); assert.equal(r.u8(), 0); }
    assert.equal(r.i16(), n);
  }
  h.api.handle(b, C.View, body(w => w.i32(1)));
  const v = read(h.last(S.View, b).b);
  assert.equal(v.i32(), 1); assert.equal(v.str(), 'Lão Bán'); assert.equal(v.u16(), 20); v.str();
  const shown = rows(v);
  assert.equal(shown[0].item.bind, 0);
  assert.equal(v.left(), 0);
  // Viewing a stall whose owner is not the first role in the roster (the owner id is read once).
  h.api.handle(s, C.View, body(w => w.i32(2)));
  assert.equal(read(h.last(S.View, s).b).i32(), 2);
  h.api.handle(s, C.View, body(w => w.i32(99)));
  assert.match(noticeOf(h, s), /Không tìm thấy gian hàng/);
});

test('buying is atomic, pays an offline seller, and the same lot cannot be bought twice', () => {
  const seller = role(1, 'Lão Bán', [{ slot: 100, id: SWORD, count: 1, dur: 4 }]);
  const buyer = role(2, 'Khách'), other = role(3, 'Kẻ Chậm');
  const s = { ready: true, role: seller }, b = { ready: true, role: buyer }, o = { ready: true, role: other };
  const h = harness([seller, buyer, other], [s, b, o]);
  h.api.handle(s, C.List, body(w => w.i16(100).i32(300).i32(10)));
  const row = mine(h, s).rows[0];
  h.clients.delete(s);                        // seller logs off
  // Stale price or id: refused.
  buy(h, b, 1, row, { copper: 299 });
  assert.match(noticeOf(h, b), /đã thay đổi/);
  buy(h, b, 1, row, { id: POTION });
  buy(h, s, 1, row);
  assert.match(noticeOf(h, s), /chính mình/);
  const saves = h.saves();
  buy(h, b, 1, row);
  assert.equal(h.saves(), saves + 2, 'the purchase and the sale-notice mail');
  assert.equal(buyer.copper, 700); assert.equal(buyer.wallet.gold, 90);
  assert.equal(seller.copper, 1285, 'the price minus the 5% stall tax'); assert.equal(seller.wallet.gold, 110);
  assert.equal(buyer.inventory.slots.filter(it => it.id === SWORD && it.dur === 4).length, 1);
  assert.equal(h.api.state(seller).rows.length, 0);
  assert.equal(h.api.state(seller).log[0].buyer, 'Khách');
  assert.equal(h.mail.box(seller).list.length, 1, 'the offline seller is told by mail');
  // Again, from the same buyer and from another: nothing more changes hands.
  buy(h, b, 1, row); buy(h, o, 1, row);
  assert.equal(buyer.copper, 700); assert.equal(other.copper, 1000); assert.equal(seller.copper, 1285);
  assert.equal(buyer.inventory.slots.filter(it => it.id === SWORD).length, 1);
  assert.equal(other.inventory.slots.length, 0);
  // Taking it back after the sale does nothing either.
  h.clients.add(s);
  h.api.handle(s, C.Remove, body(w => w.i16(row.item.slot)));
  assert.equal(seller.inventory.slots.length, 0);
  // At login the seller sees the sale in the stall log.
  h.api.login(s);
  const sold = read(h.last(S.Sold, s).b);
  sold.u8(); sold.u8(); sold.u8();
  assert.equal(sold.str(), 'Khách'); sold.str(); assert.equal(sold.i32(), 300); assert.equal(sold.i32(), 10);
});

test('an online seller is paid live; poor or full-bagged buyers are refused without loss', () => {
  const seller = role(1, 'Lão Bán', [{ slot: 100, id: SWORD, count: 1 }]);
  const full = Array.from({ length: 30 }, (_, i) => ({ slot: 100 + i, id: SWORD, count: 1 }));
  const poor = role(2, 'Nghèo'), stuffed = role(3, 'Đầy Túi', full), rich = role(4, 'Giàu');
  poor.copper = 10;
  const s = { ready: true, role: seller }, p = { ready: true, role: poor }, f = { ready: true, role: stuffed }, r = { ready: true, role: rich };
  const h = harness([seller, poor, stuffed, rich], [s, p, f, r]);
  h.api.handle(s, C.List, body(w => w.i16(100).i32(100).i32(0)));
  const row = mine(h, s).rows[0];
  buy(h, p, 1, row);
  assert.match(noticeOf(h, p), /Không đủ đồng/);
  buy(h, f, 1, row);
  assert.match(noticeOf(h, f), /không đủ chỗ/);
  assert.equal(stuffed.copper, 1000);
  assert.equal(h.api.state(seller).rows.length, 1);
  buy(h, r, 1, row);
  assert.equal(seller.copper, 1095);
  assert.ok(h.last(S.Sold, s), 'the seller sees the sale as it happens');
  assert.equal(h.mail.box(seller).list.length, 0);
});

test('taking stock back returns it to the bag; a full stall refuses more', () => {
  const slots = Array.from({ length: 11 }, (_, i) => ({ slot: 100 + i, id: SWORD, count: 1 }));
  const seller = role(1, 'Lão Bán', slots), s = { ready: true, role: seller };
  const h = harness([seller], [s]);
  for (let i = 0; i < 11; i++) h.api.handle(s, C.List, body(w => w.i16(100 + i).i32(1).i32(0)));
  assert.match(noticeOf(h, s), /giới hạn 10/);
  assert.equal(h.api.state(seller).rows.length, 10);
  assert.equal(seller.inventory.slots.length, 1);
  const row = mine(h, s).rows[3];
  h.api.handle(s, C.Remove, body(w => w.i16(row.item.slot)));
  h.api.handle(s, C.Remove, body(w => w.i16(row.item.slot)));
  assert.equal(seller.inventory.slots.length, 2, 'removed once, not twice');
  assert.equal(h.api.state(seller).rows.length, 9);
});

test('expired stock goes home by mail, once', () => {
  const seller = role(1, 'Lão Bán', [{ slot: 100, id: POTION, count: 7 }]), s = { ready: true, role: seller };
  const h = harness([seller], []);
  h.api.handle(s, C.List, body(w => w.i16(100).i32(5).i32(0)));
  h.clock.t += LISTING_MS - 1000;
  h.api.sweep(true);
  assert.equal(h.api.state(seller).rows.length, 1);
  h.clock.t += 2000;
  h.api.sweep(true); h.api.sweep(true);
  assert.equal(h.api.state(seller).rows.length, 0);
  const box = h.mail.box(seller).list;
  assert.equal(box.length, 1);
  assert.deepEqual(box[0].items.map(it => [it.id, it.count]), [[POTION, 7]]);
  // Claim it back.
  const ws = { ready: true, role: seller };
  h.mail.handle(ws, createMail.C.Claim, body(w => w.i32(box[0].id)));
  assert.equal(seller.inventory.slots.reduce((n, it) => n + (it.id === POTION ? it.count : 0), 0), 7);
});

// The ids an S240 body defines: each record is walked with the client's reader order.
function definedIds(b) {
  const r = read(b), ids = [];
  for (let n = r.u16(); n > 0; n--) {
    ids.push(r.i32()); r.u8(); r.u16(); r.str(); r.u8(); r.i32();
    const skip = bytes => { for (let i = 0; i < bytes; i++) r.u8(); };
    skip(4 * 8 + 2 * 4 + 2 * 8 + 5 * 4 + 1 + 4 * 4 + 1 + 4 + 2 + 4 + 7 * 4);
  }
  assert.equal(r.left(), 0);
  return ids;
}

test('stall rows are preceded by their item definitions, for the seller after a relog and for a viewer', () => {
  const PUBLISHER = 101121;   // outside the login catalog
  const seller = role(1, 'Lão Bán', [{ slot: 100, id: PUBLISHER, count: 1 }]), buyer = role(2, 'Khách');
  const s = { ready: true, role: seller }, b = { ready: true, role: buyer };
  const h = harness([seller, buyer], [s, b]);
  h.api.handle(s, C.List, body(w => w.i16(100).i32(500).i32(0)));
  assert.equal(h.api.state(seller).rows.length, 1);

  const check = (ws, id, act) => {
    h.packets.length = 0;
    act();
    const at = h.packets.findIndex(p => p.p === ws && p.id === id);
    assert.ok(at >= 0, `S${id} sent`);
    const defs = h.packets.slice(0, at).filter(p => p.p === ws && p.id === 240).flatMap(p => definedIds(p.b));
    assert.ok(defs.includes(PUBLISHER), `S240 before S${id}`);
  };
  const relog = { ready: true, role: seller };
  check(relog, S.Mine, () => h.api.login(relog));
  check(b, S.View, () => h.api.handle(b, C.View, body(w => w.i32(1))));
});

test('malformed stall bodies close the socket', () => {
  const seller = role(1, 'Lão Bán'), s = { ready: true, role: seller };
  const h = harness([seller], [s]);
  assert.throws(() => h.api.handle(s, C.List, Buffer.alloc(9)));
  assert.throws(() => h.api.handle(s, C.Buy, Buffer.alloc(25)));
  assert.throws(() => h.api.handle(s, C.Market, Buffer.alloc(3)));
  assert.equal(h.api.handle(s, 2126, Buffer.alloc(0)), false);
});

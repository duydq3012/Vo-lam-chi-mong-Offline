// Sóc Báu (twitchgift), build 7c1bebf98598. S1300 is decoded with a copy of the client readers H / bt
// (chunk-I7TJOWW2.js) to prove the wire layout.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Writer, validate } = require('../src/network/codec.cjs');
const makeSquirrel = require('../src/gameplay/squirrel.cjs');
const data = require('../data/squirrel.json');
const { itemDefinitions } = require('../src/gameplay/inventory.cjs');

// Minimal reader with the client's `bad` semantics (reading past the end).
function reader(buf) {
  let o = 0; const r = { bad: false };
  const take = (n) => { if (o + n > buf.length) { r.bad = true; return 0; } const p = o; o += n; return p; };
  r.u8 = () => { const p = take(1); return r.bad ? 0 : buf[p]; };
  r.i16 = () => { const p = take(2); return r.bad ? 0 : buf.readInt16BE(p); };
  r.i32 = () => { const p = take(4); return r.bad ? 0 : buf.readInt32BE(p); };
  r.left = () => buf.length - o;
  return r;
}
function H(z) {
  const J = { id: z.i32(), pos: z.i32(), quality: z.u8(), count: z.i16(), hot: z.u8() === 1, stars: z.u8(), opts: [] };
  for (let Q = z.u8(); Q > 0 && !z.bad; Q--) J.opts.push({ type: z.u8(), val: z.i32() });
  J.bind = z.u8() === 1;
  return J;
}
function bt(z) {
  const J = z.u8(), Q = z.u8(), Z = [];
  for (let n = z.u8(); n > 0 && !z.bad; n--) Z.push(H(z));
  const a0 = H(z), a1 = z.i32();
  return { panel: J, unclaimed: Q === 1, resume: Q === 2, awards: Z, hit: a0, result: a0.pos > 0 ? Z.findIndex((a) => a.pos === a0.pos) + 1 : 0, box: a1 };
}

function setup({ grantOk = true, thong = { 3100: 2 }, clock = { t: Date.UTC(2026, 0, 1, 5) } } = {}) {
  const sent = [];
  const send = (ws, id, fn) => { const w = new Writer(); fn(w); sent.push({ id, body: w.bytes(), at: sent.length }); };
  const defsCalls = [];
  const defs = (ws, ids) => defsCalls.push({ ids: [...ids], before: sent.length });
  const granted = [];
  let ok = grantOk;
  const grant = (r, id, n) => { if (ok) granted.push({ id, n }); return ok; };
  const sq = makeSquirrel({ send, save: () => {}, grant, defs, now: () => clock.t, onChange: () => {} });
  const slots = Object.entries(thong).map(([id, count], i) => ({ slot: 100 + i, id: Number(id), count }));
  const ws = { ready: true, role: { id: 9, inventory: { slots } } };
  const i32 = (n) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
  const left = (id) => ws.role.inventory.slots.filter((it) => it.id === id).reduce((a, it) => a + it.count, 0);
  return { sq, ws, sent, granted, defsCalls, clock, setGrant: (v) => { ok = v; }, i32, left, ids: (id) => sent.filter((p) => p.id === id), last: (id) => sent.filter((p) => p.id === id).at(-1) };
}

test('reward data: every pool has >=16 distinct catalog ids and rare mounts stay rare', () => {
  const known = new Set(itemDefinitions.map((d) => d.id));
  for (const box of [3011, 3012, 3013, 3014, 3015, 3100, 3200, 3300]) {
    const pool = data.boxes[box];
    assert.ok(new Set(pool.map((e) => e.itemId + ':' + e.count)).size >= 16);
    for (const e of pool) assert.ok(known.has(e.itemId), `${box}:${e.itemId} in catalog`);
    const total = pool.reduce((s, e) => s + e.weight, 0);
    for (const id of [12342, 12441, 12442]) {
      const e = pool.find((x) => x.itemId === id);
      if (e) assert.ok(e.weight / total <= 0.02);
    }
  }
  const warn = console.warn; console.warn = () => {};
  try { assert.equal(makeSquirrel.loadPools(new Set([1216]))[3100].length, 1, 'unknown ids are skipped'); } finally { console.warn = warn; }
});

test('codec validates the fixed C body sizes', () => {
  const sizes = { 1108: 4, 1109: 4, 1110: 5, 1111: 4, 1112: 0, 1113: 0, 1114: 0, 1115: 6, 1116: 4, 1117: 11, 1118: 11, 1119: 7 };
  for (const [id, n] of Object.entries(sizes)) {
    assert.doesNotThrow(() => validate(Number(id), Buffer.alloc(n)), `${id} ok`);
    assert.throws(() => validate(Number(id), Buffer.alloc(n + 1)), /length/, `${id} bad`);
  }
});

test('open without Thông: notice, no state, no S1300', () => {
  const s = setup({ thong: {} });
  s.sq.handle(s.ws, 1108, s.i32(3100));
  assert.equal(s.ids(1300).length, 0);
  assert.equal(s.ids(112).length, 1);
  assert.ok(!s.ws.role.squirrel?.pending);
});

test('open spends one Thông, S1300 decodes with the client readers; second open resumes for free', () => {
  const s = setup();
  s.sq.handle(s.ws, 1108, s.i32(3100));
  assert.equal(s.left(3100), 1);
  const p = s.last(1300).body, z = reader(p);
  const d = bt(z);
  assert.equal(z.bad, false); assert.equal(z.left(), 0);
  assert.equal(d.awards.length, 16);
  assert.equal(d.box, 3100); assert.equal(d.resume, false);
  assert.deepEqual(d.awards.map((a) => a.pos).sort((a, b) => a - b), Array.from({ length: 16 }, (_, i) => i + 1));
  assert.ok(d.result >= 1 && d.result <= 16, 'hit matches one award pos');
  assert.equal(d.awards[d.result - 1].id, d.hit.id);

  s.sq.handle(s.ws, 1108, s.i32(3100));
  assert.equal(s.left(3100), 1, 'no extra charge');
  const d2 = bt(reader(s.last(1300).body));
  assert.equal(d2.resume, true);
  assert.equal(d2.hit.pos, d.hit.pos);
});

test('receive grants the hit, clears state, sends only S1303 so the panel resets for the next exchange', () => {
  const s = setup();
  s.sq.handle(s.ws, 1108, s.i32(3100));
  const d = bt(reader(s.last(1300).body));
  s.sq.handle(s.ws, 1110, Buffer.concat([s.i32(3100), Buffer.from([0])]));
  assert.deepEqual(s.granted, [{ id: d.hit.id, n: d.hit.count }]);
  assert.equal(s.ws.role.squirrel.pending, null);
  // S1302 must not follow a receive: its clear() resets the client's `sent` flag and onNext() would then
  // leave the old board on screen (the player had to reopen the panel to exchange again).
  assert.equal(s.ids(1302).length, 0);
  assert.equal(s.last(1303).body.readInt32BE(0), 3100);
  // second receive is a no-op
  s.sq.handle(s.ws, 1110, Buffer.concat([s.i32(3100), Buffer.from([0])]));
  assert.equal(s.granted.length, 1);
});

test('receive with a full bag keeps the pending prize', () => {
  const s = setup({ grantOk: false });
  s.sq.handle(s.ws, 1108, s.i32(3100));
  s.sq.handle(s.ws, 1110, Buffer.concat([s.i32(3100), Buffer.from([0])]));
  assert.ok(s.ws.role.squirrel.pending);
  assert.equal(s.ids(1302).length, 0);
  assert.ok(s.ids(112).length >= 1);
});

test('check / login push S1306 only when pending', () => {
  const s = setup();
  s.sq.handle(s.ws, 1112, Buffer.alloc(0));
  s.sq.login(s.ws);
  assert.equal(s.ids(1306).length, 0);
  s.sq.handle(s.ws, 1108, s.i32(3100));
  s.sq.handle(s.ws, 1112, Buffer.alloc(0));
  s.sq.login(s.ws);
  assert.equal(s.ids(1306).length, 2);
  assert.equal(s.last(1306).body.readInt32BE(0), 3100);
});

test('friend replies empty; misc packets are consumed silently; bad length throws', () => {
  const s = setup();
  s.sq.handle(s.ws, 1113, Buffer.alloc(0));
  assert.deepEqual([...s.last(1304).body], [0, 0, 0, 0, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const before = s.sent.length;
  for (const [id, n] of [[1109, 4], [1111, 4], [1115, 6], [1116, 4], [1117, 11], [1118, 11], [1119, 7]]) {
    assert.equal(s.sq.handle(s.ws, id, Buffer.alloc(n)), true);
  }
  assert.equal(s.sent.length, before);
  assert.throws(() => s.sq.handle(s.ws, 1108, Buffer.alloc(3)), /length/);
  assert.equal(s.sq.handle(s.ws, 999, Buffer.alloc(0)), false);
});

test('use opens the panel (S1308) without consuming Thông', () => {
  const s = setup();
  assert.equal(s.sq.use(s.ws, { id: 3200 }), true);
  assert.equal(s.last(1308).body.readInt32BE(0), 3200);
  assert.equal(s.left(3100), 2);
  assert.equal(s.sq.use(s.ws, { id: 1 }), false);
});

test('rare mount item is rarely the hit (statistical sanity)', () => {
  const s = setup({ thong: { 3100: 400 } });
  let rare = 0;
  for (let i = 0; i < 400; i++) {
    s.sq.handle(s.ws, 1108, s.i32(3100));
    if (s.ws.role.squirrel.pending.awards.find((a) => a.pos === s.ws.role.squirrel.pending.hit).itemId === 12342) rare++;
    s.ws.role.squirrel.pending = null;
  }
  assert.ok(rare < 20, `rare hits ${rare}/400`);
});

// Copy of the client's S1304 reader `mt` (chunk-I7TJOWW2.js).
function mt(z) {
  const J = { points: z.i32(), awards: [] };
  for (let Q = z.u8(); Q > 0 && !z.bad; Q--) J.awards.push(z.i16());
  return J;
}
const friend = (s) => { const z = reader(s.last(1304).body); const r = mt(z); assert.equal(z.bad, false); assert.equal(z.left(), 0); return r; };
const open = (s, box) => s.sq.handle(s.ws, 1108, s.i32(box));
const finish = (s) => { s.sq.handle(s.ws, 1110, Buffer.concat([s.i32(s.ws.role.squirrel.pending.box), Buffer.from([0])])); };

test('defs hook receives every award id (and the box) before S1300', () => {
  const s = setup();
  open(s, 3100);
  const awards = bt(reader(s.last(1300).body)).awards.map((a) => a.id);
  const call = s.defsCalls.find((c) => awards.every((id) => c.ids.includes(id)) && c.ids.includes(3100));
  assert.ok(call, 'defs called with all award ids');
  assert.ok(call.before <= s.last(1300).at, 'before S1300');
  s.sq.use(s.ws, { id: 3011 });
  assert.ok(s.defsCalls.at(-1).ids.includes(3011));
});

test('friendship accrues +1/+2/+3 per colour, caps, and is decoded by the client reader', () => {
  const s = setup({ thong: { 3100: 5, 3200: 5, 3300: 5 } });
  open(s, 3100); finish(s); assert.equal(friend(s).points, 1);
  open(s, 3200); finish(s); assert.equal(friend(s).points, 3);
  open(s, 3300); finish(s);
  const f = friend(s);
  assert.equal(f.points, 6); assert.deepEqual(f.awards, [0, 0, 0, 0, 0]);
  s.ws.role.squirrel.friend.points = 1499;
  open(s, 3300); finish(s);
  assert.equal(friend(s).points, 1500);
});

test('resume does not add friendship points again', () => {
  const s = setup();
  open(s, 3100); open(s, 3100);
  assert.equal(s.ws.role.squirrel.friend.points, 1);
});

test('daily reset at 24:00 UTC+7', () => {
  const s = setup();
  s.clock.t = Date.UTC(2026, 0, 1, 16); // 23:00 UTC+7
  open(s, 3100); finish(s);
  assert.equal(s.ws.role.squirrel.friend.points, 1);
  s.clock.t = Date.UTC(2026, 0, 1, 17, 1); // 00:01 next day UTC+7
  s.sq.handle(s.ws, 1113, Buffer.alloc(0));
  assert.equal(friend(s).points, 0);
});

test('claim grants each reached gold nut once per day', () => {
  const s = setup();
  s.sq.handle(s.ws, 1113, Buffer.alloc(0)); // init
  s.ws.role.squirrel.friend.points = 650;
  s.sq.handle(s.ws, 1113, Buffer.alloc(0));
  assert.deepEqual(friend(s).awards, [1, 1, 1, 0, 0]);
  s.sq.handle(s.ws, 1114, Buffer.alloc(0));
  assert.deepEqual(s.granted, [{ id: 3011, n: 1 }, { id: 3012, n: 1 }, { id: 3013, n: 1 }]);
  assert.deepEqual(friend(s).awards, [0, 0, 0, 0, 0]);
  s.sq.handle(s.ws, 1114, Buffer.alloc(0));
  assert.equal(s.granted.length, 3, 'no second claim');
});

test('claim with a full bag keeps nuts unclaimed', () => {
  const s = setup({ grantOk: false });
  s.sq.handle(s.ws, 1113, Buffer.alloc(0));
  s.ws.role.squirrel.friend.points = 100;
  s.sq.handle(s.ws, 1114, Buffer.alloc(0));
  assert.deepEqual(friend(s).awards, [1, 0, 0, 0, 0]);
  assert.ok(s.ids(112).length >= 1);
  s.setGrant(true);
  s.sq.handle(s.ws, 1114, Buffer.alloc(0));
  assert.deepEqual(s.granted, [{ id: 3011, n: 1 }]);
});

test('gold nut: item use opens S1305, open spends the nut with no friendship, receive grants', () => {
  const s = setup({ thong: { 3013: 1 } });
  assert.equal(s.sq.use(s.ws, { id: 3013 }), true);
  assert.equal(s.last(1305).body.readInt32BE(0), 3013);
  assert.equal(s.ids(1308).length, 0);
  open(s, 3013);
  assert.equal(s.left(3013), 0);
  const d = bt(reader(s.last(1300).body));
  assert.equal(d.box, 3013); assert.equal(d.awards.length, 16);
  assert.ok(d.result >= 1);
  assert.equal(s.ws.role.squirrel.friend.points, 0);
  // another box requested while pending: resume the pending one
  open(s, 3100);
  assert.equal(bt(reader(s.last(1300).body)).box, 3013);
  finish(s);
  assert.deepEqual(s.granted, [{ id: d.hit.id, n: d.hit.count }]);
});

test('no Sóc Báu prize is a huge EXP item that could max a character in one spin', () => {
  const defs = new Map(require('../src/gameplay/inventory.cjs').itemDefinitions.map((d) => [d.id, d]));
  for (const [box, rows] of Object.entries(require('../data/squirrel.json').boxes)) {
    for (const e of rows) {
      const d = defs.get(e.itemId);
      const exp = d?.drugType === 12 ? (d.drugValue || 0) * e.count : 0;
      assert.ok(exp < 2_000_000, `box ${box}: ${d?.name} x${e.count} = ${exp} EXP`);
    }
  }
});

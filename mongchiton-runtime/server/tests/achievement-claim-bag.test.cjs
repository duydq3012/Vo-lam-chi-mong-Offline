const { test } = require('node:test');
const assert = require('node:assert/strict');
const codec = require('../src/network/codec.cjs');
const factory = require('../src/gameplay/achievements.cjs');

const CATALOG = [{ id: 1, kind: 2, childKind: 30, count: 10, point: 5, goodId: 1001, name: 'Cấp 10', goodName: 'Đá x2' }];

function make(grant) {
  const sent = [], changed = [];
  const ach = factory({ send: (ws, id, fn) => { const w = new codec.Writer(); fn(w); sent.push({ id, body: w.bytes() }); },
    roles: () => [], clients: new Set(), save: () => {}, grant, notice: () => {},
    onChange: ws => changed.push(ws), catalog: CATALOG });
  const ws = { ready: true, role: { id: 1, level: 20, inventory: { slots: [] } } };
  ach.evaluate(ws, { silent: true });
  return { ach, ws, sent, changed };
}

test('claiming an achievement reward re-pushes the bag', () => {
  const { ach, ws, sent, changed } = make((r, id, n) => { r.inventory.slots.push({ id, count: n }); return true; });
  ach.handle(ws, 573, new codec.Writer().i32(1).bytes());
  assert.deepEqual(ws.role.inventory.slots, [{ id: 1001, count: 2 }]);
  assert.deepEqual(changed, [ws], 'the bag is pushed once after the item lands');
  assert.equal(sent.at(-1).body.readUInt8(4), 1, 'S583 reports ok');
});

test('a refused achievement claim leaves the bag alone', () => {
  const { ach, ws, changed } = make(() => false);
  ach.handle(ws, 573, new codec.Writer().i32(1).bytes());
  assert.deepEqual(changed, []);
});

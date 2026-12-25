// The self-play panel of the bàn đa tab (main.js class Oy + the H_ step picker), run from the served,
// patched client: a main-quest row closed while a finished quest waits for its hand-in level must come
// back once the level is reached. server/src/client-patches.cjs ("selfplay-row-revive").
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createPatcher } = require('../src/client-patches.cjs');

const FILE = 'v/7c1bebf98598/src/main.js';
const source = fs.readFileSync(path.join(__dirname, '../../client-readable', FILE), 'utf8');

// The source text from `from` up to (not including) `to`.
function cut(text, from, to) {
  const a = text.indexOf(from), b = text.indexOf(to, a);
  assert.ok(a >= 0 && b > a, 'client code not found: ' + from);
  return text.slice(a, b);
}

const MAIN = { info: { id: 5006, type: 1, level: 8, endLevel: 10, name: 'q', objectives: [], endNpc: { id: 1075, sceneId: 20001 } }, task: { state: 2, counts: [] } };
function panel(enabled, state, { rows = ['nv-chinh', 'treo-may'], tasks = [MAIN] } = {}) {
  const text = createPatcher({ enabled }).apply(FILE, source, 'readable').text;
  const code = [
    'var a47 = 1, a48 = 2, a4U = 0, a4b = 1, a4c = 2, a4d = 3, a4m = 1,',
    '  hp = [1], hpPhu = [2], sK = [3], iK = [], Idt = 3000, Mdt = 6000,',
    '  akP = [{ ma: "nv-chinh" }, { ma: "nv-phu" }, { ma: "treo-may" }];',
    cut(text, 'function H_(', 'function U_('),
    'var ' + cut(text, 'Oy = class {', 'function di('),
    cut(text, 'function di(', 'var Odt'),
  ].join('\n');
  const context = vm.createContext({});
  vm.runInContext(code, context);
  const self = {
    state: { on: false, kinds: null, skip: new Map(), status: '' },
    on(kinds) { this.state.on = true; this.state.kinds = kinds; },
    off() { this.state.on = false; },
  };
  const bo = new context.Oy({
    selfPlay: () => self,
    daily: () => null,
    tasks: () => tasks,
    level: () => state.level,
  });
  bo.dat(rows);
  bo.batDau(0);
  let now = 0;
  const run = (ms) => { for (const end = now + ms; now < end;) bo.buoc((now += 1000)); };
  const row = (ma) => bo.viec.get(ma);
  return { self, run, row };
}

test('the main-quest row returns when the hand-in level is reached while grinding', () => {
  const state = { level: 9 };
  const { self, run, row } = panel(true, state);
  run(15000);
  assert.equal(row('nv-chinh').tt, 'xong');
  assert.equal(row('treo-may').tt, 'dang');
  state.level = 10;
  run(1000);
  assert.equal(row('nv-chinh').tt, 'dang');
  assert.deepEqual([...self.state.kinds], [1], 'self-play is back on main quests');
});

test('a skipped quest is retried once its skip expires', () => {
  const { self, run, row } = panel(true, { level: 10 });
  self.state.skip.set(5006, 1);
  run(15000);
  assert.equal(row('nv-chinh').tt, 'xong');
  self.state.skip.delete(5006);
  run(1000);
  assert.equal(row('nv-chinh').tt, 'dang');
});

test('without the patch the closed row never comes back (the client behaviour being fixed)', () => {
  const state = { level: 9 };
  const { run, row } = panel(false, state);
  run(15000);
  state.level = 15;
  run(60000);
  assert.equal(row('nv-chinh').tt, 'xong');
});

test('the Nhiệm vụ phụ row runs self-play on side quests (Trưởng Lão: Ám khí)', () => {
  // Quest 508 Sát thủ bóng tối (type 2), ready to accept at Trưởng Lão.
  const side = { info: { id: 508, type: 2, level: 14, upLevel: 0, endLevel: 0, name: 'Sát thủ bóng tối', objectives: [],
    acceptNpc: { id: 1076, sceneId: 20002, x: 10, y: 10 }, endNpc: { id: 1076, sceneId: 20002 } }, task: { state: 0, counts: [] } };
  const { self, run, row } = panel(true, { level: 20 }, { rows: ['nv-chinh', 'nv-phu', 'treo-may'], tasks: [side] });
  run(15000);
  assert.equal(row('nv-chinh').tt, 'xong', 'no main quest');
  assert.equal(row('nv-phu').tt, 'dang');
  assert.deepEqual([...self.state.kinds], [2], 'self-play runs on side quests');
});

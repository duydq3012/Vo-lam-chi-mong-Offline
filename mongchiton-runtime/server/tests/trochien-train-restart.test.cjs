// "Xong việc tự làm thì Train quái Trợ Chiến" (the Trợ Chiến controller Ry in main.js) with a server that
// answers TrainOpen: the Train mode may stop and be started again many times in one page session, and
// the give-up counter must not turn Train off for good after the third start.
// server/src/client-patches.cjs ("trochien-train-fallback", "trochien-train-giveup").
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createPatcher, PATCHES } = require('../src/client-patches.cjs');

const FILE = 'v/7c1bebf98598/src/main.js';
const source = fs.readFileSync(path.join(__dirname, '../../client-readable', FILE), 'utf8');

function controller(patches = PATCHES) {
  const text = createPatcher({ enabled: true, patches }).apply(FILE, source, 'readable').text;
  const a = text.indexOf('    ["coTrain"](al1, al2) {'), b = text.indexOf('\n  },', text.indexOf('    ["muon"]() {'));
  assert.ok(a >= 0 && b > a, 'Trợ Chiến controller not found');
  const sent = [];
  const context = vm.createContext({
    akI: () => null, d7: () => 0, Rdt: 3, i7: 15000, o7: 300000, Ddt: 60000, akJ: 0,
    qk: () => [{ sceneID: 20001, monsterID: 1, x: 10, y: 10 }],
    Bt: { SAN_LUNG: 1, NHAT_TRINH: 2, NHIEM_VU: 3, TRAIN: 4 },
    Bq: { TrainOpen: 50617, TrainStart: 50619, Stop: 50615 },
  });
  vm.runInContext('var sut = { train: Bt.TRAIN }, iut = { train: "Train quái" };\nvar Ry = class {\n' + text.slice(a, b) + '\n};', context);
  const ry = vm.runInContext('new Ry()', context);
  const game = { trochien: null, auto: { selfPlay: { state: { on: false }, off() {} } } };
  Object.assign(ry, {
    tc: { v: { train: true }, lich: null }, ta: 0, taChay: false, lan: 0, thuLuc: 0, xongDong: '', bai: null, chu: '',
    env: { game, bo: { chiConTreo: () => true, tamNghi: () => {} }, send: (id) => sent.push(id) },
  });
  return { ry, sent, game };
}

function cycle(patches) {
  const { ry, sent, game } = controller(patches);
  let running = 0;
  for (let t = 0; t <= 1200000; t += 1000) {
    const before = sent.length;
    ry.dieuKhien(t);
    for (const id of sent.slice(before)) {
      // The server answers TrainOpen with spots (S50618) and runs Train on TrainStart (S50620).
      if (id === 50617) ry.coTrain({ spots: [1] }, 0);
      if (id === 50619) { game.trochien = { status: { isRunning: true, mode: 4 } }; running = t; }
    }
    // Each run stops after 10 s (a quest trip, an unreachable monster, ...).
    if (game.trochien?.status.isRunning && t - running >= 10000) game.trochien.status = { isRunning: false, mode: 0 };
  }
  return { ry, starts: sent.filter((id) => id === 50619).length };
}

test('a Train mode the server answers can be stopped and restarted more than three times', () => {
  const { ry, starts } = cycle();
  assert.ok(starts > 3, 'Train was started again after the third stop');
  assert.equal(ry.khongTrain, undefined);
  assert.equal(ry.muon(), 'train');
});

test('counting every TrainOpen, answered or not, gave Train up after the third start (the behaviour being fixed)', () => {
  const countAll = '          if ((!this.bai || (this.bai.xin && al2 >= this.bai.han)) && (this.hoiTrain = (this.hoiTrain | 0) + 1) > Rdt)';
  const { ry, starts } = cycle(PATCHES.map((p) => p.id !== 'trochien-train-giveup' ? p
    : { ...p, replace: p.replace.replace(/^.*\n/, countAll + '\n') }));
  assert.equal(starts, 3);
  assert.equal(ry.khongTrain, true);
  assert.equal(ry.muon(), '');
});

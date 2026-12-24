// "Xong việc tự làm thì Train quái Trợ Chiến" (the Trợ Chiến controller Ry in main.js): with only treo máy
// left, the panel pauses and asks Trợ Chiến to train (C 50617 TrainOpen). This server has no Trợ Chiến, so
// after the client's own 3 failed starts the patched controller gives train up and lets treo máy run.
// server/src/client-patches.cjs ("trochien-train-fallback", "trochien-train-giveup").
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createPatcher } = require('../src/client-patches.cjs');

const FILE = 'v/7c1bebf98598/src/main.js';
const source = fs.readFileSync(path.join(__dirname, '../../client-readable', FILE), 'utf8');

function controller(enabled) {
  const text = createPatcher({ enabled }).apply(FILE, source, 'readable').text;
  const a = text.indexOf('    ["muon"]() {'), b = text.indexOf('\n  },', a);
  assert.ok(a >= 0 && b > a, 'Trợ Chiến controller not found');
  const sent = [], paused = [];
  const context = vm.createContext({
    akI: () => null, d7: () => 0, Rdt: 3, i7: 15000, o7: 300000, Ddt: 60000,
    Bt: { SAN_LUNG: 1, NHAT_TRINH: 2, NHIEM_VU: 3, TRAIN: 4 },
    Bq: { TrainOpen: 50617, TrainStart: 50619, Stop: 50615 },
  });
  vm.runInContext('var sut = { train: Bt.TRAIN }, iut = { train: "Train quái" };\nvar Ry = class {\n' + text.slice(a, b) + '\n};', context);
  const self = { state: { on: true }, off() { this.state.on = false; } };
  const ry = vm.runInContext('new Ry()', context);
  Object.assign(ry, {
    tc: { v: { train: true }, lich: null }, ta: 0, taChay: false, lan: 0, thuLuc: 0, xongDong: '', bai: null, chu: '',
    env: {
      game: { trochien: null, auto: { selfPlay: self } },
      bo: { chiConTreo: () => true, tamNghi: (on) => paused.push(on) },
      send: (id) => sent.push(id),
    },
  });
  return { ry, sent, paused };
}

function run(ry, ms) { for (let t = 0; t <= ms; t += 1000) ry.dieuKhien(t); }

test('with no Trợ Chiến answering, train is given up and the panel resumes treo máy', () => {
  const { ry, sent, paused } = controller(true);
  run(ry, 120000);
  assert.ok(sent.includes(50617), 'it does try Trợ Chiến first');
  assert.equal(ry.muon(), '', 'train is no longer wanted');
  assert.equal(paused.at(-1), false, 'the panel is un-paused so treo máy runs');
});

test('without the patch the panel stays paused waiting for Trợ Chiến (the client behaviour being fixed)', () => {
  const { ry, paused } = controller(false);
  run(ry, 120000);
  assert.equal(ry.muon(), 'train');
  assert.equal(paused.at(-1), true);
});

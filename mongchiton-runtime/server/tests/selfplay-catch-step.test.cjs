// Self-play and catch-a-mount quest steps (objective kind 8, e.g. 4172 Bắt Thú Cưỡi), run from the
// served, patched client: the step picker H_ walks to the horse field, and the kill-step handler ali
// clicks the nearest wild horse of that name instead of starting combat.
// server/src/client-patches.cjs ("selfplay-catch-step", "selfplay-catch-act").
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createPatcher } = require('../src/client-patches.cjs');

const FILE = 'v/7c1bebf98598/src/main.js';
const source = fs.readFileSync(path.join(__dirname, '../../client-readable', FILE), 'utf8');
const quest = require('../data/tasks.json').find((q) => q.id === 4172);

function cut(text, from, to) {
  const a = text.indexOf(from), b = text.indexOf(to, a);
  assert.ok(a >= 0 && b > a, 'client code not found: ' + from);
  return text.slice(a, b);
}
const served = (enabled) => createPatcher({ enabled }).apply(FILE, source, 'readable').text;

function picker(enabled) {
  const context = vm.createContext({});
  vm.runInContext('var a47 = 1, a48 = 2, a4U = 0, a4b = 1, a4c = 2, a4d = 3, a4e = 8, hp = [1];\n' +
    cut(served(enabled), 'function H_(', 'function U_('), context);
  return context.H_;
}

// ali from the self-play closure, with the closure's game/scene/auto/notice stubbed.
function stepper({ stable = [], max = 3, horses }) {
  const log = { status: [], notices: [], clicked: [], started: 0, stopped: 0 };
  const context = vm.createContext({
    aiO: 2, vat: 8, Tat: 30, Eat: 300000,
    Kk: (x, y, u, v) => Math.max(Math.abs(x - u), Math.abs(y - v)),
    akC: { emit() {} },
    al2: { state: { isStart: false }, start() { log.started++; }, stop() { log.stopped++; } },
    al3: { mounts: { maxSlot: () => max, list: () => stable, wild: (id) => id === 4000 }, interact: (c) => log.clicked.push(c.id) },
    al4: { main: { tx: 40, ty: 60, moving: false }, info: { id: 20030 }, chars: new Map(horses.map((h) => [h.id, h])) },
    al6: { waitUntil: 0, traveling: false, travelDeadline: 0, skip: new Map() },
    al8: (t) => log.status.push(t), al9: (t) => log.notices.push(t), ala: () => null,
  });
  const text = served(true);
  vm.runInContext(cut(text, 'function Vat(', '\n}\n') + '\n}\n' + cut(text, '  function ali(alp, alq, alr) {', '  function alj('), context);
  return { log, context };
}

const list = [{ info: quest, task: { state: 1, counts: [0] } }];
const horse = (id, name, tx, ty) => ({ id, kind: 2, cfgId: 4000, dead: false, name, tx, ty });

test('self-play walks to the horse field of a catch-a-mount step', () => {
  const step = picker(true)(list, 10);
  const goal = quest.objectives[0];
  assert.equal(step.kind, 'kill');
  assert.equal(step.taskId, 4172);
  assert.equal(step.catchName, goal.name);
  assert.deepEqual([step.sceneId, step.x, step.y], [goal.sceneId, goal.x, goal.y]);
});

test('without the patch self-play skips the catch step (the client behaviour being fixed)', () => {
  assert.equal(picker(false)(list, 10).kind, 'grind');
});

test('at the field self-play clicks the nearest horse of that name and never starts combat', () => {
  const { log, context } = stepper({ horses: [horse(7, 'Hoàng Mã', 50, 70), horse(8, 'Hoàng Mã', 41, 61)] });
  const step = picker(true)(list, 10);
  context.ali(step, 'x', 1000);
  assert.deepEqual(log.clicked, [8]);
  assert.equal(log.started, 0);
  context.ali(step, 'x', 2000);
  assert.deepEqual(log.clicked, [8], 'no second click while the capture runs');
});

test('a full stable sets the quest aside with a notice instead of clicking forever', () => {
  const { log, context } = stepper({ stable: [{}, {}, {}], horses: [horse(8, 'Hoàng Mã', 41, 61)] });
  context.ali(picker(true)(list, 10), 'x', 1000);
  assert.deepEqual(log.clicked, []);
  assert.ok(context.al6.skip.has(4172));
  assert.match(log.notices[0], /chuồng thú cưỡi đã đầy/);
});

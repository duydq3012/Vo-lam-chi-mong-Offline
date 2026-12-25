const { test } = require('node:test'),
  assert = require('node:assert/strict');
const create = require('../src/gameplay/weapon.cjs'),
  { Writer } = require('../src/network/codec.cjs');
const table = require('../../resolved-data/client-data/weapon.json');

const req = (...bytes) => Buffer.from(bytes);
const i32 = (op, value) => new Writer().u8(op).i32(value).bytes();

function setup(options = {}) {
  const packets = [];
  let saves = 0,
    nowValue = 1000,
    rolls = options.rolls ?? [];
  const role = {
    id: 7,
    name: 'Tiểu Hiệp',
    level: 80,
    copper: 10_000_000,
    zhenqi: { now: 1000, max: 1000 },
    inventory: { pages: 1, slots: (options.bag || []).map((it, i) => ({ slot: 100 + i, ...it })) },
  };
  const ws = { ready: true, role };
  const granted = [];
  const weapon = create({
    send: (target, id, fn) => {
      const w = new Writer();
      fn(w);
      packets.push({ id, b: w.bytes(), ws: target });
    },
    save: () => saves++,
    inventory: {
      snapshot: () => {},
      grant: (r, id, count) => {
        granted.push({ id, count });
        return options.bagFull !== true;
      },
    },
    random: () => (rolls.length ? rolls.shift() : 0.999999),
    now: () => nowValue,
  });
  return {
    weapon,
    ws,
    role,
    packets,
    granted,
    saves: () => saves,
    tick: () => (nowValue += 2000),
    last: (id) => packets.filter((p) => p.id === id).at(-1),
    ids: () => packets.map((p) => p.id),
    reset: () => (packets.length = 0),
    setRolls: (next) => (rolls = next),
  };
}

const bagOf = (role, id) =>
  role.inventory.slots.filter((it) => it.id === id).reduce((n, it) => n + it.count, 0);

// S781 reader, field for field: xe() in chunk-X7RXBXQZ (build 7c1bebf98598).
function readHidden(b) {
  let o = 0;
  const u8 = () => b[o++],
    i32 = () => ((o += 4), b.readInt32BE(o - 4));
  return {
    have: u8() === 1, id: i32(), progress: i32(), level: i32(), levelMax: i32(), luck: i32(),
    use: u8() === 1, attr: u8() === 1, unsealed: u8() === 1, nowKf: u8() === 1, skill: i32(), needUpgrade: u8() === 1,
  };
}
// The page's button logic, copied from chunk-X7RXBXQZ: nt.render builds a2 = [progress, mastery,
// level, levelMax, true] for the current grade; nt.renderLevel(have, a2) enables "Tăng tốc" while
// progress < mastery and "Nâng cấp" only when level === levelMax, progress === mastery and
// level < data.hidden.length; the upgrade window (et.render) closes itself unless needUpgrade and
// data.hiddenNext(id) (Bt.hiddenNext: the first row of grade + 1) both hold.
const hiddenGrades = table.hidden.filter((row, i, all) => i === 0 || all[i - 1].name !== row.name);
const clientNext = (id) => {
  const row = table.hidden.find((v) => v.id === id);
  return (row && hiddenGrades.find((v) => v.grade === row.grade + 1)) || null;
};
function clientButtons(state) {
  const row = table.hidden.find((v) => v.id === state.id);
  const [P, R, T, Y] = [state.progress, row.mastery, state.level, state.levelMax];
  let up = false;
  if (T === Y && P === R) up = !(T >= table.hidden.length);
  const train = P < R;
  const windowStays = up && state.needUpgrade && !!clientNext(state.id);
  return { train, up, windowStays };
}

test('op 1 answers with the state packet of each subsystem plus the material bag', () => {
  const env = setup();
  env.weapon.handle(env.ws, 780, req(1));
  assert.deepEqual(env.ids(), [794, 781]);
  env.reset();
  env.weapon.handle(env.ws, 784, req(1));
  assert.deepEqual(env.ids(), [794, 785]);
  env.reset();
  env.weapon.handle(env.ws, 788, req(1));
  assert.deepEqual(env.ids(), [794, 789]);

  // login primes the feature flags before the three states, or the panel never opens
  env.reset();
  env.weapon.login(env.ws);
  assert.deepEqual(env.ids(), [795, 794, 781, 785, 789]);
  assert.deepEqual(env.last(795).b, Buffer.from([1, 1, 1]));

  // the role state is created in init, like mounts.init / meridian.init. Opening the ám khí tab
  // grants nothing: the first ám khí is the reward of Trưởng Lão's quest 508.
  assert.deepEqual(env.role.weapon.hidden.id, 0);
  assert.deepEqual(env.role.weapon.bow.slots, [
    { item: 0, count: 0 },
    { item: 0, count: 0 },
  ]);
  assert.equal(env.role.weapon.xiao.id, 0);
  const restored = JSON.parse(JSON.stringify(env.role));
  assert.equal(create.init(restored).bow.slots.length, 2);
});

test('the first ám khí is the reward of quest 508, given once, in use, with notice [70]', () => {
  const env = setup();
  assert.deepEqual({ ...create.QUEST }, { hidden: 508, bow: 509 });
  env.weapon.handle(env.ws, 780, req(1));
  assert.equal(readHidden(env.last(781).b).have, false, 'opening the tab grants nothing');
  assert.equal(env.weapon.questDone(env.ws, 4010), false, 'another quest changes nothing');
  env.reset();
  assert.equal(env.weapon.questDone(env.ws, 508), true);
  const s = readHidden(env.last(781).b);
  assert.deepEqual([s.have, s.id, s.use, s.level, s.levelMax], [true, 1, true, 1, 4]);
  assert.equal(env.last(781).b.length, 30);
  assert.equal(env.last(112).b.subarray(3).toString(), '[Tiểu Hiệp] đã tu luyện ám khí thành công, sử dụng được [Kim Tiền Tiêu]');
  assert.equal(env.weapon.questDone(env.ws, 508), false, 'rewarded once');
  // Quest 509: the first bow.
  assert.equal(env.weapon.questDone(env.ws, 509), true);
  assert.equal(env.role.weapon.bow.id, 1);
  assert.equal(env.last(785).b.readInt32BE(0), 1, 'S785 bow id > 0 opens the Cung tab');
});

test('owners keep their weapons; a quest finished earlier pays at login, an admin removal sticks', () => {
  const env = setup();
  env.weapon.grant(env.role, 'hidden', 9);
  env.role.tasks = { active: {}, completed: { 508: 1, 509: 1 } };
  env.weapon.login(env.ws);
  assert.equal(env.role.weapon.hidden.id, 9, 'an owned ám khí is never reset');
  assert.equal(env.role.weapon.bow.id, 1, 'quest 509 done before: the bow arrives at login');
  env.role.weapon.bow.id = 0; // an admin took it away
  env.weapon.login(env.ws);
  assert.equal(env.role.weapon.bow.id, 0);
  const fresh = setup();
  fresh.role.tasks = { active: {}, completed: { 508: 1 } };
  fresh.weapon.login(fresh.ws);
  assert.equal(fresh.role.weapon.hidden.id, 1);
  assert.equal(fresh.role.weapon.hidden.use, true);
});

test('below level 14 every ám khí op is refused with the client\'s own text', () => {
  const env = setup();
  env.role.level = 13;
  env.weapon.grant(env.role, 'hidden', 9);
  env.weapon.handle(env.ws, 780, req(2, 0));
  assert.equal(env.last(782).b[1], 2);
  assert.equal(env.last(112).b.subarray(3).toString(), 'Người chơi cấp 14 trở lên mới có thể nhận được Ám Khí');
  assert.equal(create.hidden.TOO_LOW, 'Người chơi cấp 14 trở lên mới có thể nhận được Ám Khí');
});

test('empty state packets report "not owned" so the panel can stay closed', () => {
  const env = setup();
  env.weapon.handle(env.ws, 788, req(1));
  assert.equal(env.last(789).b[0], 0, 'id');
  assert.equal(env.last(789).b[11], 0, 'state 0 = chưa có ống tiêu');
  env.weapon.handle(env.ws, 784, req(1));
  assert.equal(env.last(785).b.readInt32BE(0), 0, 'bow id');
  env.weapon.handle(env.ws, 780, req(1));
  assert.deepEqual(readHidden(env.last(781).b), {
    have: false, id: 0, progress: 0, level: 0, levelMax: 0, luck: 0,
    use: false, attr: false, unsealed: false, nowKf: false, skill: 0, needUpgrade: false,
  });
});

test('S781 level/levelMax drive the client buttons: Nâng cấp only at a full grade bottleneck below 28', () => {
  const env = setup();
  for (const row of table.hidden) {
    env.weapon.grant(env.role, 'hidden', row.id);
    env.role.weapon.hidden.progress = row.mastery;
    create.init(env.role);
    env.weapon.state(env.ws);
    const s = readHidden(env.last(781).b);
    const last = row.grade * 4;
    assert.equal(s.levelMax, last, 'levelMax is the last row of the grade');
    if (row.id < last) {
      // a filled row carries over to the next row of the same grade
      assert.equal(s.id, row.id + 1);
      assert.equal(s.progress, 0);
      assert.deepEqual(clientButtons(s), { train: true, up: false, windowStays: false });
    } else {
      assert.equal(s.id, row.id);
      assert.equal(s.skill, row.skillId);
      const b = clientButtons(s);
      assert.equal(b.train, false);
      assert.equal(b.up, row.id < 28, 'enabled at 4, 8, ..., 24 and disabled at 28');
      assert.equal(b.windowStays, row.id < 28);
      assert.equal(s.needUpgrade, row.id < 28);
    }
  }
  // Mid-row: "Tăng tốc" on, "Nâng cấp" off.
  env.weapon.grant(env.role, 'hidden', 6);
  env.role.weapon.hidden.progress = 100;
  env.weapon.state(env.ws);
  assert.deepEqual(clientButtons(readHidden(env.last(781).b)), { train: true, up: false, windowStays: false });
  assert.equal(create.hidden.hiddenNextRow(table.hidden[3]).id, 5);
  assert.equal(create.hidden.hiddenNextRow(table.hidden[23]).id, 25);
  assert.equal(create.hidden.hiddenNextRow(table.hidden[27]), null);
});

test('training spends Đá Ám Khí, carries over between rows and stops at the grade bottleneck', () => {
  const points = table.props.xiaoStonePoints;
  const env = setup({ bag: [{ id: 9105, count: 500 }] });
  env.weapon.grant(env.role, 'hidden', 1);
  env.role.weapon.hidden.progress = 4980;
  // "Tăng tốc" = one stone: 4980 + 50 crosses row 1 into row 2 with the rest.
  env.weapon.handle(env.ws, 780, req(3, 1));
  assert.deepEqual([env.role.weapon.hidden.id, env.role.weapon.hidden.progress], [2, 30]);
  assert.equal(bagOf(env.role, 9105), 499);
  assert.equal(env.last(782).b[1], 1);
  assert.equal(env.last(112).b.subarray(3).toString(), `Tiến độ luyện ám khí [Kim Tiền Tiêu] đã tăng ${points} điểm, tiêu hao 1 Đá Ám khí`);
  // "Dùng tất cả" = as many as the bottleneck takes: rows 2..4 of grade 1.
  env.tick();
  env.weapon.handle(env.ws, 780, req(3, 2));
  const room = 5000 - 30 + 2 * 5000;
  assert.equal(bagOf(env.role, 9105), 499 - Math.ceil(room / points));
  assert.deepEqual([env.role.weapon.hidden.id, env.role.weapon.hidden.progress], [4, 5000]);
  const s = readHidden(env.last(781).b);
  assert.equal(s.needUpgrade, true);
  assert.deepEqual(clientButtons(s), { train: false, up: true, windowStays: true });
  // Full: refused with notice [63].
  env.tick();
  env.weapon.handle(env.ws, 780, req(3, 1));
  assert.equal(env.last(782).b[1], 2);
  assert.equal(env.last(112).b.subarray(3).toString(), 'Độ luyện đã đạt tối đa không thể tăng tốc');
  // No stone: notice [68] with the item name.
  const dry = setup();
  dry.weapon.grant(dry.role, 'hidden', 1);
  dry.weapon.handle(dry.ws, 780, req(3, 1));
  assert.equal(dry.last(112).b.subarray(3).toString(), 'Số lượng [Đá Ám Khí] của bạn không đủ');
});

test('upgrade: next grade is the first row of grade + 1; luck is count-based (5 per failure)', () => {
  const g1 = table.hidden.find((r) => r.id === 4);
  const env = setup({ bag: [{ id: g1.upGoodsId, count: 50 }] });
  env.weapon.grant(env.role, 'hidden', 4);
  env.role.weapon.hidden.progress = g1.mastery;
  // Grade 1 (upMinCnt 0, upMaxCnt 2): two failed rolls, then the third attempt always succeeds.
  for (let i = 1; i <= 2; i++) {
    env.tick();
    env.setRolls([0.9999]);
    const copper = env.role.copper;
    env.weapon.handle(env.ws, 780, req(4, 0));
    assert.equal(env.role.copper, copper - g1.upCopper, 'a failed attempt still pays');
    assert.equal(env.role.weapon.hidden.luck, 5 * i);
    assert.deepEqual([...env.last(782).b.subarray(0, 3)], [4, 0, 2], 'status 0, next 2 lets auto retry');
    assert.equal(env.last(782).b.readInt32BE(3), 5 * i);
    assert.equal(env.last(112).b.subarray(3).toString(), 'Thất bại nhưng điểm may mắn nâng cấp tăng, tỷ lệ thành công cũng tăng');
  }
  env.tick();
  env.setRolls([0.9999]);
  env.reset();
  env.weapon.handle(env.ws, 780, req(4, 0));
  assert.deepEqual([env.role.weapon.hidden.id, env.role.weapon.hidden.progress, env.role.weapon.hidden.luck], [5, 0, 0]);
  assert.deepEqual([...env.last(782).b.subarray(0, 3)], [4, 1, 0]);
  assert.equal(env.last(782).b.readInt32BE(3), 5);
  assert.equal(env.last(112), undefined, 'the page prints its own upOk');
  // 24 -> 25 (grade 6 -> 7), not 24 -> 25 by accident of id + 1: check a mid-table jump.
  assert.equal(create.hidden.hiddenNextRow(table.hidden.find((r) => r.id === 12)).id, 13);
});

test('grade 3 never succeeds before 50 failures and always on the 71st attempt', () => {
  const row = table.hidden.find((r) => r.id === 12);
  assert.deepEqual([row.upMinCnt, row.upMaxCnt, row.upRate], [50, 70, 500]);
  const roll = create.hidden.roll;
  for (let f = 0; f < 50; f++) assert.equal(roll(row, f * 5, () => 0), false, `failure ${f}`);
  assert.equal(roll(row, 50 * 5, () => 0), true, 'from 50 failures the 5% roll can land');
  assert.equal(roll(row, 50 * 5, () => 0.06), false);
  assert.equal(roll(row, 69 * 5, () => 0.9999), false);
  assert.equal(roll(row, 70 * 5, () => 0.9999), true, 'a full bar (upMaxCnt * 5) is certain');
  // Run it through the packet path with the worst luck: exactly 71 attempts.
  const env = setup({ bag: [{ id: row.upGoodsId, count: 1000 }] });
  env.weapon.grant(env.role, 'hidden', 12);
  env.role.weapon.hidden.progress = row.mastery;
  let attempts = 0;
  while (env.role.weapon.hidden.id === 12 && attempts < 200) {
    env.tick();
    env.setRolls([0.9999]);
    env.weapon.handle(env.ws, 780, req(4, 0));
    attempts++;
  }
  assert.equal(attempts, 71);
  assert.equal(env.role.weapon.hidden.id, 13);
  assert.equal(bagOf(env.role, row.upGoodsId), 1000 - 71 * row.upGoodsCount);
});

test('an upgrade without the material is all-or-nothing; Bia Thần Kỳ covers it from grade 3', () => {
  const row = table.hidden.find((r) => r.id === 12);
  const env = setup({ bag: [{ id: row.upGoodsId, count: row.upGoodsCount - 1 }] });
  env.weapon.grant(env.role, 'hidden', 12);
  env.role.weapon.hidden.progress = row.mastery;
  const copper = env.role.copper;
  env.setRolls([0]);
  env.weapon.handle(env.ws, 780, req(4, 0));
  assert.equal(env.role.copper, copper, 'copper untouched');
  assert.equal(bagOf(env.role, row.upGoodsId), row.upGoodsCount - 1);
  assert.equal(env.last(782).b[1], 2);
  assert.equal(env.last(112).b.subarray(3).toString(), 'Số lượng [Bia Ám Khí] của bạn không đủ');
  // Nguyên liệu cao cấp counts with Bia Ám Khí, like the panel.
  env.role.inventory.slots.push({ slot: 120, id: 9298, count: 1 });
  env.tick();
  env.setRolls([0.9999]);
  env.weapon.handle(env.ws, 780, req(4, 0));
  assert.equal(bagOf(env.role, row.upGoodsId) + bagOf(env.role, 9298), 0);
  assert.equal(env.last(782).b[2], 0, 'nothing left: auto-upgrade stops');
  // One Bia Thần Kỳ pays a whole attempt from grade 3 up (LOCAL reading of its text).
  env.role.inventory.slots.push({ slot: 121, id: 9107, count: 1 });
  env.tick();
  env.setRolls([0.9999]);
  env.weapon.handle(env.ws, 780, req(4, 0));
  assert.equal(bagOf(env.role, 9107), 0);
  assert.equal(env.last(782).b[1], 0);
  // Not below grade 3.
  const low = setup({ bag: [{ id: 9107, count: 5 }] });
  low.weapon.grant(low.role, 'hidden', 8);
  low.role.weapon.hidden.progress = 5000;
  low.weapon.handle(low.ws, 780, req(4, 0));
  assert.equal(low.last(782).b[1], 2);
  assert.equal(bagOf(low.role, 9107), 5);
  // Copper and chân khí refusals are the original notices [66] / [67].
  const poor = setup({ bag: [{ id: row.upGoodsId, count: 99 }] });
  poor.weapon.grant(poor.role, 'hidden', 12);
  poor.role.weapon.hidden.progress = row.mastery;
  poor.role.copper = 0;
  poor.weapon.handle(poor.ws, 780, req(4, 0));
  assert.equal(poor.last(112).b.subarray(3).toString(), 'Đồng của bạn không đủ');
  poor.role.copper = 1e9;
  poor.role.zhenqi.now = 0;
  poor.tick();
  poor.weapon.handle(poor.ws, 780, req(4, 0));
  assert.equal(poor.last(112).b.subarray(3).toString(), 'Chân Khí của bạn không đủ');
});

test('upgrade refusals: not at the bottleneck [72], top grade [62]', () => {
  const env = setup({ bag: [{ id: 1201, count: 9 }] });
  env.weapon.grant(env.role, 'hidden', 3);
  env.weapon.handle(env.ws, 780, req(4, 0));
  assert.equal(env.last(782).b[1], 2);
  assert.equal(env.last(112).b.subarray(3).toString(), 'Ám khí chưa luyện đến giới hạn, không thể nâng cấp');
  env.weapon.grant(env.role, 'hidden', 28);
  env.role.weapon.hidden.progress = 5000;
  env.tick();
  env.weapon.handle(env.ws, 780, req(4, 0));
  assert.equal(env.role.weapon.hidden.id, 28);
  assert.equal(env.last(112).b.subarray(3).toString(), 'Ám khí đã đạt cấp cao nhất không thể nâng cấp');
});

test('op 5 activates the hidden attack once; op 6 unseals a grade-7 ám khí with Đá Mở Khóa', () => {
  const env = setup({ bag: [{ id: 9654, count: 2 }] });
  env.weapon.grant(env.role, 'hidden', 24);
  env.weapon.handle(env.ws, 780, req(5));
  assert.deepEqual([...env.last(782).b.subarray(0, 2)], [5, 1], 'the page prints attrOk');
  assert.equal(readHidden(env.last(781).b).attr, true);
  env.weapon.handle(env.ws, 780, req(5));
  assert.equal(env.last(782).b[1], 2, 'one-way: it cannot be toggled off');
  assert.equal(env.role.weapon.hidden.attr, true);
  // Grade 6 cannot be unsealed.
  env.tick();
  env.weapon.handle(env.ws, 780, req(6));
  assert.equal(env.last(782).b[1], 2);
  assert.equal(bagOf(env.role, 9654), 2);
  env.weapon.grant(env.role, 'hidden', 25);
  env.tick();
  env.weapon.handle(env.ws, 780, req(6));
  assert.deepEqual([...env.last(782).b.subarray(0, 2)], [6, 1]);
  assert.equal(bagOf(env.role, 9654), 1);
  assert.equal(readHidden(env.last(781).b).unsealed, true);
  env.tick();
  env.weapon.handle(env.ws, 780, req(6));
  assert.equal(env.last(782).b[1], 2, 'only once');
  // Without the stone: notice [68].
  const dry = setup();
  dry.weapon.grant(dry.role, 'hidden', 26);
  dry.weapon.handle(dry.ws, 780, req(6));
  assert.equal(dry.last(112).b.subarray(3).toString(), 'Số lượng [Đá Mở Khóa Ám Khí] của bạn không đủ');
});

test('a failed bow upgrade reports the luck gained by that try, not the running total', () => {
  const bow = table.bow.find((r) => r.id === 1);
  const env = setup({ bag: [{ id: bow.goodsId, count: 99 }, { id: 9142, count: 99 }] });
  env.weapon.grant(env.role, 'bow', bow.id);
  for (let i = 0; i < 2; i++) {
    const before = env.role.weapon.bow.lucky;
    env.tick();
    env.setRolls([0.9999]);
    env.weapon.handle(env.ws, 784, req(2, 0));
    const res = env.last(786).b;
    assert.equal(res[1], 0, 'the try failed');
    assert.ok(env.role.weapon.bow.lucky > before, 'luck grew');
    assert.equal(res.readInt32BE(2), env.role.weapon.bow.lucky - before, 'S786 carries the gain');
  }
  assert.ok(env.role.weapon.bow.lucky > env.last(786).b.readInt32BE(2), 'the total is larger than the last gain');
});

test('bow and flute upgrades use their own rate and luck columns', () => {
  const bow = table.bow.find((r) => r.id === 1),
    bowRule = create.luckRules.bow(bow);
  const env = setup({ bag: [{ id: bow.goodsId, count: 99 }, { id: 9142, count: 99 }] });
  env.weapon.grant(env.role, 'bow', bow.id);
  env.setRolls([0.9999]);
  env.weapon.handle(env.ws, 784, req(2, 0));
  assert.equal(env.role.weapon.bow.lucky, bow.upMin);
  assert.equal(bagOf(env.role, bow.goodsId), 99 - bow.goodsCount);
  for (let i = 0; i < 10; i++) {
    env.tick();
    env.setRolls([0.9999]);
    env.weapon.handle(env.ws, 784, req(2, 0));
    assert.ok(env.role.weapon.bow.lucky <= bowRule.cap);
  }
  assert.equal(env.role.weapon.bow.lucky, bow.upMax);
  env.tick();
  env.setRolls([0]);
  env.weapon.handle(env.ws, 784, req(2, 0));
  assert.equal(env.role.weapon.bow.id, 2);
  assert.equal(env.role.weapon.bow.lucky, 0);

  const xiao = table.dongxiao.find((r) => r.id === 1),
    xiaoRule = create.luckRules.xiao(xiao);
  env.weapon.grant(env.role, 'xiao', xiao.id);
  env.role.weapon.xiao.progress = xiao.mastery;
  env.tick();
  env.setRolls([0.9999]);
  env.weapon.handle(env.ws, 788, req(3, 0));
  assert.equal(env.role.weapon.xiao.luck, xiao.minLucky);
  assert.equal(bagOf(env.role, xiao.goodsId), 99 - xiao.goodsCount);
  assert.equal(env.role.weapon.xiao.progress, xiao.mastery, 'a failure keeps the mastery');
  env.tick();
  env.setRolls([0.9999]);
  env.weapon.handle(env.ws, 788, req(3, 0));
  assert.equal(env.role.weapon.xiao.luck, xiaoRule.cap);
  env.tick();
  env.setRolls([0]);
  env.weapon.handle(env.ws, 788, req(3, 0));
  assert.equal(env.role.weapon.xiao.id, 2);
  assert.equal(env.role.weapon.xiao.progress, 0);
  assert.equal(env.last(789).b[11], 1, 'state back to 1 = đang tu luyện');
});

test('equipping and unequipping all three, and the stat bonuses that follow', () => {
  const env = setup();
  // nothing owned: the equip request is refused
  env.weapon.handle(env.ws, 780, req(2, 1));
  assert.equal(env.role.weapon.hidden.use, false);
  assert.equal(env.last(782).b[1], 2);

  env.weapon.grant(env.role, 'hidden', 9);
  env.weapon.grant(env.role, 'bow', 3);
  env.weapon.grant(env.role, 'xiao', 5);
  env.weapon.handle(env.ws, 780, req(2, 1));
  env.weapon.handle(env.ws, 784, req(3, 1));
  env.weapon.handle(env.ws, 788, req(4, 1));
  assert.equal(env.role.weapon.hidden.use, true);
  assert.equal(env.role.weapon.bow.use, true);
  assert.equal(env.role.weapon.xiao.use, true);
  assert.equal(env.last(781).b[21], 1, 'use flag in S781');
  assert.equal(env.last(785).b[4], 1, 'use flag in S785');
  assert.equal(env.last(789).b[9], 1, 'use flag in S789');

  const bow = table.bow.find((r) => r.id === 3),
    xiao = table.dongxiao.find((r) => r.id === 5);
  const add = create.bonuses(env.role);
  assert.equal(add.atk, bow.atk + xiao.atk);
  assert.equal(add.hp, bow.hp + xiao.hp);
  assert.equal(add.mp, xiao.mp);

  env.weapon.handle(env.ws, 780, req(2, 0));
  env.weapon.handle(env.ws, 784, req(3, 0));
  env.weapon.handle(env.ws, 788, req(4, 0));
  assert.equal(env.role.weapon.hidden.use, false);
  assert.equal(env.role.weapon.bow.use, false);
  assert.equal(env.role.weapon.xiao.use, false);
  assert.deepEqual(create.bonuses(env.role), {
    atk: 0,
    def: 0,
    hp: 0,
    mp: 0,
    sp: 0,
    crit: 0,
    attackSpeed: 0,
    atkScale: 0,
    defScale: 0,
  });
});

test('arrows move between the bag and the two quiver slots', () => {
  const env = setup({ bag: [{ id: 31101, count: 7 }, { id: 31205, count: 3 }] });
  env.weapon.grant(env.role, 'bow', 3);

  env.weapon.handle(env.ws, 784, new Writer().u8(4).u8(1).i32(99999).bytes());
  assert.equal(env.last(786).b[1], 2, 'not an arrow');
  env.weapon.handle(env.ws, 784, new Writer().u8(4).u8(3).i32(31101).bytes());
  assert.equal(env.last(786).b[1], 2, 'only two quiver slots');

  env.tick();
  env.weapon.handle(env.ws, 784, new Writer().u8(4).u8(1).i32(31101).bytes());
  assert.deepEqual(env.role.weapon.bow.slots[0], { item: 31101, count: 7 });
  assert.equal(bagOf(env.role, 31101), 0);
  env.tick();
  env.weapon.handle(env.ws, 784, new Writer().u8(4).u8(1).i32(31205).bytes());
  assert.equal(env.last(786).b[1], 2, 'slot already loaded');
  env.tick();
  env.weapon.handle(env.ws, 784, new Writer().u8(4).u8(2).i32(31205).bytes());
  assert.deepEqual(env.role.weapon.bow.slots[1], { item: 31205, count: 3 });
  const state = env.last(785).b;
  assert.equal(state.readInt32BE(state.length - 16), 31101);
  assert.equal(state.readInt32BE(state.length - 8), 31205);

  env.tick();
  env.weapon.handle(env.ws, 784, req(5, 1));
  assert.deepEqual(env.role.weapon.bow.slots[0], { item: 0, count: 0 });
  assert.deepEqual(env.granted.at(-1), { id: 31101, count: 7 });
  env.tick();
  env.weapon.handle(env.ws, 784, req(5, 1));
  assert.equal(env.last(786).b[1], 2, 'slot already empty');
});

test('learning a tiễn thuật needs its bí kíp and respects the bow step limit', () => {
  const skill = table.bowSkills[0];
  const env = setup({ bag: [{ id: skill.id, count: 1 }] });
  env.weapon.grant(env.role, 'bow', 1);

  // step 1 allows no tiễn thuật at all (maxSkill 0 in the captured row)
  env.weapon.handle(env.ws, 784, i32(6, skill.id));
  assert.deepEqual(env.role.weapon.bow.books, []);
  assert.equal(env.last(786).b[1], 2);

  env.weapon.grant(env.role, 'bow', 3);
  env.tick();
  env.weapon.handle(env.ws, 784, i32(6, 999));
  assert.equal(env.last(786).b[1], 2, 'unknown skill');

  env.tick();
  env.weapon.handle(env.ws, 784, i32(6, skill.id));
  assert.deepEqual(env.role.weapon.bow.books, [skill.id]);
  assert.equal(bagOf(env.role, skill.id), 0, 'the bí kíp is consumed');

  // without the book the next one is refused, and the step 3 limit is one skill anyway
  env.tick();
  env.weapon.handle(env.ws, 784, i32(6, table.bowSkills[1].id));
  assert.deepEqual(env.role.weapon.bow.books, [skill.id]);
  assert.equal(env.last(786).b[1], 2);

  env.weapon.grant(env.role, 'bow', 7);
  env.tick();
  env.weapon.handle(env.ws, 784, i32(6, table.bowSkills[1].id));
  assert.deepEqual(env.role.weapon.bow.books, [skill.id], 'no bí kíp in the bag');
  assert.equal(env.last(786).b[1], 2);
  env.role.inventory.slots.push({ slot: 110, id: table.bowSkills[1].id, count: 1 });
  env.tick();
  env.weapon.handle(env.ws, 784, i32(6, table.bowSkills[1].id));
  assert.deepEqual(env.role.weapon.bow.books, [skill.id, table.bowSkills[1].id]);
});

test('op 100 (the page\'s GM-only "Thử nghiệm" button) is refused on all three, with no invented text', () => {
  const env = setup();
  for (const [request, result] of [
    [780, 782],
    [784, 786],
    [788, 790],
  ]) {
    env.reset();
    env.weapon.handle(env.ws, request, req(100));
    assert.equal(env.last(result).b[0], 100);
    assert.equal(env.last(result).b[1], 2, 'status 2 = từ chối');
    assert.equal(env.last(112), undefined);
  }
  assert.equal(env.role.weapon.hidden.id, 0);
  assert.equal(env.role.weapon.bow.id, 0);
  assert.equal(env.role.weapon.xiao.id, 0);
});

test('level gates come from the client (anqi 14, bow 60, xiao props.xiaoLevel)', () => {
  assert.deepEqual({ ...create.NEED_LEVEL }, { hidden: 14, bow: 60, xiao: table.props.xiaoLevel });
  const env = setup();
  env.role.level = 10;
  env.weapon.grant(env.role, 'hidden', 9);
  env.role.weapon.hidden.use = false;
  env.weapon.handle(env.ws, 780, req(2, 1));
  assert.equal(env.role.weapon.hidden.use, false);
  assert.equal(env.last(782).b[1], 2);
  // op 1 still answers, otherwise the panel closes itself
  env.reset();
  env.weapon.handle(env.ws, 780, req(1));
  assert.ok(env.last(781));
  // The flute's refusal is the client's own xiaoLow.
  env.weapon.grant(env.role, 'xiao', 1);
  env.weapon.handle(env.ws, 788, req(4, 1));
  assert.equal(env.last(112).b.subarray(3).toString(), `Cấp ngài chưa đủ ${table.props.xiaoLevel}, không thể dùng chức năng này`);
});

function fireSetup(id, options = {}) {
  const env = setup(options);
  env.weapon.grant(env.role, 'hidden', id);
  Object.assign(env.role, { x: 100, y: 100 });
  env.ws.entity = { id: env.role.id, x: 100, y: 100 };
  return env;
}
const foe = (id, x, y, hp = 1000) => ({ id, x, y, hp });

test('the proc rolls tribLv, respects coolMs, picks the primary plus the nearest in attackDis', () => {
  const row = table.hidden.find((r) => r.id === 21); // grade 6: 3 targets, 27 tiles, tribLv 3500
  const env = fireSetup(21);
  const primary = foe(11, 105, 100),
    others = [foe(12, 100, 130), foe(13, 101, 101), foe(14, 102, 102), foe(15, 200, 200), foe(16, 103, 100, 0)];
  // tribLv is per ten-thousand: a roll at or above it never fires.
  env.setRolls([row.tribLv / 10000]);
  assert.equal(env.weapon.fire(env.ws, { atk: 1000, primary, others }), null);
  env.setRolls([row.tribLv / 10000 - 0.0001]);
  const shot = env.weapon.fire(env.ws, { atk: 1000, primary, others });
  assert.deepEqual(shot.targets.map((t) => t.id), [11, 13, 14], 'primary, then the nearest live ones in reach');
  assert.equal(shot.skill, row.skillId);
  // At(atk, coef) = round(atk * coef / 10000): 35% of 1000.
  assert.equal(shot.damage, Math.round((1000 * row.coef) / 10000));
  assert.equal(shot.damage, 350);
  assert.deepEqual(shot.buffs.map((b) => b.id), row.buffs);
  const dot = shot.buffs.find((b) => b.id === 5005);
  assert.deepEqual([dot.dps, dot.tickMs, dot.anqiDot, dot.sourceId, dot.name], [Math.round(350 * 0.09), 1000, true, env.role.id, 'Băng Phách Châm Sát']);
  const fired = env.packets.filter((p) => p.id === 792);
  assert.equal(fired.length, 1, 'once to the owner (no duplicate through the observer list)');
  const b = fired[0].b;
  assert.deepEqual([b.readInt32BE(0), b.readUInt32BE(4), b[8], b.readUInt32BE(9), b.readUInt32BE(13), b.readUInt32BE(17)], [row.id, env.role.id, 3, 11, 13, 14]);
  assert.equal(env.role.weapon.hidden.progress, 1, '"Mỗi lần phát ra ám khí, độ luyện sẽ tăng 1 điểm"');
  // Cooldown (coolMs 1300), then it fires again.
  env.setRolls([0]);
  assert.equal(env.weapon.fire(env.ws, { atk: 1000, primary, others }), null);
  env.tick();
  env.setRolls([0]);
  assert.ok(env.weapon.fire(env.ws, { atk: 1000, primary, others }));
  // Nothing in reach, not in use, or not owned: no shot.
  env.tick();
  env.setRolls([0]);
  assert.equal(env.weapon.fire(env.ws, { atk: 1000, primary: foe(20, 300, 300), others: [] }), null);
  env.role.weapon.hidden.use = false;
  assert.equal(env.weapon.fire(env.ws, { atk: 1000, primary, others }), null);
});

test('the proc: +1000 atk with attr, x1.1 unsealed, and độ luyện notices [171] / [170]', () => {
  const env = fireSetup(25);
  env.role.weapon.hidden.attr = true;
  env.role.weapon.hidden.unsealed = true;
  env.setRolls([0]);
  const shot = env.weapon.fire(env.ws, { atk: 1000, primary: foe(11, 101, 100) });
  assert.equal(shot.damage, Math.round(Math.round((2000 * 4100) / 10000) * 1.1));
  // Row 1 at 4999: one shot fills it and moves on to row 2.
  const lv = fireSetup(1);
  lv.role.weapon.hidden.progress = 4999;
  lv.setRolls([0]);
  lv.weapon.fire(lv.ws, { atk: 100, primary: foe(11, 101, 100) });
  assert.deepEqual([lv.role.weapon.hidden.id, lv.role.weapon.hidden.progress], [2, 0]);
  assert.equal(lv.last(112).b.subarray(3).toString(), 'Cấp luyện của ám khí đã tăng, uy lực sẽ mạnh hơn.');
  assert.equal(readHidden(lv.last(781).b).id, 2, 'the panel hears about the new row at once');
  // Row 4 at 4999: the bottleneck.
  const cap = fireSetup(4);
  cap.role.weapon.hidden.progress = 4999;
  cap.setRolls([0]);
  cap.weapon.fire(cap.ws, { atk: 100, primary: foe(11, 101, 100) });
  assert.equal(cap.last(112).b.subarray(3).toString(), 'Ám khí đã đạt giới hạn, hãy mở giao diện ám khí lên nâng cấp!');
  assert.equal(readHidden(cap.last(781).b).needUpgrade, true);
  // A full bottleneck still fires, without gaining more.
  cap.tick();
  cap.setRolls([0]);
  assert.ok(cap.weapon.fire(cap.ws, { atk: 100, primary: foe(11, 101, 100) }));
  assert.equal(cap.role.weapon.hidden.progress, 5000);
});

test('ám khí kills are counted for achievements 61 / 62', () => {
  const env = fireSetup(1);
  env.weapon.counted(env.ws, 'kill');
  env.weapon.counted(env.ws, 'kill');
  env.weapon.counted(env.ws, 'pvp');
  assert.deepEqual([env.role.weapon.hidden.kills, env.role.weapon.hidden.pvpKills], [2, 1]);
});

test('malformed bodies throw so the socket is closed, and unknown ids are passed on', () => {
  const env = setup();
  assert.equal(env.weapon.handle(env.ws, 781, req(1)), false);
  assert.equal(env.weapon.handle(env.ws, 999, req(1)), false);
  assert.throws(() => env.weapon.handle(env.ws, 780, Buffer.alloc(0)), /length/);
  assert.throws(() => env.weapon.handle(env.ws, 780, req(2)), /length/);
  env.weapon.grant(env.role, 'hidden', 1);
  assert.throws(() => env.weapon.handle(env.ws, 780, req(5, 0)), /length/);
  assert.throws(() => env.weapon.handle(env.ws, 780, req(6, 0)), /length/);
  assert.throws(() => env.weapon.handle(env.ws, 784, req(4, 1)), /length/);
  assert.throws(() => env.weapon.handle(env.ws, 788, req(2, 0)), /length/);
  env.ws.ready = false;
  assert.equal(env.weapon.handle(env.ws, 780, req(1)), true);
});

test('inspecting another player answers the view packets', () => {
  const other = { id: 42, name: 'Khách', level: 80 };
  const packets = [];
  const weapon = create({
    send: (ws, id, fn) => {
      const w = new Writer();
      fn(w);
      packets.push({ id, b: w.bytes() });
    },
    save: () => {},
    roleById: (id) => (id === other.id ? other : null),
    statsOf: (r) => ({ atk: r === other ? 4321 : 0 }),
  });
  weapon.grant(other, 'hidden', 9);
  weapon.grant(other, 'xiao', 5);
  const ws = { ready: true, role: { id: 7, name: 'Tiểu Hiệp', level: 80 } };
  weapon.handle(ws, 780, i32(7, other.id));
  weapon.handle(ws, 784, i32(7, other.id));
  weapon.handle(ws, 788, i32(6, other.id));
  assert.deepEqual(
    packets.map((p) => p.id),
    [783, 787, 791],
  );
  assert.equal(packets[0].b.readUInt32BE(0), other.id);
  assert.equal(packets[0].b.readUInt16BE(4), Buffer.from(other.name).length);
  // S783 (reader ve): roleId, name, id, progress, level, levelMax, use, attr, unsealed, atk. atk is the
  // inspected character's own attack, which the page turns into At(atk, coef).
  const view = packets[0].b, at = 6 + Buffer.from(other.name).length;
  assert.deepEqual([view.readInt32BE(at), view.readInt32BE(at + 8), view.readInt32BE(at + 12), view.readInt32BE(at + 19)], [9, 9, 12, 4321]);
  assert.equal(view.length, at + 23);
  weapon.handle(ws, 780, i32(7, 99));
  assert.equal(packets.length, 3, 'an unknown role is ignored');
});

test('a cung item only upgrades a quest-509 bow; an ống tiêu item is how one is acquired', () => {
  const env = setup();
  const text = () => env.last(112).b.subarray(3).toString();
  assert.equal(env.weapon.use(env.ws, { id: 900001, count: 1 }), false);
  // No bow yet: the first one is quest 509's reward, so the item is refused with [1739] and kept.
  const second = { id: table.bow[1].itemId, count: 1 };
  assert.equal(env.weapon.use(env.ws, second), true);
  assert.equal(env.role.weapon.bow.id, 0);
  assert.equal(second.count, 1);
  assert.equal(text(), create.BOW_NOTICE.none);
  // Below level 60 even an owner is refused.
  env.weapon.grant(env.role, 'bow', table.bow[0].id);
  env.role.level = 59;
  assert.equal(env.weapon.use(env.ws, second), true);
  assert.equal(env.role.weapon.bow.id, table.bow[0].id);
  assert.equal(second.count, 1);
  env.role.level = 80;
  assert.equal(env.weapon.use(env.ws, second), true);
  assert.equal(env.role.weapon.bow.id, table.bow[1].id);
  assert.equal(second.count, 0);
  assert.equal(text(), 'Bạn nhận được ' + table.bow[1].name, 'notice-table [1746]');
  const flute = { id: table.dongxiao[0].itemId, count: 1 };
  assert.equal(env.weapon.use(env.ws, flute), true);
  assert.equal(env.role.weapon.xiao.id, table.dongxiao[0].id);
});

test('bow refusals use the client and notice-table texts; an upgrade sends no notice of its own', () => {
  const env = setup({ bag: [{ id: 31101, count: 1 }] });
  const text = () => env.last(112)?.b.subarray(3).toString();
  for (const body of [req(3, 1), new Writer().u8(4).u8(1).i32(31101).bytes(), req(2, 0)]) {
    env.reset();
    env.weapon.handle(env.ws, 784, body);
    assert.equal(text(), 'Bạn không có cung tiễn', 'notice-table [1739]');
  }
  env.weapon.handle(env.ws, 784, i32(6, table.bowSkills[0].id));
  assert.equal(text(), 'Bạn không có Cung, không thể dùng bí kíp tiễn thuật', 'notice-table [1463]');
  env.weapon.grant(env.role, 'bow', 1);
  env.weapon.handle(env.ws, 784, new Writer().u8(4).u8(1).i32(99999).bytes());
  assert.equal(text(), 'Vật phẩm này không phải cung tiễn', 'client notArrow');
  env.reset();
  env.weapon.handle(env.ws, 784, new Writer().u8(4).u8(3).i32(31101).bytes());
  assert.equal(env.last(112), undefined, 'a malformed slot gets the bare status 2');
  assert.equal(env.last(786).b[1], 2);
  // Short of material: [68], short of copper: [66].
  env.tick();
  env.weapon.handle(env.ws, 784, req(2, 0));
  assert.match(text(), /^Số lượng \[.+\] của bạn không đủ$/);
  const bow = table.bow.find((r) => r.id === 1);
  const rich = setup({ bag: [{ id: bow.goodsId, count: 99 }] });
  rich.weapon.grant(rich.role, 'bow', 1);
  rich.role.copper = 0;
  rich.weapon.handle(rich.ws, 784, req(2, 0));
  assert.equal(rich.last(112).b.subarray(3).toString(), 'Đồng của bạn không đủ');
  // Success: the page prints its own upOk, so no S112 goes out.
  rich.role.copper = 10_000_000;
  rich.role.weapon.bow.lucky = bow.upMax;
  rich.reset();
  rich.tick();
  rich.setRolls([0]);
  rich.weapon.handle(rich.ws, 784, req(2, 0));
  assert.equal(rich.role.weapon.bow.id, 2);
  assert.equal(rich.last(112), undefined);
  // Top step: [1742].
  rich.weapon.grant(rich.role, 'bow', table.bow.at(-1).id);
  rich.tick();
  rich.weapon.handle(rich.ws, 784, req(2, 0));
  assert.equal(rich.last(112).b.subarray(3).toString(), 'Cung này đã đạt cấp cao nhất');
});

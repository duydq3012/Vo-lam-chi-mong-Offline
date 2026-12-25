const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { WebSocket } = require('ws');
const { ACTIONS, AdminError } = require('../src/admin/actions.cjs');
const growth = require('../src/gameplay/mount-growth.cjs');

const TOKEN = 'admin-test-token-0123456789';
const delay = ms => new Promise(r => setTimeout(r, ms));

function role(extra = {}) {
  return {
    id: 1, name: 'A', account: 'a', party: 1, level: 10, exp: 0, free: 5, points: [10, 10, 10, 10], copper: 0,
    wallet: { gold: 0, locked: 0 }, zhenqi: { now: 0, max: 1000 }, known: {},
    inventory: { pages: 1, slots: [], cooldown: 0, originalCatalogVersion: 1 },
    mounts: { maxSlot: 2, rideId: 0, fightId: 0, nextId: 1, list: [] },
    ...extra,
  };
}
// Minimal stand-in for inventory.grant: one stack per call.
const grant = (r, id, count) => {
  for (let slot = 100; slot < 100 + r.inventory.pages * 30; slot++)
    if (!r.inventory.slots.some(it => it.slot === slot)) { r.inventory.slots.push({ slot, id, count }); return true; }
  return false;
};
const run = (name, r, body, ctx = {}) => ACTIONS[name].run(r, body, { roles: () => [r], grant, ...ctx });

test('admin basic: level recomputes potential points and validates every field', () => {
  const r = role();
  run('basic', r, { level: 20 });
  assert.equal(r.free, 10 + 5 * 19 - 40);
  assert.deepEqual(r.points, [10, 10, 10, 10]);
  run('basic', r, { level: 2 }); // 15 points cannot pay for the 40 spent
  assert.deepEqual(r.points, [0, 0, 0, 0]);
  assert.equal(r.free, 15);
  for (const body of [{ level: 0 }, { level: 201 }, { level: 1.5 }, { copper: -1 }, { gold: 1e13 }, { zhenqi: 1001 }, { name: '' }, { name: 'x'.repeat(25) }, {}])
    assert.throws(() => run('basic', role(), body), AdminError, JSON.stringify(body));
  const other = role({ id: 2, name: 'Taken' });
  assert.throws(() => ACTIONS.basic.run(role(), { name: 'taken' }, { roles: () => [other] }), /đã có nhân vật/);
  const ctx = { roles: () => [], grant };
  const renamed = role();
  ACTIONS.basic.run(renamed, { name: 'New Name' }, ctx);
  assert.equal(renamed.name, 'New Name');
  assert.equal(ctx.relogin, true);
});

test('admin basic: bag cannot shrink below occupied slots', () => {
  const r = role({ inventory: { pages: 3, slots: [{ slot: 165, id: 900001, count: 1 }] } });
  assert.throws(() => run('basic', r, { pages: 2 }), /thu nhỏ/);
  run('basic', r, { pages: 10 });
  assert.equal(r.inventory.pages, 10);
});

test('admin items: equip swaps the worn piece into the bag; non-gear cannot be worn', () => {
  const r = role();
  run('item-add', r, { itemId: 900101, equip: true });
  run('item-add', r, { itemId: 101999, equip: true });
  assert.deepEqual(r.inventory.slots.find(it => it.slot === 1), { slot: 1, id: 101999, count: 1 });
  assert.equal(r.inventory.slots.find(it => it.id === 900101).slot, 100);
  assert.throws(() => run('item-add', r, { itemId: 900001, equip: true }), /không mặc trực tiếp/);
  assert.throws(() => run('item-add', r, { itemId: 999999999 }), /danh mục/);
  assert.throws(() => run('item-add', r, { itemId: 900001, count: 10000 }), AdminError);
  run('item-add', r, { itemId: 900001, count: 5 });
  const potion = r.inventory.slots.find(it => it.id === 900001);
  run('item-remove', r, { slot: potion.slot, count: 2 });
  assert.equal(potion.count, 3);
  run('item-remove', r, { slot: potion.slot });
  assert.ok(!r.inventory.slots.some(it => it.id === 900001));
  assert.throws(() => run('item-remove', r, { slot: 150 }), /trống/);
});

test('admin items: a full bag refuses additions and equip swaps', () => {
  const r = role();
  for (let s = 100; s < 130; s++) r.inventory.slots.push({ slot: s, id: 900001, count: 99 });
  r.inventory.slots.push({ slot: 1, id: 900101, count: 1 });
  assert.throws(() => run('item-add', r, { itemId: 2011, equip: true }), /Túi đầy/);
  assert.throws(() => run('item-add', r, { itemId: 900002, count: 1 }), /không đủ chỗ/);
});

test('admin skills: whole sect, single skill, forget; other sects refused', () => {
  const r = role();
  run('skills', r, { level: 50 });
  const learned = Object.keys(r.known).length;
  assert.ok(learned > 10);
  assert.ok(Object.values(r.known).every(k => k.level === 50));
  const id = Number(Object.keys(r.known)[0]);
  run('skills', r, { skillId: id, level: 0 });
  assert.equal(r.known[id], undefined);
  const foreign = require('../data/skills.json').find(s => s.party === 2);
  assert.throws(() => run('skills', r, { skillId: foreign.id, level: 10 }), /không thuộc phái/);
});

test('admin skills: one group at a time, couple skills only on request', () => {
  const groups = require('../src/admin/vip.cjs').SKILL_GROUPS;
  const all = role(), each = role();
  run('skills', all, { level: 50 });
  for (const g of groups) run('skills', each, { group: g.key, level: 50 });
  // "Học tất cả" covers every group but phu thê, so the per-group runs add exactly those four.
  assert.equal(Object.keys(each.known).length, Object.keys(all.known).length + 4);
  assert.ok(Object.keys(each.known).includes('6003'));
  assert.ok(!Object.keys(all.known).includes('6003'));
  assert.ok(Object.values(each.known).every(k => k.level === 50));
  // Couple skills are editable one by one, foreign sects still are not.
  run('skills', all, { skillId: 6003, level: 7 });
  assert.equal(all.known[6003].level, 7);
  assert.throws(() => run('skills', all, { group: 'nope', level: 1 }), /Nhóm kỹ năng/);
});

test('admin gear: every set the catalog contains can be worn whole', () => {
  const { gearSets } = require('../src/admin/actions.cjs');
  assert.ok(gearSets.size >= 4, `only ${gearSets.size} sets`);
  for (const [key, set] of gearSets) {
    const r = role({ inventory: { pages: 10, slots: [], cooldown: 0, originalCatalogVersion: 2 } });
    assert.ok(set.rows.length, `${key} has no rows`);
    // One piece per slot, and every piece really is wearable character gear.
    const slots = set.rows.map(d => d.position);
    assert.equal(new Set(slots).size, slots.length, `${key} offers two pieces for one slot`);
    for (const d of set.rows) assert.equal(d.kind, 2, `${key}: ${d.name} is not gear`);
    const message = run('gear-set', r, { set: key });
    assert.match(message, new RegExp(`${set.rows.length} trang bị`));
    assert.equal(r.inventory.slots.filter(it => it.slot < 21).length, set.rows.length);
    assert.throws(() => run('gear-set', r, { set: key }), /đã mặc đủ bộ/);
  }
  assert.throws(() => run('gear-set', role(), { set: 'nope' }), /Không có bộ trang bị/);
});

test('admin gear: the Chí Tôn set fills every worn slot and can be stripped back', () => {
  const r = role();
  run('item-add', r, { itemId: 900101, equip: true });
  const message = run('gear-set', r, {});
  assert.match(message, /14 trang bị/);
  assert.equal(r.inventory.slots.filter(it => it.slot < 21).length, 14);
  assert.equal(r.inventory.slots.find(it => it.id === 900101).slot, 100);
  assert.throws(() => run('gear-set', r, {}), /đã mặc đủ bộ/);
  run('gear-set', r, { clear: true });
  assert.equal(r.inventory.slots.filter(it => it.slot < 21).length, 0);
  assert.throws(() => run('gear-set', r, { clear: true }), /chưa mặc trang bị/);
  // A bag with no room must not leave the swap half done.
  const full = role();
  for (let s = 100; s < 130; s++) full.inventory.slots.push({ slot: s, id: 900001, count: 99 });
  full.inventory.slots.push({ slot: 1, id: 900101, count: 1 });
  assert.throws(() => run('gear-set', full, {}), /ô trống/);
  assert.equal(full.inventory.slots.find(it => it.slot === 1).id, 900101);
});

test('admin mounts: max one or all, stable size, mount gear fitted and removed', () => {
  const r = role();
  run('mount-add', r, { horseId: 12662 });
  run('mount-add', r, { horseId: 12101 });
  const [first, second] = r.mounts.list;
  assert.equal(first.grade, 1);
  run('mount-max', r, { mountId: first.id });
  assert.equal(first.grade, growth.rules.maxGrade);
  assert.equal(first.quality, 3);
  run('mount-max', r, { all: true });
  assert.equal(second.grade, growth.rules.maxGrade);
  assert.throws(() => run('mount-max', r, { mountId: 999 }), /Không tìm thấy/);

  run('mount-slots', r, { slots: 10 });
  assert.equal(r.mounts.maxSlot, 10);
  assert.throws(() => run('mount-slots', r, { slots: 1 }), /không thu nhỏ/);
  assert.throws(() => run('mount-slots', r, { slots: 11 }), /Số ô chuồng thú/);

  run('mount-gear-add', r, { mountId: first.id, set: true });
  assert.deepEqual(first.gear.map(it => it.slot).sort((a, b) => a - b), [21, 22, 23, 24]);
  assert.throws(() => run('mount-gear-add', r, { mountId: first.id, set: true }), /đã mang đủ/);
  assert.throws(() => run('mount-gear-add', r, { mountId: first.id, itemId: 900001 }), /không phải trang bị thú/);
  run('mount-gear-add', r, { mountId: first.id, itemId: 900021 });
  assert.equal(first.gear.find(it => it.slot === 21).id, 900021);
  assert.equal(r.inventory.slots.find(it => it.id === 121999).slot, 100);
  run('mount-gear-remove', r, { mountId: first.id, slot: 21 });
  assert.ok(!first.gear.some(it => it.slot === 21));
  assert.throws(() => run('mount-gear-remove', r, { mountId: first.id, slot: 21 }), /không có trang bị/);
  run('mount-gear-remove', r, { mountId: first.id, all: true });
  assert.equal(first.gear.length, 0);
});

test('admin training: only the observed Dịch Cân Kinh stances are accepted', () => {
  const r = role();
  assert.throws(() => run('training', r, { stance: 5 }), /Thức Dịch Cân Kinh/);
  assert.throws(() => run('training', r, { stance: 13 }), /Thức Dịch Cân Kinh/);
  run('training', r, { stance: 12 });
  assert.equal(r.training.dichCanKinhStance, 12);
  run('training', r, { stance: 0 });
  assert.equal(r.training.dichCanKinhStance, undefined);
});

test('admin meridian: max then reset back to a fresh state', () => {
  const r = role();
  run('meridian', r, {});
  assert.equal(r.meridian.tier, 1);
  assert.ok(r.meridian.qihai.every(q => q.done));
  run('meridian', r, { reset: true });
  assert.equal(r.meridian.tier, 0);
  assert.ok(r.meridian.qihai.every(q => !q.done));
  assert.equal(r.meridian.hoThe, false);
});

test('admin points and appearance: allowance is enforced, head stays in the client range', () => {
  const r = role({ level: 10, points: [0, 0, 0, 0], free: 55 });
  run('points', r, { points: [20, 10, 5, 20] });
  assert.deepEqual(r.points, [20, 10, 5, 20]);
  assert.equal(r.free, 0);
  assert.throws(() => run('points', r, { points: [20, 10, 5, 21] }), /chỉ có 55 điểm/);
  assert.throws(() => run('points', r, { points: [1, 2, 3] }), /đủ 4 giá trị/);
  run('appearance', r, { head: 25, sex: 1 });
  assert.equal(r.head, 25);
  assert.equal(r.sex, 1);
  for (const head of [9, 40]) assert.throws(() => run('appearance', r, { head }), /Kiểu đầu/);
  assert.throws(() => run('appearance', r, {}), /Không có thay đổi/);
});

test('admin tasks: hand out, mark objectives done, complete and clear', () => {
  const { taskDefinitions } = require('../src/admin/actions.cjs');
  if (!taskDefinitions.length) return; // nothing captured yet; the action is still covered by its guards
  const d = taskDefinitions[0], r = role();
  run('task', r, { taskId: d.id, state: 'active' });
  assert.deepEqual(r.tasks.active[d.id].counts, d.objectives.map(() => 0));
  run('task', r, { taskId: d.id, state: 'ready' });
  assert.deepEqual(r.tasks.active[d.id].counts, d.objectives.map(v => v.need));
  run('task', r, { taskId: d.id, state: 'completed' });
  assert.equal(r.tasks.active[d.id], undefined);
  assert.ok(r.tasks.completed[d.id] > 0);
  run('task', r, { taskId: d.id, state: 'clear' });
  assert.equal(r.tasks.completed[d.id], undefined);
  assert.throws(() => run('task', r, { taskId: d.id, state: 'clear' }), /chưa nhận/);
  assert.throws(() => run('task', r, { taskId: 999999, state: 'active' }), /danh mục gốc/);
  assert.throws(() => run('task', r, { taskId: d.id, state: 'nope' }), /không hợp lệ/);
  assert.throws(() => run('task', r, { clearAll: true }), /chưa nhận nhiệm vụ nào/);
  run('task', r, { taskId: d.id, state: 'active' });
  run('task', r, { clearAll: true });
  assert.deepEqual(r.tasks, { active: {}, completed: {} });
});

test('admin guild: found, staff, fund and disband a guild across roles', () => {
  const leader = role({ id: 1, name: 'Leader' }), member = role({ id: 2, name: 'Member' });
  const ctx = { roles: () => [leader, member] };
  const g = (r, body) => ACTIONS.guild.run(r, body, { ...ctx, grant });

  assert.throws(() => g(leader, { mode: 'create', name: 'x' }), /Tên bang/);
  g(leader, { mode: 'create', name: 'Thiên', flagName: 'Cờ Bay' });
  assert.equal(leader.guildData.members[0].rank, 1);
  assert.throws(() => g(member, { mode: 'create', name: 'Thiên' }), /đã tồn tại/);
  assert.throws(() => g(leader, { mode: 'create', name: 'Khac' }), /đang ở bang/);

  g(member, { mode: 'join', guildId: leader.guildData.id });
  assert.equal(leader.guildData.members.length, 2);
  g(member, { mode: 'rank', rank: 2 });
  g(member, { mode: 'gong', gong: 5000 });
  g(member, { mode: 'title', title: 'Hộ Vệ' });
  const row = leader.guildData.members.find(m => m.id === member.id);
  assert.deepEqual([row.rank, row.gong, row.title], [2, 5000, 'Hộ Vệ']);
  // Promoting to leader must leave exactly one leader.
  g(member, { mode: 'rank', rank: 1 });
  assert.equal(leader.guildData.members.filter(m => m.rank === 1).length, 1);

  g(member, { mode: 'treasury', copper: 1_000_000 });
  assert.equal(leader.guildData.copper, 1_000_000);
  g(member, { mode: 'leave' });
  assert.equal(leader.guildData.members.length, 1);
  g(leader, { mode: 'disband' });
  assert.equal(leader.guildData, undefined);
  assert.throws(() => g(leader, { mode: 'rank', rank: 1 }), /chưa vào bang/);
});

test('admin mount state: ride, fight and skins never conflict', () => {
  const r = role({ mounts: { maxSlot: 4, rideId: 0, fightId: 0, nextId: 1, list: [] } });
  run('mount-add', r, { horseId: 12662 });
  run('mount-add', r, { horseId: 12101 });
  const [a, b] = r.mounts.list;
  run('mount-state', r, { rideId: a.id });
  assert.equal(r.mounts.rideId, a.id);
  // The same mount cannot both carry and fight for its owner.
  run('mount-state', r, { fightId: a.id });
  assert.equal(r.mounts.rideId, 0);
  assert.equal(r.mounts.fightId, a.id);
  run('mount-state', r, { rideId: b.id });
  assert.equal(r.mounts.fightId, a.id);
  run('mount-state', r, { unlockSkins: true });
  assert.ok(Object.keys(r.mounts.skins).length > 50);
  run('mount-state', r, { rideSkin: 12662 });
  assert.equal(r.mounts.rideSkin, 12662);
  run('mount-state', r, { rideSkin: 0 });
  assert.equal(r.mounts.rideSkin, 0);
  assert.throws(() => run('mount-state', r, { fightSkin: 1 }), /ảo hóa/);
  assert.throws(() => run('mount-state', r, {}), /Không có thay đổi/);
});

test('admin buffs, seals and mall limits', () => {
  const itemBuffs = require('../src/gameplay/item-buffs.cjs');
  const r = role();
  assert.throws(() => run('buffs', r, { clear: true }), /không có buff/);
  assert.throws(() => run('buffs', r, { itemId: 900001 }), /không có hiệu ứng buff/);
  run('buffs', r, { all: true });
  for (const id of Object.keys(itemBuffs.rules)) assert.ok(itemBuffs.active(r, Number(id)), `buff ${id} not active`);
  run('buffs', r, { itemId: 2018, on: false });
  assert.equal(itemBuffs.active(r, 2018), false);
  run('buffs', r, { clear: true });
  assert.equal(Object.keys(r.combat.effects).length, 0);

  run('seals', r, { days: 3 });
  assert.ok(r.langbaSeals.footUntil > Date.now() && r.langbaSeals.mountUntil > Date.now());
  run('seals', r, { kind: 'foot', days: 0 });
  assert.equal(r.langbaSeals.footUntil, 0);
  assert.ok(r.langbaSeals.mountUntil > Date.now());

  assert.throws(() => run('mall-reset', r), /chưa mua gì/);
  r.mallPurchases = { day: '2026-01-01', rows: { 7: 3 } };
  run('mall-reset', r);
  assert.equal(r.mallPurchases, undefined);
});

test('admin titles: hand any title over, take it back, choose what shows above the head', () => {
  const { definitions, holders } = require('../src/gameplay/titles.cjs');
  const r = role({ level: 1, copper: 0 });
  // Eleven characters, all stronger, so r misses both Top 10 lists on merit.
  const roster = [r, ...Array.from({ length: 11 }, (_, i) => role({ id: 10 + i, name: 'B' + i, level: 200, copper: 1e9 }))];
  const ranked = definitions.find(d => d.value), flag = definitions.find(d => d.flag);

  run('title', r, { titleId: flag.id, owned: true });
  assert.equal(r.vipTitle, true);
  // A ranking title granted by hand is held outright, however the rankings fall.
  assert.equal(holders(ranked, roster).has(r.id), false);
  run('title', r, { titleId: ranked.id, owned: true });
  assert.deepEqual(r.titlesGranted, [ranked.id]);
  assert.equal(holders(ranked, roster).has(r.id), true);
  run('title', r, { titleId: ranked.id, owned: false });
  assert.deepEqual(r.titlesGranted, []);
  assert.equal(holders(ranked, roster).has(r.id), false);

  run('title', r, { titleId: flag.id, shown: false });
  assert.deepEqual(r.titles.hidden, [flag.id]);
  run('title', r, { titleId: flag.id, shown: true });
  assert.deepEqual(r.titles.hidden, []);
  run('title', r, { showAll: false });
  assert.equal(r.titles.showAll, false);
  run('title', r, { vip: false });
  assert.equal(r.vipTitle, false);
  assert.throws(() => run('title', r, { titleId: 99, owned: true }), /Không có danh hiệu/);
  assert.throws(() => run('title', r, {}), /Không có thay đổi/);
});

test('admin titles: every kind is grantable in bulk and earned ones unlock from role state', () => {
  const { definitions, holders } = require('../src/gameplay/titles.cjs');
  const r = role();
  assert.ok(definitions.length >= 14, `only ${definitions.length} titles`);
  // Three kinds, each represented.
  for (const kind of [d => d.value, d => d.earned, d => !d.value && !d.earned && !d.flag])
    assert.ok(definitions.some(kind), 'a title kind is missing');

  run('title', r, { all: true });
  assert.equal(r.vipTitle, true);
  assert.deepEqual(r.titlesGranted.sort((a, b) => a - b), definitions.filter(d => !d.flag).map(d => d.id));
  for (const d of definitions) assert.ok(holders(d, [r]).has(r.id), `${d.name} not held after granting all`);
  run('title', r, { all: false });
  assert.equal(r.vipTitle, false);
  assert.deepEqual(r.titlesGranted, []);

  // An earned title unlocks from the state it reads, with no hand-out at all.
  const bangChu = definitions.find(d => d.name === 'Bang Chủ');
  const leader = role({ id: 9, guildData: { id: 9, members: [{ id: 9, rank: 1 }] } });
  assert.ok(holders(bangChu, [leader]).has(leader.id));
  assert.ok(!holders(bangChu, [role({ id: 8 })]).has(8));

  // Predicates read optional state from modules that may not be wired, so a bare role is safe.
  for (const d of definitions) holders(d, [{ id: 1, level: 1, copper: 0 }]);
});

test('admin materials: every upgrade item the server consumes lands in the bag', () => {
  const { upgradeItems } = require('../src/admin/actions.cjs');
  const r = role({ inventory: { pages: 10, slots: [], cooldown: 0, originalCatalogVersion: 1 } });
  assert.ok(upgradeItems.length >= 20, `only ${upgradeItems.length} upgrade items`);
  // The ones gameplay reads by id must all be there, or hand-upgrading stalls.
  const rules = require('../data/mount-rules.json'), meridian = require('../data/meridian.json');
  for (const id of [...Object.values(rules.materials), rules.advanceCharm, rules.luckyItem, meridian.itemLuck, meridian.itemLongChau, meridian.itemHoThe])
    assert.ok(upgradeItems.some(d => d.id === id), `missing upgrade item ${id}`);
  run('material-pack', r, {});
  for (const d of upgradeItems) assert.ok(r.inventory.slots.some(it => it.id === d.id), `${d.name} not granted`);
  const small = role({ inventory: { pages: 10, slots: [], cooldown: 0, originalCatalogVersion: 1 } });
  run('material-pack', small, { count: 3 });
  assert.ok(small.inventory.slots.every(it => it.count === 3));
  assert.throws(() => run('material-pack', small, { count: 0 }), AdminError);
});

test('admin mounts: add respects stable size, remove returns mount gear to the bag', () => {
  const r = role();
  run('mount-add', r, { horseId: 12662, max: true });
  run('mount-add', r, { horseId: 12101 });
  assert.equal(r.mounts.list[0].grade, growth.rules.maxGrade);
  assert.equal(r.mounts.list[1].grade, 1);
  assert.notEqual(r.mounts.list[0].id, r.mounts.list[1].id);
  assert.throws(() => run('mount-add', r, { horseId: 12101 }), /đầy/);
  assert.throws(() => run('mount-add', role(), { horseId: 1 }), /Không có thú/);
  r.mounts.list[0].gear = [{ slot: 21, id: 900021, count: 1 }];
  r.mounts.rideId = r.mounts.list[0].id;
  run('mount-remove', r, { mountId: r.mounts.list[0].id });
  assert.equal(r.mounts.list.length, 1);
  assert.equal(r.mounts.rideId, 0);
  assert.equal(r.inventory.slots.find(it => it.id === 900021).slot, 100);
});

async function startServer(port, env) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mct-admin-')), state = path.join(dir, 'state.json');
  const child = spawn(process.execPath, ['server/index.cjs'], {
    env: { ...process.env, OPEN_LOGIN: '1', MYSQL_URL: '', REDIS_URL: '', ADMIN_REMOTE: '', ADMIN_LOCAL: '', PORT: String(port), STATE_FILE: state, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await once(child.stdout, 'data');
  const stop = async () => { if (child.exitCode === null) { const exit = once(child, 'exit'); child.kill(); await exit; } await fs.rm(dir, { recursive: true, force: true }); };
  return { child, state, stop };
}

test('admin panel is absent without ADMIN_TOKEN and with a short one', { timeout: 15000 }, async () => {
  for (const [port, token] of [[32191, ''], [32192, 'short']]) {
    const server = await startServer(port, { ADMIN_TOKEN: token });
    try {
      assert.equal((await fetch(`http://127.0.0.1:${port}/admin/`)).status, 404);
      assert.equal((await fetch(`http://127.0.0.1:${port}/admin-api/me`, { headers: { authorization: 'Bearer short' } })).status, 404);
    } finally { await server.stop(); }
  }
});

// Raw request, because fetch() does not let the caller choose the Host header.
function rawGet(port, route, headers) {
  return new Promise((resolve, reject) => {
    require('node:http').get({ host: '127.0.0.1', port, path: '/admin-api/' + route, headers }, res => {
      let data = ''; res.on('data', c => data += c); res.on('end', () => resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }));
    }).on('error', reject);
  });
}

test('ADMIN_LOCAL: no token on this machine, still guarded against other sites and remote clients', { timeout: 15000 }, async () => {
  const port = 32194, server = await startServer(port, { ADMIN_LOCAL: '1', ADMIN_TOKEN: '' });
  try {
    const ok = await rawGet(port, 'me', { host: `localhost:${port}`, 'x-vlcm-admin': '1' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.open, true);
    assert.equal((await rawGet(port, 'me', { host: `127.0.0.1:${port}`, 'x-vlcm-admin': '1' })).status, 200);
    assert.equal((await rawGet(port, 'me', { host: `localhost:${port}` })).status, 403); // no header: cross-site form/fetch
    assert.equal((await rawGet(port, 'me', { host: 'attacker.example', 'x-vlcm-admin': '1' })).status, 403); // DNS rebinding
    assert.equal((await rawGet(port, 'me', { host: `localhost:${port}`, 'x-vlcm-admin': '1', 'x-real-ip': '198.51.100.7' })).status, 403);

    const { token } = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ account: 'local' }) })).json();
    const { role } = await (await fetch(`http://127.0.0.1:${port}/api/role/create`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, name: 'Local', party: 1, head: 10 }) })).json();
    const res = await fetch(`http://127.0.0.1:${port}/admin-api/roles/${role.id}/basic`, { method: 'POST', headers: { 'x-vlcm-admin': '1', 'content-type': 'application/json' }, body: JSON.stringify({ level: 15 }) });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).role.level, 15);
  } finally { await server.stop(); }
  // Never without a token when remote access is allowed.
  const remote = await startServer(32195, { ADMIN_LOCAL: '1', ADMIN_REMOTE: '1', ADMIN_TOKEN: '' });
  try { assert.equal((await fetch('http://127.0.0.1:32195/admin/')).status, 404); }
  finally { await remote.stop(); }
});

test('admin HTTP: create and delete characters, lock an account out of the portal', { timeout: 20000 }, async () => {
  const port = 32196, base = `http://127.0.0.1:${port}`;
  const server = await startServer(port, { ADMIN_TOKEN: TOKEN });
  const admin = async (route, body) => {
    const res = await fetch(`${base}/admin-api/${route}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + TOKEN, 'x-vlcm-admin': '1', 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const portal = async (route, body) => {
    const res = await fetch(`${base}/lapi/${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  try {
    const account = 'lockme', password = 'correct-horse-battery';
    assert.equal((await portal('register', { account, password })).status, 200);

    // Create a character on that account straight from the panel.
    const created = await admin('role-create', { account, name: 'Tân Nhân', party: 2, head: 12, sex: 1 });
    assert.equal(created.status, 200, created.body.error);
    assert.equal(created.body.role.party, 2);
    assert.equal(created.body.role.head, 12);
    assert.equal((await admin('role-create', { account, name: 'Tân Nhân' })).status, 400); // name taken
    assert.equal((await admin('role-create', { account: 'nosuch', name: 'Ai Đó' })).status, 400);
    assert.equal((await admin('role-create', { account, name: '' })).status, 400);

    // The portal works until the account is locked, then stops on both paths.
    assert.equal((await portal('login', { account, password })).status, 200);
    assert.equal((await admin(`roles/${created.body.role.id}/account-lock`, { locked: true })).status, 200);
    assert.equal((await admin(`roles/${created.body.role.id}`)).body.role.accountLocked, true);
    const blocked = await portal('login', { account, password });
    assert.equal(blocked.status, 403);
    assert.match(blocked.body.error, /bị khóa/);
    assert.equal((await admin(`roles/${created.body.role.id}/account-lock`, { locked: false })).status, 200);
    assert.equal((await portal('login', { account, password })).status, 200);

    // Deleting needs the exact name and really removes the character.
    const id = created.body.role.id;
    assert.equal((await admin(`roles/${id}/delete`, { confirmName: 'wrong' })).status, 400);
    const gone = await admin(`roles/${id}/delete`, { confirmName: 'Tân Nhân' });
    assert.equal(gone.status, 200, gone.body.error);
    assert.equal(gone.body.deleted, true);
    assert.equal((await admin(`roles/${id}`)).status, 404);
    const saved = JSON.parse(await fs.readFile(server.state));
    assert.ok(!saved.roles.some(r => r.id === id));
    assert.ok(saved.accounts[account]);
  } finally { await server.stop(); }
});

test('admin HTTP: auth, loopback only, edits persist, online player refreshed or re-logged', { timeout: 20000 }, async () => {
  const port = 32193, base = `http://127.0.0.1:${port}`;
  const server = await startServer(port, { ADMIN_TOKEN: TOKEN });
  const sockets = [];
  const admin = async (route, body, headers = {}) => {
    const res = await fetch(`${base}/admin-api/${route}`, { method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + TOKEN, 'x-vlcm-admin': '1', 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const api = async (route, body) => (await fetch(`${base}/api/${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
  try {
    const page = await fetch(`${base}/admin/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal((await admin('me', null, { authorization: 'Bearer wrong-token-wrong-token' })).status, 401);
    assert.equal((await admin('me', null, { 'x-real-ip': '203.0.113.9' })).status, 403);
    assert.equal((await admin('me', null, { 'x-vlcm-admin': '' })).status, 403); // CSRF guard
    assert.equal((await admin('me', null, { authorization: '' })).status, 401);
    assert.equal((await admin('me')).body.open, false);
    const catalog = (await admin('catalog')).body;
    assert.ok(catalog.items.length > 50 && catalog.skills.length && catalog.mounts.length && catalog.scenes.length);

    const { token } = await api('login', { account: 'admintest' });
    const { role } = await api('role/create', { token, name: 'Admin Test', party: 1, head: 10 });
    assert.equal((await admin('roles?q=admin test')).body.roles[0].id, role.id);

    // Connect the player and enter the scene.
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`); sockets.push(ws);
    await once(ws, 'open');
    const packets = []; ws.on('message', b => packets.push(b));
    const hello = Buffer.alloc(8 + token.length);
    hello.writeUInt16BE(3); hello.writeUInt16BE(token.length, 2); hello.write(token, 4); hello.writeInt32BE(role.id, 4 + token.length);
    const frame = (id, body) => { const b = Buffer.alloc(6 + body.length); b.writeUInt16BE(b.length); b.writeInt32BE(id, 2); body.copy(b, 6); return b; };
    ws.send(frame(1, hello));
    const until = async fn => { for (let i = 0; i < 200; i++) { if (fn()) return; await delay(10); } throw Error('timed out'); };
    await until(() => packets.some(p => p.readInt32BE(2) === 102));
    const ready = Buffer.alloc(4); ready.writeInt32BE(20001); ws.send(frame(2, ready));
    await until(() => packets.some(p => p.readInt32BE(2) === 103));
    assert.equal((await admin(`roles/${role.id}`)).body.role.online, true);

    // Live edit: the client receives its new level (S113) and bag (S241) without reconnecting.
    packets.length = 0;
    const level = await admin(`roles/${role.id}/basic`, { level: 42, copper: 5000 });
    assert.equal(level.status, 200, level.body.error);
    const today = (await admin('economy')).body.days[0];
    assert.ok((today.created.admin || today.destroyed.admin) > 0, 'an admin money edit is in the ledger');
    await until(() => packets.some(p => p.readInt32BE(2) === 113 && p.readUInt16BE(6) === 42));
    assert.equal((await admin(`roles/${role.id}/item-add`, { itemId: 900001, count: 7 })).status, 200);
    await until(() => packets.some(p => p.readInt32BE(2) === 241));
    assert.equal(ws.readyState, WebSocket.OPEN);

    // A structural edit now lands live too: refresh() re-pushes the skill list (211/1212) instead of
    // kicking, so the socket has to stay open.
    packets.length = 0;
    assert.equal((await admin(`roles/${role.id}/skills`, { level: 30 })).status, 200);
    await until(() => packets.some(p => p.readInt32BE(2) === 211));
    assert.equal(ws.readyState, WebSocket.OPEN, 'a skill edit must not disconnect the player');

    // A rename is the one case that still does, because the client caches entity names.
    const closed = once(ws, 'close');
    assert.equal((await admin(`roles/${role.id}/basic`, { name: 'Admin Renamed' })).status, 200);
    const [code] = await closed;
    assert.equal(code, 4000);

    // Invalid input and unknown targets.
    assert.equal((await admin(`roles/${role.id}/basic`, { level: 500 })).status, 400);
    assert.equal((await admin(`roles/${role.id}/nope`, {})).status, 400);
    assert.equal((await admin('roles/999999')).status, 404);

    // Everything was flushed to the state file before each response.
    const saved = JSON.parse(await fs.readFile(server.state)).roles.find(r => r.id === role.id);
    assert.equal(saved.level, 42);
    assert.equal(saved.copper, 5000);
    assert.ok(saved.inventory.slots.some(it => it.id === 900001 && it.count >= 7));
    assert.ok(Object.values(saved.known).every(k => k.level === 30));
  } finally {
    for (const ws of sockets) ws.terminate();
    await server.stop();
  }
});

// ---- new quick-admin actions: achievements and bulk quest completion -----------------------------
const achCatalog = require('../src/gameplay/achievements.cjs').loadCatalog().rows;
const allTasks = require('../data/tasks.json');

test('admin achievement: grant one by id awards points + reward title, and clears', () => {
  const r = role();
  const withTitle = achCatalog.find(a => a.title) || achCatalog[0];
  const msg = run('achievement', r, { id: withTitle.id });
  assert.match(msg, /Đã trao thành tựu/);
  assert.ok(r.achievements.completed.includes(withTitle.id), 'marked completed');
  assert.equal(r.achievements.points, withTitle.point || 0, 'points awarded');
  if (withTitle.title) assert.ok(r.achievements.titles.includes(withTitle.title), 'reward title recorded');
  assert.throws(() => run('achievement', r, { id: withTitle.id }), AdminError, 'granting twice is refused');
  run('achievement', r, { id: withTitle.id, state: 'clear' });
  assert.ok(!r.achievements.completed.includes(withTitle.id), 'cleared');
  assert.equal(r.achievements.points, 0, 'points rolled back');
});

test('admin achievement: unlockAll completes the whole catalog, clearAll wipes it', () => {
  const r = role();
  const msg = run('achievement', r, { unlockAll: true });
  assert.match(msg, /Đã mở khóa/);
  assert.equal(r.achievements.completed.length, achCatalog.length, 'every achievement completed');
  assert.equal(r.achievements.points, achCatalog.reduce((s, a) => s + (a.point || 0), 0), 'all points summed');
  run('achievement', r, { clearAll: true });
  assert.equal(r.achievements.completed.length, 0, 'progress wiped');
});

test('admin task: completeAll marks every quest done; completeChain walks the premise chain', () => {
  const r = role();
  run('task', r, { completeAll: true });
  assert.equal(Object.keys(r.tasks.completed).length, allTasks.length, 'all quests completed');
  assert.equal(Object.keys(r.tasks.active).length, 0, 'none left active');

  // Pick a quest that sits at the end of a premise chain and complete only up to it.
  const r2 = role();
  const chained = allTasks.find(d => d.premise && allTasks.some(p => p.id === d.premise));
  const msg = run('task', r2, { completeChain: true, taskId: chained.id });
  assert.match(msg, /Đã hoàn thành chuỗi/);
  assert.ok(r2.tasks.completed[chained.id], 'the target is completed');
  assert.ok(r2.tasks.completed[chained.premise], 'its premise is completed too');
});

test('admin weapon: grant, edit and take back ám khí, cung and the Đan Điền gate', () => {
  const { weaponSummary } = require('../src/admin/actions.cjs');
  const r = role();
  assert.deepEqual([weaponSummary(r).hidden.id, weaponSummary(r).bow.id, weaponSummary(r).dantian.unlocked], [0, 0, false]);
  // First grant: bậc 1, switched on like the quest reward.
  assert.match(run('weapon', r, { kind: 'hidden' }), /Kim Tiền Tiêu/);
  assert.deepEqual([r.weapon.hidden.id, r.weapon.hidden.use], [1, true]);
  // Edits are validated before anything changes.
  assert.throws(() => run('weapon', r, { kind: 'hidden', id: 29 }), AdminError);
  assert.throws(() => run('weapon', r, { kind: 'hidden', id: 3, luck: 9999 }), /May mắn|may mắn/);
  assert.throws(() => run('weapon', r, { kind: 'hidden', id: 3, unsealed: true }), /phẩm 7/);
  assert.equal(r.weapon.hidden.id, 1, 'refused edits leave the role alone');
  run('weapon', r, { kind: 'hidden', id: 28, progress: 1200, use: false, attr: true, unsealed: true });
  assert.deepEqual([r.weapon.hidden.id, r.weapon.hidden.progress, r.weapon.hidden.use, r.weapon.hidden.attr, r.weapon.hidden.unsealed], [28, 1200, false, true, true]);
  assert.equal(weaponSummary(r).hidden.name, 'Khổng Tước Linh');
  run('weapon', r, { kind: 'hidden', id: 0 });
  assert.deepEqual([r.weapon.hidden.id, r.weapon.hidden.attr, r.weapon.hidden.unsealed], [0, false, false]);
  // A grant does not mark quest 508 handled, so the quest still pays out after a removal.
  assert.equal(r.weapon.hidden.questDone, undefined);

  run('weapon', r, { kind: 'bow', id: 8 });
  assert.equal(r.weapon.bow.id, 8);
  assert.throws(() => run('weapon', r, { kind: 'bow', id: 9 }), AdminError);
  run('weapon', r, { kind: 'bow', id: 0 });
  assert.equal(r.weapon.bow.id, 0);

  assert.throws(() => run('weapon', r, { kind: 'dantian' }), AdminError);
  run('weapon', r, { kind: 'dantian', unlocked: true });
  assert.equal(r.dantian.unlocked, true);
  run('weapon', r, { kind: 'dantian', unlocked: false });
  assert.equal(r.dantian.unlocked, false);
  assert.throws(() => run('weapon', r, { kind: 'xiao' }), /không hợp lệ/);
});

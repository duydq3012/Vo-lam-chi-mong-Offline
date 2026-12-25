// Admin edits on one character. Each action validates its input, mutates the role in place and
// returns a Vietnamese summary for the panel. Every action is `live`: app.cjs's refresh() re-pushes
// every state packet the client holds, using the same pushes each subsystem already makes when the
// player changes that thing themselves, so an edit lands in a running game. Only an action that sets
// ctx.relogin still kicks — today that is a rename alone, because the client caches entity names.
// Callers run gameplay.init(role) first, then persist with save() and refresh or kick the client.
const { MAX_LEVEL, requiredExp } = require('../gameplay/progression.cjs');
const growth = require('../gameplay/mount-growth.cjs');
const meridianState = require('../gameplay/meridian.cjs');
const meridianCfg = require('../../data/meridian.json');
const tasksState = require('../gameplay/tasks.cjs');
const dckState = require('../gameplay/dck.cjs');
const duguState = require('../gameplay/dugu.cjs');
const gl18State = require('../gameplay/gl18.cjs');
const amuletState = require('../gameplay/amulet.cjs');
const feastState = require('../gameplay/feast.cjs');
// Newer-build 29ee050459b0 ADD-SAFE modules; editors for their persistent role state.
const honHoanState = require('../gameplay/hon-hoan.cjs');
const lucLongState = require('../gameplay/luc-long.cjs');
const thienPhuState = require('../gameplay/thien-phu.cjs');
const yuanpanState = require('../gameplay/yuanpan.cjs');
const vanBaoState = require('../gameplay/van-bao.cjs');
// Mirrored-build features read out of this client's chunks.
const biguanState = require('../gameplay/biguan.cjs');
const voiceState = require('../gameplay/voice.cjs');
// Ám khí / cung (quest 508 / 509 in-game) and the Đan Điền quest gate (quest 510).
const weaponState = require('../gameplay/weapon.cjs');
const dantianState = require('../gameplay/dantian.cjs');
const partyChangeRules = require('../../data/party-change.json');
const kungfuTable = require('../../../resolved-data/client-data/kungfu.json');
const itemBuffRules = require('../gameplay/item-buffs.cjs');
const { definitions: titleDefinitions } = require('../gameplay/titles.cjs');
const { loadCatalog: loadAchievementCatalog } = require('../gameplay/achievements.cjs');
const skills = require('../../data/skills.json');
const mountModels = require('../../data/mount-models.json');
const { itemDefinitions, presetTail, fits, bodyPosition } = require('../gameplay/inventory.cjs');
const equipUpgrade = require('../gameplay/equip-upgrade.cjs');
const { isBrokenGear } = require('../gameplay/item-rules.cjs');
const { makeVip, maxMeridian, growMount, learnable, grantable, SKILL_GROUPS, VIP_GEAR } = require('./vip.cjs');

const MONEY_MAX = 1e12;
const MAX_PAGES = 10;
const MAX_COUNT = 9999;
// Worn character gear sits in slots 1..20; mount gear in 21..31 (inventory.mountGear).
const CHAR_SLOTS = 21;
const MOUNT_SLOT_MAX = 31;
// Verified stances of the Dịch Cân Kinh training table (server/config/skill-effects.json, 90001).
const TRAINING_STANCES = [6, 7, 8, 9, 10, 11, 12];
// The four potential points, named for what gameplay/progression actually spends them on, because
// the original attribute names are not in the captured data.
const POINT_NAMES = ['tấn công', 'phòng thủ', 'chí mạng và né tránh', 'sinh lực, nội lực và thể lực'];
const HEAD_MIN = 10, HEAD_MAX = 39; // packet 1200 accepts exactly this range
const GUILD_RANKS = ['Bang chúng', 'Bang chủ', 'Phó bang chủ', 'Đường chủ', 'Hộ pháp', 'Tinh anh'];
const GUILD_MAX_MEMBERS = 50;
const GUILD_NAME = /^[\p{L}\p{N} ]{2,6}$/u;
const taskDefinitions = (() => {
  try { return require('../../data/tasks.json'); } catch { return []; }
})();
const taskById = new Map(taskDefinitions.map(d => [d.id, d]));
const skillById = new Map(skills.map(s => [s.id, s]));
const itemById = new Map(itemDefinitions.map(d => [d.id, d]));
const groupByKey = new Map(SKILL_GROUPS.map(g => [g.key, g]));
// The VIP set, resolved through the item catalog so every piece carries its kind and position.
const vipSet = range => VIP_GEAR.filter(g => range(g.position)).map(g => itemById.get(g.id)).filter(Boolean);
const charSet = vipSet(p => p >= 1 && p < CHAR_SLOTS);
const mountSet = vipSet(p => p >= CHAR_SLOTS && p <= MOUNT_SLOT_MAX);

// Wearable sets the catalog actually contains, each derived from it rather than listed by hand, so
// new definitions join their set on their own. One piece per slot: when a set offers several for the
// same slot, the strongest wins.
// Character body gear (inventory.cjs bodyPosition: the client body slots 1-14, 17, 18). Bows and Động Tiêu also sit in 19 but
// are the weapon panel's items (equip-upgrade wearable() leaves them out), so no set wears them.
const wearable = d => d.kind === 2 && bodyPosition(d.position) && equipUpgrade.wearable({ id: d.id });
const power = d => (d.attack || 0) + (d.defence || 0) + (d.hp || 0) + (d.crit || 0) + (d.dodge || 0);
function bySlot(rows) {
  const best = new Map();
  // One piece per slot, the strongest. Forge-based gear (e.g. publisher prestige equipment) can carry
  // zero base power — its strength is in preset stars/opts — so keep the first seen for a slot and only
  // replace it when a strictly stronger piece appears, rather than requiring power > 0.
  for (const d of rows) { const prev = best.get(d.position); if (!prev || power(d) > power(prev)) best.set(d.position, d); }
  return [...best.values()].sort((a, b) => a.position - b.position);
}
// Danh vọng gear: exactly the character pieces the prestige shop sells (client-data/prestige.json,
// cấp 40). Its mount pieces 121301-124301 sit in 21-24 and belong to the mount tab.
const prestigeIds = new Set(require('../../../resolved-data/client-data/prestige.json').shop.map(row => row.item));
// The base gear tiers (positions 1-12: weapon, second weapon, clothes, wrists, belt, shoes, hat,
// necklace, ring, bracelet, amulet, cloak; ids 1PP T S x). Weapons and clothes are sect-bound, so a tier
// set is picked per character with the client's own wear rule (inventory.cjs fits) on its sect/gender.
const TIERS = [1, 20, 40, 60, 80, 100, 120];
// The id spells the slot and the tier: 1 PP T xx, e.g. 101511 = position 01, tier 5 (cấp 80).
const tierPieces = tier => itemDefinitions.filter(d => wearable(d) && d.position <= 12 && d.limitGrade === tier &&
  Math.floor(d.id / 1000) === 100 + d.position && Math.floor(d.id / 100) % 10 === TIERS.indexOf(tier) + 1);
const GEAR_SETS = [
  { key: 'vip', name: 'Chí Tôn', pick: () => charSet },
  { key: 'prestige', name: 'Danh vọng (cấp 40)', pick: defs => bySlot(defs.filter(d => wearable(d) && prestigeIds.has(d.id))) },
  // Ngọc bội cưới: wedding.json's jades are the only definitions in slots 15 and 16.
  { key: 'jade', name: 'Ngọc bội phu thê', pick: defs => bySlot(defs.filter(d => d.kind === 2 && [15, 16].includes(d.position))) },
  { key: 'starter', name: 'Tân thủ (local)', pick: defs => bySlot(defs.filter(d => wearable(d) && /\(local\)$/.test(d.name))) },
  // A tier the catalog has no pieces for (no publisher layer) is left out.
  ...TIERS.filter(tier => tierPieces(tier).length).map(tier => {
    const pieces = tierPieces(tier);
    // `rows` (the catalog summary) is the set as a Thiếu Lâm (party 1) character sees it.
    const forRole = r => bySlot(pieces.filter(d => fits(d, { level: Infinity, party: r.party || 0, sex: r.sex || 0 })));
    return { key: `tier-${tier}`, name: `Trang bị cấp ${tier} (theo phái)`, pick: () => forRole({ party: 1 }), forRole };
  }),
];
const gearSets = new Map(GEAR_SETS.map(s => [s.key, { ...s, rows: s.pick(itemDefinitions) }]));

// Vật phẩm nâng cấp: exactly the items this server consumes when a player upgrades by hand. Taken
// from the live configs, so the list cannot drift away from what gameplay actually accepts.
const upgradeItems = [...new Set([
  // Kinh mạch (meridian.cjs): node rewards, luck stones, Long Châu, Chân Long Hộ Thể, Bế Quan.
  ...meridianCfg.items.map(i => i.id),
  meridianCfg.itemLuck, meridianCfg.itemLuckDragon, meridianCfg.itemLongChau, meridianCfg.itemHoThe,
  // Thú cưỡi (mounts.cjs): practice materials, advance charm, luck stones, pills and feed.
  ...Object.values(growth.rules.materials), growth.rules.advanceCharm, growth.rules.luckyItem,
  growth.rules.spiritCraftItem, 1218, 1224, 9120, 1227, 900020, 900025,
  // Túi, độ bền, hồi thành (inventory.cjs).
  1013, 9249, 1018, 1019,
  // Bang hội (guild.cjs): Bang Chủ Lệnh plus the four contribution tokens.
  1209, 2031, 2032, 2033, 2034,
  // Ấn Lăng Ba (jump-appearance.cjs) and the recovery drugs used by auto-supply.
  990403, 990404, 900001, 900002, 2014, 2015, 2016,
])].map(id => itemById.get(id)).filter(Boolean);

class AdminError extends Error {}

function int(value, min, max, label) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new AdminError(`${label}: cần số nguyên từ ${min.toLocaleString('vi-VN')} đến ${max.toLocaleString('vi-VN')}.`);
  return n;
}
const pointsAllowance = level => 10 + 5 * (level - 1);
const bagEnd = r => 100 + r.inventory.pages * 30;
function freeSlot(r) {
  for (let s = 100; s < bagEnd(r); s++) if (!r.inventory.slots.some(it => it.slot === s)) return s;
  return null;
}
const itemName = id => itemById.get(id)?.name || `#${id}`;
// Text off the admin panel, normalized like every string guild.cjs and friends read off the wire.
const text = value => String(value ?? '').normalize('NFC').trim();
const mountName = horseId => mountModels[horseId]?.[0] || `#${horseId}`;
// Free bag slots. Checked before a multi-piece move so a full bag cannot leave it half done.
const room = r => bagEnd(r) - 100 - r.inventory.slots.filter(it => it.slot >= 100).length;
function needRoom(r, count) {
  if (room(r) < count) throw new AdminError(`Túi cần ${count} ô trống để nhận trang bị cũ.`);
}
// Moves an item to the first free bag slot. Throws when the bag has no room left.
function toBag(r, it) {
  const slot = freeSlot(r);
  if (slot === null) throw new AdminError('Túi đầy, không còn chỗ để nhận vật phẩm.');
  it.slot = slot;
  return it;
}
function findMount(r, value, label = 'Mã thú') {
  const m = r.mounts.list.find(v => v.id === int(value, 1, 2 ** 31 - 1, label));
  if (!m) throw new AdminError('Không tìm thấy thú cưỡi này.');
  growth.prepare(m);
  return m;
}

// Level, experience, potential points, money, zhenqi, bag pages, name.
function basic(r, b, ctx) {
  const { roles } = ctx, done = [];
  if (b.name !== undefined) {
    const name = String(b.name).trim();
    if (!name || name.length > 24 || /[\u0000-\u001f\u007f]/.test(name)) throw new AdminError('Tên: 1–24 ký tự, không chứa ký tự điều khiển.');
    if (name !== r.name) {
      if (roles().some(o => o !== r && o.name.toLowerCase() === name.toLowerCase())) throw new AdminError(`Tên "${name}" đã có nhân vật khác dùng.`);
      r.name = name; done.push(`tên → ${name}`);
      ctx.relogin = true; // the client caches its own name and other players' names
    }
  }
  if (b.level !== undefined) {
    const level = int(b.level, 1, MAX_LEVEL, 'Cấp');
    if (level !== r.level) {
      r.level = level;
      // Potential points follow the level: 10 at level 1, +5 per level. Spent points survive unless the
      // new level cannot pay for them.
      const spent = r.points.reduce((a, n) => a + n, 0), allowance = pointsAllowance(level);
      if (spent > allowance) { r.points = [0, 0, 0, 0]; r.free = allowance; done.push('điểm tiềm năng đã phân bổ được trả lại'); }
      else r.free = allowance - spent;
      done.push(`cấp → ${level}`);
    }
    r.exp = Math.min(r.exp || 0, requiredExp(r.level));
  }
  if (b.exp !== undefined) { r.exp = int(b.exp, 0, requiredExp(r.level), 'EXP'); done.push(`EXP → ${r.exp}`); }
  if (b.free !== undefined) { r.free = int(b.free, 0, 1_000_000, 'Điểm tiềm năng'); done.push(`điểm tiềm năng → ${r.free}`); }
  if (b.copper !== undefined) { r.copper = int(b.copper, 0, MONEY_MAX, 'Đồng'); done.push(`đồng → ${r.copper}`); }
  if (b.gold !== undefined) { r.wallet.gold = int(b.gold, 0, MONEY_MAX, 'TPoint'); done.push(`TPoint → ${r.wallet.gold}`); }
  if (b.locked !== undefined) { r.wallet.locked = int(b.locked, 0, MONEY_MAX, 'TPoint khóa'); done.push(`TPoint khóa → ${r.wallet.locked}`); }
  if (b.zhenqi !== undefined) { r.zhenqi.now = int(b.zhenqi, 0, r.zhenqi.max, 'Chân khí'); done.push(`chân khí → ${r.zhenqi.now}`); }
  if (b.pages !== undefined) {
    const pages = int(b.pages, 1, MAX_PAGES, 'Số trang túi');
    const last = Math.max(99, ...r.inventory.slots.map(it => it.slot));
    if (100 + pages * 30 <= last) throw new AdminError('Không thu nhỏ túi được: còn vật phẩm ở các trang sau.');
    r.inventory.pages = pages; done.push(`túi → ${pages} trang`);
  }
  if (!done.length) throw new AdminError('Không có thay đổi nào.');
  return 'Đã cập nhật: ' + done.join(', ') + '.';
}

function resetPoints(r) {
  r.points = [0, 0, 0, 0];
  r.free = pointsAllowance(r.level);
  return `Đã trả lại toàn bộ điểm tiềm năng (${r.free} điểm).`;
}

// Spend the four potential points directly instead of only handing them back.
function setPoints(r, b) {
  if (!Array.isArray(b.points) || b.points.length !== 4) throw new AdminError('Cần đủ 4 giá trị điểm tiềm năng.');
  const allowance = pointsAllowance(r.level);
  const values = b.points.map((v, i) => int(v, 0, allowance, `Điểm ${POINT_NAMES[i]}`));
  const total = values.reduce((a, n) => a + n, 0);
  if (total > allowance) throw new AdminError(`Cấp ${r.level} chỉ có ${allowance} điểm tiềm năng, đã phân bổ ${total}.`);
  r.points = values;
  r.free = allowance - total;
  return `Điểm tiềm năng → ${values.map((n, i) => `${POINT_NAMES[i]} ${n}`).join(', ')}; còn ${r.free} chưa dùng.`;
}

// Ngoại hình: the head avatar the client accepts (packet 1200) and the character's sex.
function appearance(r, b) {
  const done = [];
  if (b.head !== undefined) { r.head = int(b.head, HEAD_MIN, HEAD_MAX, 'Kiểu đầu'); done.push(`kiểu đầu → ${r.head}`); }
  if (b.sex !== undefined) {
    const sex = int(b.sex, 0, 1, 'Giới tính');
    if (sex !== r.sex) { r.sex = sex; done.push(`giới tính → ${sex === 0 ? 'nam' : 'nữ'}`); }
  }
  if (!done.length) throw new AdminError('Không có thay đổi nào.');
  return 'Đã cập nhật ngoại hình: ' + done.join(', ') + '.';
}

// Nhiệm vụ: hand a quest out, mark its objectives done, complete it or clear it. Objectives counted
// from the bag (kind 3) or the stable (kind 8) are recomputed by tasks.cjs, so they are not forced.
function task(r, b) {
  const s = tasksState.init(r);
  if (b.clearAll) {
    const n = Object.keys(s.active).length + Object.keys(s.completed).length;
    if (!n) throw new AdminError('Nhân vật chưa nhận nhiệm vụ nào.');
    r.tasks = { active: {}, completed: {} };
    return `Đã xóa toàn bộ ${n} nhiệm vụ đang làm và đã hoàn thành.`;
  }
  if (b.completeAll) {
    let n = 0;
    for (const def of taskDefinitions) if (!s.completed[def.id]) { delete s.active[def.id]; s.completed[def.id] = Date.now(); n++; }
    return `Đã đánh dấu hoàn thành toàn bộ ${n} nhiệm vụ còn lại (không trao thưởng).`;
  }
  if (b.completeChain) {
    const target = taskById.get(int(b.taskId, 1, 2 ** 31 - 1, 'Mã nhiệm vụ'));
    if (!target) throw new AdminError('Không có nhiệm vụ này trong danh mục.');
    // Walk the premise links back from the target, marking the whole chain completed.
    const chain = []; const seen = new Set();
    for (let d = target; d && !seen.has(d.id); d = d.premise ? taskById.get(d.premise) : null) { seen.add(d.id); chain.push(d); }
    let n = 0;
    for (const d of chain) if (!s.completed[d.id]) { delete s.active[d.id]; s.completed[d.id] = Date.now(); n++; }
    return `Đã hoàn thành chuỗi ${chain.length} nhiệm vụ tới ${target.name} (${n} mới, không trao thưởng).`;
  }
  const d = taskById.get(int(b.taskId, 1, 2 ** 31 - 1, 'Mã nhiệm vụ'));
  if (!d) throw new AdminError(`Không có nhiệm vụ này trong danh mục gốc (${taskDefinitions.length} nhiệm vụ đã bắt được).`);
  const state = String(b.state || '');
  if (state === 'active' || state === 'ready') {
    delete s.completed[d.id];
    s.active[d.id] = { counts: d.objectives.map(v => state === 'ready' ? v.need : 0) };
    return state === 'ready'
      ? `Đã giao ${d.name} và đánh dấu xong mục tiêu${d.objectives.some(v => [3, 8].includes(v.kind)) ? ' (trừ mục tiêu nộp vật phẩm hoặc thú cưỡi, server tự đếm lại)' : ''}.`
      : `Đã giao nhiệm vụ ${d.name}.`;
  }
  if (state === 'completed') {
    delete s.active[d.id];
    s.completed[d.id] = Date.now();
    return `Đã đánh dấu ${d.name} là hoàn thành (không trao thưởng).`;
  }
  if (state === 'clear') {
    if (!s.active[d.id] && !s.completed[d.id]) throw new AdminError(`Nhân vật chưa nhận ${d.name}.`);
    delete s.active[d.id]; delete s.completed[d.id];
    return `Đã xóa nhiệm vụ ${d.name} khỏi nhân vật.`;
  }
  throw new AdminError('Trạng thái nhiệm vụ không hợp lệ.');
}

// Bang hội: guild.cjs keeps a guild on its founder's role and members by role id, so every edit here
// goes through whichever role owns the guild this character belongs to.
function guild(r, b, { roles }) {
  const all = () => roles().map(v => v.guildData).filter(Boolean);
  const own = () => all().find(g => g.members.some(m => m.id === r.id));
  const g = own(), me = g?.members.find(m => m.id === r.id);
  const mode = String(b.mode || '');

  if (mode === 'create') {
    if (g) throw new AdminError(`${r.name} đang ở bang ${g.name}, hãy rời bang trước.`);
    // guild.cjs normalizes every string it reads off the wire, so an accented name counts the same
    // here as it does in game: "Thiên" is five letters, not five letters plus a combining mark.
    const name = text(b.name), flagName = b.flagName === undefined ? name : text(b.flagName);
    if (!GUILD_NAME.test(name)) throw new AdminError('Tên bang: 2–6 ký tự chữ, số hoặc khoảng trắng.');
    if (!GUILD_NAME.test(flagName)) throw new AdminError('Tên cờ: 2–6 ký tự chữ, số hoặc khoảng trắng.');
    if (all().some(x => x.name === name)) throw new AdminError(`Bang "${name}" đã tồn tại.`);
    r.guildData = {
      id: r.id, name, notice: text(b.notice).slice(0, 200), flagName,
      flagImg: int(b.flagImg ?? 1, 1, 4, 'Mẫu cờ'), at: Date.now(), autoJoin: b.autoJoin === true,
      copper: 0, applies: [], members: [{ id: r.id, rank: 1, title: '', gong: 0, copper: 0, at: Date.now() }],
    };
    return `Đã lập bang ${name} với ${r.name} làm bang chủ (miễn phí, không tốn Bang Chủ Lệnh).`;
  }

  if (mode === 'join') {
    if (g) throw new AdminError(`${r.name} đang ở bang ${g.name}, hãy rời bang trước.`);
    const target = all().find(x => x.id === int(b.guildId, 1, 2 ** 31 - 1, 'Mã bang'));
    if (!target) throw new AdminError('Không tìm thấy bang này.');
    if (target.members.length >= GUILD_MAX_MEMBERS) throw new AdminError(`Bang ${target.name} đã đủ ${GUILD_MAX_MEMBERS} thành viên.`);
    target.applies = target.applies.filter(a => a.id !== r.id);
    target.members.push({ id: r.id, rank: 0, title: '', gong: 0, copper: 0, at: Date.now() });
    return `Đã đưa ${r.name} vào bang ${target.name}.`;
  }

  if (!g) throw new AdminError(`${r.name} chưa vào bang nào.`);

  if (mode === 'disband') {
    const name = g.name, count = g.members.length;
    for (const v of roles()) if (v.guildData?.id === g.id) delete v.guildData;
    return `Đã giải tán bang ${name} (${count} thành viên).`;
  }
  if (mode === 'leave') {
    g.members = g.members.filter(m => m.id !== r.id);
    if (!g.members.length) { for (const v of roles()) if (v.guildData?.id === g.id) delete v.guildData; return `${r.name} đã rời bang ${g.name}; bang không còn ai nên đã giải tán.`; }
    if (me.rank === 1) g.members[0].rank = 1;
    return `${r.name} đã rời bang ${g.name}${me.rank === 1 ? `; chức bang chủ chuyển cho nhân vật #${g.members[0].id}` : ''}.`;
  }
  if (mode === 'rank') {
    const rank = int(b.rank, 0, 5, 'Chức vụ');
    if (rank === 1) for (const m of g.members) if (m.rank === 1 && m !== me) m.rank = 0; // one leader only
    me.rank = rank;
    return `${r.name} → ${GUILD_RANKS[rank]} của bang ${g.name}.`;
  }
  if (mode === 'title') {
    me.title = text(b.title).slice(0, 6);
    return me.title ? `Chức danh trong bang → ${me.title}.` : 'Đã xóa chức danh trong bang.';
  }
  if (mode === 'gong') {
    me.gong = int(b.gong, 0, 1_000_000, 'Bang cống');
    return `Bang cống của ${r.name} → ${me.gong.toLocaleString('vi-VN')}.`;
  }
  if (mode === 'treasury') {
    g.copper = int(b.copper, 0, MONEY_MAX, 'Quỹ bang');
    return `Quỹ bang ${g.name} → ${g.copper.toLocaleString('vi-VN')} đồng.`;
  }
  if (mode === 'notice') {
    g.notice = text(b.notice).slice(0, 200);
    return `Đã cập nhật thông báo bang ${g.name}.`;
  }
  if (mode === 'auto-join') {
    g.autoJoin = b.autoJoin === true;
    return `Bang ${g.name} → ${g.autoJoin ? 'tự duyệt người xin vào' : 'duyệt tay người xin vào'}.`;
  }
  throw new AdminError('Thao tác bang hội không hợp lệ.');
}

function refuseBroken(d) {
  if (isBrokenGear(d)) throw new AdminError(`${d.name} (ID ${d.id}) bị lỗi chỉ số quá lớn, không được phát.`);
}

// Into the bag (stacking like a purchase), or worn directly for character gear.
function addItem(r, b, { grant }) {
  const d = itemById.get(int(b.itemId, 1, 2 ** 31 - 1, 'Mã vật phẩm'));
  if (!d) throw new AdminError('Không có vật phẩm này trong danh mục.');
  refuseBroken(d);
  if (b.equip) {
    if (!wearable(d)) throw new AdminError(`${d.name} không phải trang bị nhân vật, không mặc trực tiếp được.`);
    const old = r.inventory.slots.find(it => it.slot === d.position);
    if (old) {
      const slot = freeSlot(r);
      if (slot === null) throw new AdminError('Túi đầy, không còn chỗ cho trang bị đang mặc.');
      old.slot = slot;
    }
    r.inventory.slots.push({ slot: d.position, id: d.id, count: 1, ...presetTail(d) });
    return `Đã mặc ${d.name}${old ? `; ${itemName(old.id)} chuyển vào túi` : ''}.`;
  }
  const count = int(b.count ?? 1, 1, MAX_COUNT, 'Số lượng');
  if (!grant(r, d.id, count)) throw new AdminError('Túi đồ không đủ chỗ.');
  return `Đã thêm ${count} × ${d.name} vào túi.`;
}

// Fills the bag with every upgrade material, so the player can do the upgrading by hand in game.
function addMaterials(r, b, { grant }) {
  const asked = b.count === undefined ? 0 : int(b.count, 1, MAX_COUNT, 'Số lượng');
  const given = [], missing = [];
  for (const d of upgradeItems) {
    const count = Math.min(asked || (d.stack || 99), MAX_COUNT);
    if (grant(r, d.id, count)) given.push(d); else missing.push(d);
  }
  if (!given.length) throw new AdminError('Túi đồ không còn chỗ cho vật phẩm nâng cấp.');
  return `Đã thêm ${given.length} loại vật phẩm nâng cấp vào túi` +
    (missing.length ? `; túi hết chỗ cho ${missing.length} loại (${missing.slice(0, 3).map(d => d.name).join(', ')}${missing.length > 3 ? '…' : ''})` : '') + '.';
}

// Remove a bag or worn item, or only `count` of a stack.
function removeItem(r, b) {
  const slot = int(b.slot, 0, 10_000, 'Ô');
  const it = r.inventory.slots.find(v => v.slot === slot);
  if (!it) throw new AdminError('Ô này đang trống.');
  const count = b.count === undefined ? it.count : int(b.count, 1, it.count, 'Số lượng');
  it.count -= count;
  if (it.count <= 0) r.inventory.slots = r.inventory.slots.filter(v => v !== it);
  return `Đã xóa ${count} × ${itemName(it.id)}.`;
}

// One whole group of skills at one level (default: every group but phu thê), one skill's level, or
// forget one skill (level 0).
function setSkills(r, b) {
  if (b.skillId === undefined) {
    const level = int(b.level ?? MAX_LEVEL, 1, MAX_LEVEL, 'Cấp kỹ năng');
    const key = b.group === undefined ? 'all' : String(b.group);
    const group = groupByKey.get(key);
    if (!group && key !== 'all') throw new AdminError('Nhóm kỹ năng không hợp lệ.');
    const list = group ? grantable(r).filter(s => group.tabs.includes(s.tab)) : learnable(r);
    if (!list.length) throw new AdminError('Nhóm này không có kỹ năng nào cho nhân vật.');
    for (const s of list) r.known[s.id] = { level, slot: r.known[s.id]?.slot || 0 };
    return `Đã học ${list.length} kỹ năng ${group ? group.name : 'phái, Giang Hồ và khác'} ở cấp ${level}.`;
  }
  const s = skillById.get(int(b.skillId, 1, 2 ** 31 - 1, 'Mã kỹ năng'));
  if (!s || !grantable(r).includes(s)) throw new AdminError('Kỹ năng này không thuộc phái của nhân vật.');
  const level = int(b.level, 0, MAX_LEVEL, 'Cấp kỹ năng');
  if (level === 0) { delete r.known[s.id]; return `Đã xóa kỹ năng ${s.name}.`; }
  r.known[s.id] = { level, slot: r.known[s.id]?.slot || 0 };
  return `${s.name} → cấp ${level}.`;
}

// Wears a whole set (default: Chí Tôn across the 14 character slots; a tier set is picked for the
// character's own sect), or strips every worn piece into the bag. Admin override: the level is not checked.
function charGear(r, b) {
  const inv = r.inventory;
  if (b.clear) {
    const worn = inv.slots.filter(it => it.slot < CHAR_SLOTS);
    if (!worn.length) throw new AdminError('Nhân vật chưa mặc trang bị nào.');
    needRoom(r, worn.length);
    for (const it of worn) toBag(r, it);
    return `Đã cởi ${worn.length} trang bị vào túi.`;
  }
  const set = gearSets.get(b.set === undefined ? 'vip' : String(b.set));
  if (!set) throw new AdminError('Không có bộ trang bị này.');
  const rows = set.forRole ? set.forRole(r) : set.rows;
  if (!rows.length) throw new AdminError(`Bộ ${set.name} chưa có trang bị nào trong danh mục.`);
  rows.forEach(refuseBroken);
  const pending = rows.filter(g => inv.slots.find(it => it.slot === g.position)?.id !== g.id);
  needRoom(r, pending.filter(g => inv.slots.some(it => it.slot === g.position)).length);
  let worn = 0, moved = 0;
  for (const g of pending) {
    const old = inv.slots.find(it => it.slot === g.position);
    if (old) { toBag(r, old); moved++; }
    // Same fresh instance a purchase makes: the definition's preset forge state comes along.
    inv.slots.push({ slot: g.position, id: g.id, count: 1, ...presetTail(g) });
    worn++;
  }
  if (!worn) throw new AdminError(`Nhân vật đã mặc đủ bộ ${set.name}.`);
  return `Đã mặc ${worn} trang bị bộ ${set.name}${moved ? `; ${moved} món cũ chuyển vào túi` : ''}.`;
}

// Mount gear: one piece straight from the catalog, or the whole Chí Tôn mount set.
function addMountGear(r, b) {
  const m = findMount(r, b.mountId);
  const pieces = b.set ? mountSet : [itemById.get(int(b.itemId, 1, 2 ** 31 - 1, 'Mã trang bị thú'))];
  if (pieces.some(d => !d)) throw new AdminError('Không có vật phẩm này trong danh mục.');
  if (pieces.some(d => d.kind !== 2 || !(d.position >= CHAR_SLOTS && d.position <= MOUNT_SLOT_MAX)))
    throw new AdminError('Vật phẩm này không phải trang bị thú cưỡi.');
  pieces.forEach(refuseBroken);
  const pending = pieces.filter(d => m.gear.find(v => v.slot === d.position)?.id !== d.id);
  needRoom(r, pending.filter(d => m.gear.some(v => v.slot === d.position)).length);
  let put = 0, moved = 0;
  for (const d of pending) {
    const old = m.gear.find(v => v.slot === d.position);
    if (old) { m.gear = m.gear.filter(v => v !== old); r.inventory.slots.push(toBag(r, { ...old })); moved++; }
    m.gear.push({ slot: d.position, id: d.id, count: 1 });
    put++;
  }
  if (!put) throw new AdminError(`${mountName(m.horseId)} đã mang đủ bộ trang bị này.`);
  return `Đã gắn ${put} trang bị cho ${mountName(m.horseId)}${moved ? `; ${moved} món cũ về túi` : ''}.`;
}

function removeMountGear(r, b) {
  const m = findMount(r, b.mountId);
  const gear = b.all ? m.gear.slice() : m.gear.filter(v => v.slot === int(b.slot, CHAR_SLOTS, MOUNT_SLOT_MAX, 'Ô trang bị thú'));
  if (!gear.length) throw new AdminError('Thú cưỡi này không có trang bị ở ô đã chọn.');
  needRoom(r, gear.length);
  for (const it of gear) r.inventory.slots.push(toBag(r, { ...it }));
  m.gear = m.gear.filter(v => !gear.includes(v));
  return `Đã tháo ${gear.length} trang bị của ${mountName(m.horseId)} vào túi.`;
}

// Grows one mount, or every mount in the stable, to the ceiling of the local growth rules.
function maxMount(r, b) {
  const list = b.all ? r.mounts.list : [findMount(r, b.mountId)];
  if (!list.length) throw new AdminError('Chuồng thú đang trống.');
  for (const m of list) growMount(m);
  return b.all
    ? `Đã nuôi tối đa ${list.length} thú cưỡi (cấp ${growth.rules.maxGrade}, phẩm Thần, tư chất và kỹ năng đầy đủ).`
    : `Đã nuôi tối đa ${mountName(list[0].horseId)} (cấp ${growth.rules.maxGrade}, phẩm Thần, tư chất và kỹ năng đầy đủ).`;
}

// Which mount is ridden or fighting, and the illusion skins. guild/mount packets are only resent on
// login, so these are relogin actions like the rest of the stable edits.
function mountState(r, b) {
  const s = r.mounts, done = [];
  if (b.rideId !== undefined) {
    const id = int(b.rideId, 0, 2 ** 31 - 1, 'Mã thú cưỡi');
    if (id === 0) { s.rideId = 0; done.push('xuống ngựa'); }
    else { const m = findMount(r, id); if (s.fightId === m.id) s.fightId = 0; s.rideId = m.id; done.push(`đang cưỡi ${mountName(m.horseId)}`); }
  }
  if (b.fightId !== undefined) {
    const id = int(b.fightId, 0, 2 ** 31 - 1, 'Mã thú trợ chiến');
    if (id === 0) { s.fightId = 0; done.push('cất thú trợ chiến'); }
    else { const m = findMount(r, id); if (s.rideId === m.id) s.rideId = 0; s.fightId = m.id; done.push(`trợ chiến ${mountName(m.horseId)}`); }
  }
  if (b.unlockSkins === true) {
    s.skins ||= {};
    for (const id of Object.keys(mountModels)) s.skins[id] = true;
    done.push(`mở khóa ${Object.keys(mountModels).length} ảo hóa thú`);
  }
  for (const [key, label] of [['rideSkin', 'ảo hóa khi cưỡi'], ['fightSkin', 'ảo hóa khi trợ chiến']]) {
    if (b[key] === undefined) continue;
    const id = int(b[key], 0, 2 ** 31 - 1, 'Mã ảo hóa');
    if (id && !mountModels[id]) throw new AdminError('Không có mẫu thú này để ảo hóa.');
    if (id) { s.skins ||= {}; s.skins[id] = true; }
    s[key] = id;
    done.push(`${label} → ${id ? mountName(id) : 'tắt'}`);
  }
  if (!done.length) throw new AdminError('Không có thay đổi nào.');
  return 'Đã cập nhật thú cưỡi: ' + done.join(', ') + '.';
}

// Buff vật phẩm: the durations and effects come from item-buffs.cjs, which reads them off the role,
// so writing the expiry here is exactly what using the item in game does.
function buffs(r, b) {
  r.combat ||= { cooldowns: {}, castUntil: 0 };
  const state = (r.combat.effects ||= {});
  if (b.clear) {
    const ids = Object.keys(state).filter(id => itemBuffRules.rules[id]);
    if (!ids.length) throw new AdminError('Nhân vật không có buff vật phẩm nào đang chạy.');
    for (const id of ids) delete state[id];
    return `Đã gỡ ${ids.length} buff vật phẩm.`;
  }
  if (b.all) {
    const now = Date.now();
    for (const [id, rule] of Object.entries(itemBuffRules.rules)) {
      const d = itemById.get(Number(id));
      state[id] = { ...state[id], id: Number(id), icon: d?.icon || 0, name: d?.name || `#${id}`, desc: '', duration: rule.duration, status: 0, flags: 5, itemBuff: true, until: now + rule.duration };
    }
    return `Đã bật ${Object.keys(itemBuffRules.rules).length} buff vật phẩm (hết hạn theo đúng thời lượng gốc của từng thuốc).`;
  }
  const id = int(b.itemId, 1, 2 ** 31 - 1, 'Mã vật phẩm');
  const rule = itemBuffRules.rules[id];
  if (!rule) throw new AdminError('Vật phẩm này không có hiệu ứng buff trên server local.');
  const d = itemById.get(id);
  if (b.on === false) { delete state[id]; return `Đã gỡ buff ${itemName(id)}.`; }
  state[id] = { ...state[id], id, icon: d?.icon || 0, name: d?.name || `#${id}`, desc: '', duration: rule.duration, status: 0, flags: 5, itemBuff: true, until: Date.now() + rule.duration };
  return `Đã bật buff ${itemName(id)} trong ${Math.round(rule.duration / 1000)} giây.`;
}

// Ấn Lăng Ba: the two seals jump-appearance.cjs reads, each sold as a 3-day item.
function seals(r, b) {
  const days = b.days === undefined ? 3 : int(b.days, 0, 3650, 'Số ngày');
  const until = days ? Date.now() + days * 86400_000 : 0;
  r.langbaSeals ||= {};
  const keys = b.kind === 'foot' ? ['footUntil'] : b.kind === 'mount' ? ['mountUntil'] : ['footUntil', 'mountUntil'];
  for (const key of keys) r.langbaSeals[key] = until;
  const names = keys.map(k => k === 'footUntil' ? 'Ấn Lăng Ba' : 'Ấn Lăng Ba – Thú cưỡi').join(' và ');
  if (!days) return `Đã gỡ ${names}.`;
  if (!r.known?.[58007]) return `Đã gia hạn ${names} ${days} ngày. Hiệu ứng chỉ hiện khi nhân vật đã học Lăng Ba Vi Bộ.`;
  return `Đã gia hạn ${names} ${days} ngày.`;
}

function resetMall(r) {
  if (!r.mallPurchases) throw new AdminError('Nhân vật chưa mua gì ở Kỳ Trân Các hôm nay.');
  const rows = Object.keys(r.mallPurchases.rows || {}).length;
  delete r.mallPurchases;
  return `Đã đặt lại giới hạn mua Kỳ Trân Các trong ngày (${rows} mục đã mua được trả về 0).`;
}

function setMountSlots(r, b) {
  const slots = int(b.slots, 1, growth.rules.maxSlots, 'Số ô chuồng thú');
  if (slots < r.mounts.list.length) throw new AdminError(`Chuồng đang có ${r.mounts.list.length} thú, không thu nhỏ được.`);
  r.mounts.maxSlot = slots;
  return `Chuồng thú → ${slots} ô.`;
}

function meridian(r, b) {
  if (b.reset) { delete r.meridian; meridianState.init(r); return 'Đã xóa toàn bộ kinh mạch, Khí Hải, Long Châu và Hộ Thể.'; }
  maxMeridian(r);
  return 'Đã mở toàn bộ kinh mạch và Khí Hải.';
}

// Rèn luyện: the Dịch Cân Kinh stance. Only this field of the training system is read by gameplay
// (skill 90001 Dịch Cân Hoạt Huyết), and only the stances with observed durations are accepted.
// The stance is the Dịch Cân Kinh thức count (dck.cjs keeps the two in step), so this sets that.
function training(r, b) {
  if (b.stance === 0) { dckState.set(r, { grade: 0 }); return 'Đã xóa thức Dịch Cân Kinh.'; }
  const stance = int(b.stance, TRAINING_STANCES[0], TRAINING_STANCES.at(-1), 'Thức Dịch Cân Kinh');
  dckState.set(r, { grade: stance });
  return `Thức Dịch Cân Kinh → ${stance} (Dịch Cân Hoạt Huyết miễn nhiễm Miên Cốt Đại Pháp).`;
}

// Công pháp: the three tabs' learned thức/chiêu and their bars. Each module clamps the bar to the
// next row's luckyMax and grants or takes back the skills the new count gives.
const KUNGFU = {
  dck: { name: 'Dịch Cân Kinh', max: dckState.rows.length, set: dckState.set },
  dugu: { name: 'Độc Cô Cửu Kiếm', max: duguState.rows.length },
  gl18: { name: 'Giáng Long Thập Bát Chưởng', max: gl18State.TOP, set: gl18State.set },
};
function kungfu(r, b) {
  const sys = KUNGFU[b.system];
  if (!sys) throw new AdminError('Không có công pháp này.');
  const grade = int(b.grade, 0, sys.max, `Số thức ${sys.name}`);
  const lucky = b.lucky === undefined ? undefined : int(b.lucky, 0, 1e6, 'Điểm chúc phúc');
  if (b.system === 'dugu') {
    const d = duguState.init(r);
    d.grade = grade;
    d.lucky = Math.min(lucky ?? d.lucky, duguState.rows.find(v => v.id === grade + 1)?.luckyMax || 0);
    if (b.hidden === true && grade < sys.max) throw new AdminError('Thuộc tính ẩn cần đủ chín thức Độc Cô Cửu Kiếm.');
    if (grade < sys.max || b.hidden === false) { d.hidden = false; d.hiddenPoints = [0, 0, 0, 0]; }
    if (grade < sys.max) d.aura = false;
    if (b.hidden === true && !d.hidden) {
      // Same roll as the in-game activation: props.duguHiddenPoints spread over the four attributes.
      d.hiddenPoints = [0, 0, 0, 0];
      for (let i = 0; i < kungfuTable.props.duguHiddenPoints; i++) d.hiddenPoints[Math.floor(Math.random() * 4)]++;
      d.hidden = true;
    }
  } else {
    const jiyuan = b.jiyuan === undefined ? undefined : int(b.jiyuan, 0, kungfuTable.props.dckJiyuanMax, 'Điểm cơ duyên');
    sys.set(r, { grade, lucky, jiyuan });
  }
  return `${sys.name} → ${grade} / ${sys.max} thức.`;
}
function kungfuSummary(r) {
  const d = dckState.init(r), u = duguState.init(r), g = gl18State.init(r);
  return {
    dck: { grade: d.grade, max: dckState.rows.length, lucky: d.lucky, jiyuan: d.jiyuan, jiyuanMax: kungfuTable.props.dckJiyuanMax },
    dugu: { grade: u.grade, max: duguState.rows.length, lucky: u.lucky, hidden: u.hidden === true },
    gl18: {
      grade: g.grade, max: gl18State.TOP, lucky: g.lucky,
      mix: g.mix.map(id => (id ? skillById.get(id)?.name || `#${id}` : '')),
    },
  };
}

function addMount(r, b) {
  const horseId = int(b.horseId, 1, 2 ** 31 - 1, 'Mã thú cưỡi');
  if (!mountModels[horseId]) throw new AdminError('Không có thú cưỡi này.');
  const s = r.mounts;
  if (s.list.length >= s.maxSlot) throw new AdminError(`Chuồng thú đã đầy (${s.maxSlot} con).`);
  const id = Math.max(s.nextId || 1, ...s.list.map(m => m.id + 1));
  const mount = { id, horseId, grade: 1, gear: [] };
  growth.prepare(mount);
  if (b.max) growMount(mount);
  s.list.push(mount); s.nextId = id + 1;
  return `Đã thêm thú cưỡi ${mountModels[horseId][0]}${b.max ? ' (tối đa)' : ''}.`;
}

function removeMount(r, b) {
  const s = r.mounts, m = s.list.find(v => v.id === int(b.mountId, 1, 2 ** 31 - 1, 'Mã thú'));
  if (!m) throw new AdminError('Không tìm thấy thú cưỡi này.');
  const gear = m.gear || [];
  needRoom(r, gear.length);
  for (const it of gear) r.inventory.slots.push(toBag(r, { ...it }));
  s.list = s.list.filter(v => v !== m);
  if (s.rideId === m.id) s.rideId = 0;
  if (s.fightId === m.id) s.fightId = 0;
  return `Đã xóa thú cưỡi ${mountModels[m.horseId]?.[0] || m.horseId}${gear.length ? `; ${gear.length} trang bị thú về túi` : ''}.`;
}

// Rèn trang bị: set cường hóa (stars), thiên sinh (innate), thăng cấp (ascend), khảm ngọc (gems) and
// tẩy luyện (opts) directly on the item in a worn or bag slot. Validated and clamped through the same
// pure setters the in-game upgrade flows write, so an admin edit can never exceed the LOCAL caps.
function equipForge(r, b) {
  const slot = int(b.slot, 1, 10_000, 'Ô trang bị');
  const it = r.inventory.slots.find(v => v.slot === slot);
  if (!it) throw new AdminError('Ô này đang trống.');
  if (!equipUpgrade.wearable(it)) throw new AdminError('Vật phẩm ở ô này không phải trang bị nhân vật.');
  const done = [];
  const apply = (err, label) => { if (err) throw new AdminError(err); done.push(label); };
  const cfg = equipUpgrade.cfg;
  if (b.stars !== undefined) { const v = int(b.stars, 0, cfg.strengthen.maxLevel, 'Cường hóa'); apply(equipUpgrade.setStars(it, v), `cường hóa → +${v}`); }
  if (b.innate !== undefined) { const v = int(b.innate, 0, cfg.innate.maxLevel, 'Thiên sinh'); apply(equipUpgrade.setInnate(it, v), `thiên sinh → ${v}`); }
  if (b.ascend !== undefined) { const v = int(b.ascend, 0, cfg.ascend.maxLevel, 'Thăng cấp'); apply(equipUpgrade.setAscend(it, v), `thăng cấp → ${v}`); }
  if (b.gems !== undefined) {
    if (!Array.isArray(b.gems)) throw new AdminError('Danh sách đá quý không hợp lệ.');
    const ids = b.gems.map((g, i) => int(g?.id ?? g, 1, 2 ** 31 - 1, `Đá quý ${i + 1}`));
    apply(equipUpgrade.setGems(it, ids.map(id => ({ id }))), ids.length ? `khảm ${ids.length} đá quý` : 'gỡ hết đá quý');
  }
  if (b.opts !== undefined) {
    if (!Array.isArray(b.opts)) throw new AdminError('Danh sách thuộc tính không hợp lệ.');
    const lines = b.opts.map((o, i) => ({ type: int(o?.type, 1, 9, `Loại thuộc tính ${i + 1}`), val: int(o?.val, 0, 1_000_000, `Giá trị thuộc tính ${i + 1}`) }));
    apply(equipUpgrade.setOpts(it, lines), lines.length ? `${lines.length} dòng tẩy luyện` : 'xóa thuộc tính tẩy luyện');
  }
  if (!done.length) throw new AdminError('Không có thay đổi nào (cần stars, innate, ascend, gems hoặc opts).');
  return `Đã rèn ${itemName(it.id)} (ô ${slot}): ${done.join(', ')}.`;
}

function vip(r) { makeVip(r); return 'Đã trao gói VIP: cấp tối đa, kỹ năng, kinh mạch, trang bị VIP, 5 thú cưỡi, danh hiệu và tiền.'; }

// Danh hiệu: hand any title to the character or take it back, and set what shows above the head.
// Võ Lâm Chí Tôn keeps using role.vipTitle, the flag make-vip.cjs and the VIP package already set;
// the ranking titles use role.titlesGranted, which titles.cjs treats as holding them outright.
function title(r, b) {
  const done = [];
  const def = id => {
    const d = titleDefinitions.find(d => d.id === int(id, 1, 2 ** 31 - 1, 'Mã danh hiệu'));
    if (!d) throw new AdminError('Không có danh hiệu này.');
    return d;
  };
  if (b.vip !== undefined) {
    r.vipTitle = b.vip === true;
    done.push(r.vipTitle ? 'đã trao Võ Lâm Chí Tôn' : 'đã gỡ Võ Lâm Chí Tôn');
  }
  if (b.owned !== undefined) {
    const d = def(b.titleId), owned = b.owned === true;
    if (d.flag) r[d.flag] = owned; // Võ Lâm Chí Tôn keeps its own long-standing field
    else {
      r.titlesGranted = (r.titlesGranted || []).filter(id => id !== d.id);
      if (owned) r.titlesGranted.push(d.id);
    }
    done.push(`${d.name} → ${owned ? 'đã trao' : 'đã gỡ'}`);
  }
  if (b.all !== undefined) {
    const grant = b.all === true;
    for (const d of titleDefinitions) if (d.flag) r[d.flag] = grant;
    r.titlesGranted = grant ? titleDefinitions.filter(d => !d.flag).map(d => d.id) : [];
    done.push(grant ? `đã trao cả ${titleDefinitions.length} danh hiệu` : 'đã gỡ mọi danh hiệu quản trị trao');
  }
  if (b.showAll !== undefined) {
    const s = (r.titles ||= { showAll: true, hidden: [] });
    s.showAll = b.showAll === true;
    done.push(s.showAll ? 'hiện danh hiệu trên đầu' : 'ẩn toàn bộ danh hiệu trên đầu');
  }
  if (b.shown !== undefined) {
    const s = (r.titles ||= { showAll: true, hidden: [] });
    s.hidden = (s.hidden || []).filter(id => id !== def(b.titleId).id);
    if (b.shown !== true) s.hidden.push(def(b.titleId).id);
    done.push(`${def(b.titleId).name} → ${b.shown === true ? 'hiện' : 'ẩn'}`);
  }
  if (!done.length) throw new AdminError('Không có thay đổi nào.');
  return 'Đã cập nhật danh hiệu: ' + done.join(', ') + '.';
}

// Thành tựu (achievement system, achievements.cjs). Grant a single achievement (award its points and
// record its reward title, granting the matching head danh-hiệu when one exists), unlock them all, or
// clear progress. Reward ITEMS are not fabricated here — the player claims those in the Thành tựu panel
// (packet 573), exactly as for a normally-earned achievement.
let achCatalogCache = null;
const achievementCatalog = () => (achCatalogCache ||= loadAchievementCatalog().rows);
function achievement(r, b) {
  const cat = achievementCatalog();
  if (!cat.length) throw new AdminError('Danh mục thành tựu trống.');
  const s = (r.achievements ||= { points: 0, completed: [], claimed: [], titles: [], onlineSeconds: 0 });
  s.completed ||= []; s.claimed ||= []; s.titles ||= []; s.points ||= 0;
  const give = row => {
    if (s.completed.includes(row.id)) return false;
    s.completed.push(row.id); s.points += row.point || 0;
    if (row.title && !s.titles.includes(row.title)) {
      s.titles.push(row.title);
      const def = titleDefinitions.find(d => d.name === row.title);
      if (def) { r.titlesGranted ||= []; if (!r.titlesGranted.includes(def.id)) r.titlesGranted.push(def.id); }
    }
    return true;
  };
  if (b.clearAll) {
    r.achievements = { points: 0, completed: [], claimed: [], titles: [], onlineSeconds: s.onlineSeconds || 0 };
    return 'Đã xóa toàn bộ tiến trình thành tựu.';
  }
  if (b.unlockAll) {
    let n = 0; for (const row of cat) if (give(row)) n++;
    return `Đã mở khóa ${n} thành tựu (tổng ${s.points} điểm thành tựu). Phần thưởng vật phẩm nhận trong bảng Thành tựu.`;
  }
  const row = cat.find(x => x.id === int(b.id, 1, 2 ** 31 - 1, 'Mã thành tựu'));
  if (!row) throw new AdminError(`Không có thành tựu này trong danh mục (${cat.length} thành tựu).`);
  if (String(b.state || '') === 'clear') {
    const had = s.completed.includes(row.id);
    s.completed = s.completed.filter(id => id !== row.id);
    s.claimed = s.claimed.filter(id => id !== row.id);
    if (had) s.points = Math.max(0, s.points - (row.point || 0));
    return `Đã gỡ thành tựu ${row.name}.`;
  }
  if (!give(row)) throw new AdminError(`Nhân vật đã có thành tựu ${row.name}.`);
  return `Đã trao thành tựu ${row.name} (+${row.point || 0} điểm${row.title ? `, danh hiệu "${row.title}"` : ''}). Thưởng vật phẩm nhận trong bảng Thành tựu.`;
}

// Phúc lợi: inspect/reset the persistent welfare state on the role (role.welfare). Operators can
// reset điểm danh (so the player may check in again this month), reset the quà-online accumulator,
// clear every redeemed giftcode, or clear one code so it can be redeemed again. Nothing here grants
// items; the player claims through the normal welfare packets afterwards.
function welfare(r, b) {
  const w = (r.welfare ||= { sign: { month: '', mask: 0, claimed: {} },
    online: { day: '', seconds: 0, tiers: {}, loginDate: '', loginTotal: 0, logins: {} }, codes: {} });
  const done = [];
  if (b.resetSign === true) { w.sign = { month: '', mask: 0, claimed: {} }; done.push('đã đặt lại điểm danh'); }
  if (b.resetOnline === true) { w.online = { day: '', seconds: 0, tiers: {}, loginDate: '', loginTotal: 0, logins: {} }; done.push('đã đặt lại quà online'); }
  if (b.clearCodes === true) { w.codes = {}; done.push('đã xóa toàn bộ giftcode đã nhận'); }
  if (typeof b.clearCode === 'string' && b.clearCode.trim()) {
    const code = b.clearCode.trim().toUpperCase();
    if (w.codes) delete w.codes[code];
    done.push(`đã mở lại giftcode ${code}`);
  }
  if (!done.length) throw new AdminError('Không có thay đổi phúc lợi nào.');
  return 'Phúc lợi: ' + done.join(', ') + '.';
}

// Hộ Thân Phù: set the worn grade, the legendary refine and (optionally) fill it with top Xá Lợi.
function amulet(r, b) {
  const grade = int(b.grade, 0, amuletState.MAX_GRADE, 'Cấp Hộ Thân Phù');
  const a = amuletState.init(r);
  a.grade = grade;
  if (grade < amuletState.MAX_GRADE) a.legend = false;
  if (b.legend !== undefined) {
    if (b.legend === true && grade < amuletState.MAX_GRADE) throw new AdminError(`Thần Long truyền thuyết cần Hộ Thân Phù cấp ${amuletState.MAX_GRADE}.`);
    a.legend = b.legend === true;
  }
  if (b.relics !== undefined) {
    const n = int(b.relics, 0, 5, 'Số Xá Lợi khảm');
    const skills = amuletState.SKILLS, relics = amuletState.RELICS;
    const top = relics[relics.length - 1];
    a.relics = Array.from({ length: Math.min(n, skills.length) }, (_, i) => ({ id: top.id, skill: skills[i].id, level: top.grade }));
  }
  return `Hộ Thân Phù → cấp ${a.grade}${a.legend ? ' (truyền thuyết)' : ''}, ${a.relics.length} Xá Lợi.`;
}
function amuletSummary(r) {
  const a = amuletState.init(r);
  return { grade: a.grade, max: amuletState.MAX_GRADE, legend: a.legend === true, relics: a.relics.length };
}
// Yến tiệc: make fresh the daily dine counters and clear unclaimed lì xì.
function feast(r, b) {
  const f = feastState.init(r), done = [];
  if (b.resetDaily === true) { f.day = ''; feastState.init(r); done.push('đã làm mới lượt dùng tiệc hôm nay'); }
  if (b.clearGifts === true) { f.gifts = []; done.push('đã xóa lì xì chưa nhận'); }
  if (!done.length) throw new AdminError('Không có thay đổi nào.');
  return 'Yến tiệc: ' + done.join(', ') + '.';
}

// Đổi phái (newer build m-doi-phai): set the character's môn phái. The sect skill conversion is the
// same the in-game change does; refresh() re-pushes the skill sheet so a running client updates.
function sect(r, b) {
  const party = int(b.party, 1, 6, 'Môn phái');
  const rule = partyChangeRules.parties.find((p) => p.party === party);
  if (!rule) throw new AdminError('Không có môn phái này.');
  r.party = party;
  return `Đã đổi môn phái → ${rule.name} (${party}).`;
}
// Hồn Hoàn (newer build m-hon-hoan): set the level (broken milestones follow it) or clear the progress.
function honHoan(r, b) {
  if (b.clear === true) { delete r.honhoan; return 'Đã xóa tiến trình Hồn Hoàn.'; }
  const h = honHoanState.init(r);
  if (b.lv !== undefined) {
    const lv = int(b.lv, 0, honHoanState.rules.maxLevel, 'Cấp Hồn Hoàn');
    h.lv = lv; h.broken = [];
    for (let m = honHoanState.rules.breakEvery; m <= lv; m += honHoanState.rules.breakEvery) h.broken.push(m);
  }
  return `Hồn Hoàn → cấp ${h.lv}.`;
}
// Lục Long (newer build m-luc-long): toggle ownership of each dragon kind.
function lucLong(r, b) {
  const l = lucLongState.init(r);
  if (b.long !== undefined) l.long = b.long === true;
  if (b.dieu !== undefined) l.dieu = b.dieu === true;
  return `Lục Long: ${l.long ? 'có' : 'không'} Lục Long, ${l.dieu ? 'có' : 'không'} Kim Phụng Điêu.`;
}
// Thiên Phú (newer build m-thien-phu): grant a talent by id, set free đoán-mệnh draws, or clear.
function thienPhu(r, b) {
  if (b.clear === true) { delete r.thienphu; return 'Đã xóa Thiên Phú.'; }
  const t = thienPhuState.init(r);
  if (b.grant !== undefined) {
    const id = int(b.grant, 1, 2 ** 31 - 1, 'Mã thiên phú');
    if (!thienPhuState.talentInfo(id)) throw new AdminError('Mã thiên phú không hợp lệ.');
    if (!t.talents.some((v) => v.id === id)) t.talents.push({ id, hot: false });
  }
  if (b.free !== undefined) t.free.doan = int(b.free, 0, 9999, 'Lượt đoán mệnh miễn phí');
  return `Thiên Phú: ${t.talents.length} thiên phú, ${t.free.doan} lượt đoán miễn phí.`;
}
// Bàn Quay (newer build m-yuanpan): reset the spin state or mark every prize as already won.
function yuanpan(r, b) {
  if (b.clear === true) { delete r.yuanpan; return 'Đã đặt lại Bàn Quay May Mắn.'; }
  const y = yuanpanState.init(r);
  if (b.unlockAll === true) { for (const s of yuanpanState.rules.wheel) y.owned[s.itemId] = true; }
  return `Bàn Quay: đã nhận ${Object.keys(y.owned).length}/${yuanpanState.rules.wheel.length} phần thưởng.`;
}
// Vạn Bảo Các (newer build m-van-bao): cancel an open giám-bảo round.
function vanBao(r, b) {
  const v = vanBaoState.init(r);
  if (b.clear === true) { v.picks = []; v.startedAt = 0; v.revealed = false; return 'Đã hủy lượt giám bảo đang mở.'; }
  return `Vạn Bảo Các: ${v.picks.length} lệnh đang đặt.`;
}

// Bế Quan (biguan): set how much seclusion time has accrued, or reset the accumulator. The reward
// (exp + chân khí) is derived from the accrued seconds at claim time, so this is the one lever.
function biguan(r, b) {
  if (b.reset === true) { delete r.biguan; return 'Đã đặt lại Bế Quan (chưa tích lũy).'; }
  const max = biguanState.packets.MAX_SECONDS;
  const sec = b.full === true ? max : int(b.seconds, 0, max, 'Số giây bế quan');
  biguanState.init(r).startAt = Date.now() - sec * 1000;
  return `Bế Quan → đã tích lũy ${sec}/${max} giây.`;
}

// Thoại trong game: clear a character's voice-mute list (the only persistent voice role state).
function voice(r, b) {
  const v = voiceState.init(r);
  if (b.clearMutes === true) {
    const n = v.muted.length;
    v.muted = [];
    return `Đã xóa danh sách chặn thoại (${n} người).`;
  }
  return `Chặn thoại: ${v.muted.length} người. Dùng { clearMutes: true } để xóa.`;
}

// Binh khí and Đan Điền: what quests 508 (ám khí), 509 (cung) and 510 (Đan Điền) hand out in-game,
// granted or taken back directly. A grant never touches questDone, so a character who later hands the
// quest in keeps the admin's weapon (questReward leaves an owned weapon alone) and a removal after the
// quest is not overruled at the next login.
function weapon(r, b) {
  const s = weaponState.init(r);
  const hiddenRows = weaponState.table.hidden, bowRows = weaponState.table.bow;
  if (b.kind === 'hidden') {
    const h = s.hidden;
    if (b.id === 0) {
      Object.assign(h, { id: 0, progress: 0, luck: 0, use: false, attr: false, unsealed: false });
      return 'Đã gỡ Ám khí.';
    }
    const id = b.id === undefined ? h.id || 1 : int(b.id, 1, hiddenRows.length, 'Bậc ám khí');
    const row = hiddenRows.find(v => v.id === id);
    // Validate everything before touching the role, so a refused edit changes nothing.
    const progress = b.progress === undefined ? undefined : int(b.progress, 0, row.mastery, 'Độ thuần thục');
    const luck = b.luck === undefined ? undefined : int(b.luck, 0, row.upMaxCnt * weaponState.hidden.LUCK_STEP, 'Điểm may mắn');
    if (b.unsealed === true && row.grade < 7) throw new AdminError('Giải phong cần ám khí từ phẩm 7.');
    if (id !== h.id) weaponState.grant(r, 'hidden', id);
    if (progress !== undefined) h.progress = progress;
    if (luck !== undefined) h.luck = luck;
    for (const key of ['use', 'attr', 'unsealed']) if (typeof b[key] === 'boolean') h[key] = b[key];
    if (row.grade < 7) h.unsealed = false;
    weaponState.init(r); // clamps progress and carries a full bar over, like training in-game
    const now = hiddenRows.find(v => v.id === h.id);
    return `Ám khí → ${now.name} (bậc ${now.id}/${hiddenRows.length}, phẩm ${now.grade}), thuần thục ${h.progress}/${now.mastery}${h.use ? ', đang dùng' : ''}.`;
  }
  if (b.kind === 'bow') {
    if (b.id === 0) { Object.assign(s.bow, { id: 0, use: false, lucky: 0 }); return 'Đã gỡ Cung.'; }
    const id = int(b.id, 1, bowRows.length, 'Bậc cung');
    if (id !== s.bow.id) weaponState.grant(r, 'bow', id);
    return `Cung → ${bowRows.find(v => v.id === id).name} (bậc ${id}/${bowRows.length}).`;
  }
  if (b.kind === 'dantian') {
    if (typeof b.unlocked !== 'boolean') throw new AdminError('Cần chọn mở hoặc khóa Đan Điền.');
    dantianState.init(r).unlocked = b.unlocked;
    return b.unlocked ? 'Đã mở Đan Điền.' : 'Đã khóa Đan Điền (cấp đã luyện được giữ nguyên).';
  }
  throw new AdminError('Loại binh khí không hợp lệ.');
}
function weaponSummary(r) {
  const s = weaponState.init(r), d = dantianState.init(r);
  const hRow = weaponState.table.hidden.find(v => v.id === s.hidden.id), bRow = weaponState.table.bow.find(v => v.id === s.bow.id);
  return {
    hidden: {
      id: s.hidden.id, name: hRow?.name || '', grade: hRow?.grade || 0, max: weaponState.table.hidden.length,
      progress: s.hidden.progress, mastery: hRow?.mastery || 0, luck: s.hidden.luck,
      luckMax: (hRow?.upMaxCnt || 0) * weaponState.hidden.LUCK_STEP,
      use: s.hidden.use === true, attr: s.hidden.attr === true, unsealed: s.hidden.unsealed === true,
      questDone: s.hidden.questDone === true, quest: weaponState.QUEST.hidden,
    },
    bow: { id: s.bow.id, name: bRow?.name || '', max: weaponState.table.bow.length, questDone: s.bow.questDone === true, quest: weaponState.QUEST.bow },
    dantian: { unlocked: d.unlocked, level: d.level, questDone: d.questDone === true, quest: dantianState.QUEST },
  };
}

const ACTIONS = {
  basic: { run: basic, live: true },
  weapon: { run: weapon, live: true },
  biguan: { run: biguan, live: true },
  voice: { run: voice, live: true },
  sect: { run: sect, live: true },
  'hon-hoan': { run: honHoan, live: true },
  'luc-long': { run: lucLong, live: true },
  'thien-phu': { run: thienPhu, live: true },
  yuanpan: { run: yuanpan, live: true },
  'van-bao': { run: vanBao, live: true },
  amulet: { run: amulet, live: true },
  feast: { run: feast, live: true },
  'points-reset': { run: resetPoints, live: true },
  points: { run: setPoints, live: true },
  'item-add': { run: addItem, live: true },
  'item-remove': { run: removeItem, live: true },
  'equip-forge': { run: equipForge, live: true },
  'material-pack': { run: addMaterials, live: true },
  'gear-set': { run: charGear, live: true },
  buffs: { run: buffs, live: true },
  'mall-reset': { run: resetMall, live: true },
  skills: { run: setSkills, live: true },
  meridian: { run: meridian, live: true },
  training: { run: training, live: true },
  kungfu: { run: kungfu, live: true },
  appearance: { run: appearance, live: true },
  task: { run: task, live: true },
  guild: { run: guild, live: true },
  seals: { run: seals, live: true },
  'mount-add': { run: addMount, live: true },
  'mount-remove': { run: removeMount, live: true },
  'mount-max': { run: maxMount, live: true },
  'mount-slots': { run: setMountSlots, live: true },
  'mount-state': { run: mountState, live: true },
  'mount-gear-add': { run: addMountGear, live: true },
  'mount-gear-remove': { run: removeMountGear, live: true },
  vip: { run: vip, live: true },
  title: { run: title, live: true },
  achievement: { run: achievement, live: true },
  welfare: { run: welfare, live: true },
};

module.exports = {
  ACTIONS, AdminError, int, MONEY_MAX, MAX_COUNT, TRAINING_STANCES, upgradeItems, kungfuSummary, amuletSummary, weaponSummary,
  POINT_NAMES, HEAD_MIN, HEAD_MAX, GUILD_RANKS, taskDefinitions, gearSets,
};

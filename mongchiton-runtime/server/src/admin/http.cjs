// Admin panel: the page at /admin/ and its JSON API at /admin-api/*.
// - Disabled (404) unless ADMIN_TOKEN is set to at least 16 characters, or ADMIN_LOCAL=1.
// - Only loopback clients by default: the site is plain HTTP, so the token must not cross the
//   network. Behind nginx, the client is X-Real-IP. Remote use: SSH tunnel, or ADMIN_REMOTE=1.
// - Requests carry "Authorization: Bearer <ADMIN_TOKEN>"; 10 failures per IP per 15 minutes → 429.
// - ADMIN_LOCAL=1 (run.sh / run.bat): no token. Ignored together with ADMIN_REMOTE=1. Without a
//   secret, the browser is the attack surface, so the Host must be localhost (DNS rebinding).
// - Every API request needs the X-VLCM-Admin header: a cross-site page cannot add it without a
//   CORS preflight, which this server never grants (CSRF).
// Edits run in this process on the live role objects, so they never race the checkpoint writer.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Limiter } = require('../auth/limiter.cjs');
const { hashPassword, validPassword, PASSWORD_MIN, PASSWORD_MAX } = require('../auth/accounts.cjs');
const { requiredExp, MAX_LEVEL } = require('../gameplay/progression.cjs');
const { itemDefinitions, presetTail, qualityOf } = require('../gameplay/inventory.cjs');
const equipQuality = require('../gameplay/equip-quality.cjs');
const skills = require('../../data/skills.json');
const mountModels = require('../../data/mount-models.json');
const growth = require('../gameplay/mount-growth.cjs');
const { definitions: titleDefinitions, holders: titleHolders } = require('../gameplay/titles.cjs');
const meridianCfg = require('../../data/meridian.json');
const itemBuffRules = require('../gameplay/item-buffs.cjs');
const { ACTIONS, AdminError, int, TRAINING_STANCES, upgradeItems, kungfuSummary, weaponSummary, POINT_NAMES, HEAD_MIN, HEAD_MAX, GUILD_RANKS, taskDefinitions, gearSets } = require('./actions.cjs');
const { grantable, SKILL_GROUPS } = require('./vip.cjs');
const settings = require('../config/store.cjs');
const { validate: checkConfig } = require('../config/validate.cjs');
const defaultLedger = require('../monitoring/economy.cjs');
const economyRules = require('../../data/economy.json');
const { itemName: listedItemName } = require('../gameplay/economy-wire.cjs');
const { isBot } = require('../monitoring/bot-accounts.cjs');
const { createBots } = require('./bots.cjs');

const PAGE = path.join(__dirname, '../../public/admin.html');
const MIN_TOKEN = 16;
const LOOPBACK = /^(::ffff:)?127\.\d+\.\d+\.\d+$|^::1$/;
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i;
const HEADER = 'x-vlcm-admin';
const RELOGIN_NOTICE = 'Nhân vật vừa được quản trị viên cập nhật. Vui lòng vào lại game.';
const digest = s => crypto.createHash('sha256').update(String(s)).digest();
const skillById = new Map(skills.map(s => [s.id, s]));
const itemById = new Map(itemDefinitions.map(d => [d.id, d]));
// Icon URL (every catalog item has its small icon in the mirror) and the client's quality colour.
const itemAssets = require('../data/items.cjs');
const itemLook = (d, quality = d?.quality) => ({ iconUrl: itemAssets.iconUrl(d), color: quality ? itemAssets.assets.qualityColors[quality] : '' });

// Drop simulator: equipment as the game's tooltip words it (labels from the client's own strings).
const COLOUR_NAMES = { 1: 'Trắng', 2: 'Lam', 3: 'Lục', 4: 'Tím' };
const SLOT_NAMES = { 1: 'Vũ khí', 2: 'Vũ khí thú cưỡi', 3: 'Áo', 4: 'Tay', 5: 'Đai', 6: 'Giày', 7: 'Nón', 8: 'Liên', 9: 'Nhẫn', 10: 'Trạc',
  11: 'Bội', 12: 'Bào', 13: 'Đặc biệt', 14: 'Thần khí', 17: 'Du Long Đao', 18: 'Hiên Viên Kiếm', 19: 'Cung', 21: 'Yên', 22: 'Dây cương', 23: 'Bàn đạp', 24: 'Vó sắt' };
const SECT_NAMES = ['Không giới hạn', 'Thiếu Lâm', 'Toàn Chân', 'Cổ Mộ', 'Đào Hoa', 'Bạch Đà', 'Minh Giáo'];
const BASE_STATS = [['attack', 'Công'], ['defence', 'Phòng'], ['crit', 'Bạo'], ['dodge', 'Né'], ['hp', 'Sinh lực'], ['mp', 'Nội lực'], ['sp', 'Thể lực'],
  ['attackSpeed', 'Tốc độ đánh'], ['moveSpeed', 'Tốc độ di chuyển']];
const LINE_LABELS = { 1: 'Công', 2: 'Phòng', 3: 'Bạo', 4: 'Né', 7: 'Sinh lực', 8: 'Nội lực', 9: 'Thể lực' };
// Samples shown: the rare colours first, a few of the common ones; spare places go in the same order.
const SAMPLE_MAX = 20, SAMPLE_QUOTA = { 4: 8, 3: 6, 2: 3, 1: 3 }, SAMPLE_ORDER = [4, 3, 2, 1];
function equipSample(d, drop) {
  const quality = drop.quality;
  return {
    id: d.id, name: d.name, quality, color: itemAssets.assets.qualityColors[quality], iconUrl: itemAssets.iconUrl(d),
    level: d.limitGrade ?? 1, slot: SLOT_NAMES[d.position] || `Ô ${d.position}`, sect: SECT_NAMES[d.party || 0] || `Phái ${d.party}`,
    stats: BASE_STATS.filter(([k]) => d[k]).map(([k, label]) => ({ label, value: d[k] })),
    lines: [...presetTail(d).opts || [], ...drop.instance?.opts || []].slice(0, equipQuality.MAX_LINES)
      .map(o => ({ type: o.type, label: LINE_LABELS[o.type] || `Thuộc tính ${o.type}`, value: o.val })),
  };
}
function pickSamples(byColour) {
  const take = new Map(SAMPLE_ORDER.map(q => [q, Math.min(SAMPLE_QUOTA[q], byColour.get(q).length)]));
  let spare = SAMPLE_MAX - [...take.values()].reduce((a, b) => a + b, 0);
  for (const q of SAMPLE_ORDER) { const more = Math.min(spare, byColour.get(q).length - take.get(q)); take.set(q, take.get(q) + more); spare -= more; }
  return SAMPLE_ORDER.flatMap(q => byColour.get(q).slice(0, take.get(q)));
}

module.exports = function createAdmin({
  token, allowRemote = false, local = false, roles, save, flush, init, grant, online, refresh, kick, notice,
  transfer, landing, scenes, accounts, createRole, removeRole, log = console.log, ledger = defaultLedger,
  recall, random,
}) {
  const bots = createBots({ roles, online, save, flush, init, grant, recall, refresh, ledger, random });
  const open = local === true && !allowRemote;
  const hasToken = typeof token === 'string' && token.length >= MIN_TOKEN;
  const enabled = open || hasToken;
  const expected = hasToken ? digest(token) : null;
  const failures = new Limiter({ limit: 10, windowMs: 15 * 60 * 1000 });

  const catalog = {
    maxLevel: MAX_LEVEL,
    items: itemDefinitions.map(d => ({ id: d.id, name: d.name, kind: d.kind ?? 1, position: d.position || 0, stack: d.stack || 99, limitGrade: d.limitGrade ?? 1, icon: d.iconBig ?? d.icon, ...itemLook(d) })),
    skills: skills.map(s => ({ id: s.id, name: s.name, party: s.party, tab: s.tab })),
    skillGroups: SKILL_GROUPS.map(g => ({ key: g.key, name: g.name, tabs: g.tabs })),
    upgradeItems: upgradeItems.map(d => d.id),
    gearSets: [...gearSets.values()].map(s => ({ key: s.key, name: s.name, slots: s.rows.length })),
    titles: titleDefinitions.map(d => ({ id: d.id, name: d.name, kind: d.value ? 'ranked' : d.earned ? 'earned' : 'granted' })),
    pointNames: POINT_NAMES,
    head: { min: HEAD_MIN, max: HEAD_MAX },
    guildRanks: GUILD_RANKS,
    tasks: taskDefinitions.map(d => ({ id: d.id, name: d.name, level: d.level, objectives: d.objectives.length })),
    buffs: Object.entries(itemBuffRules.rules).map(([id, rule]) => ({
      id: Number(id), name: itemById.get(Number(id))?.name || `#${id}`, duration: rule.duration,
    })),
    mounts: Object.entries(mountModels).map(([id, [name]]) => ({ id: Number(id), name })),
    mountSlotMax: growth.rules.maxSlots,
    mountGrade: growth.rules.maxGrade,
    trainingStances: TRAINING_STANCES,
    longChauMax: meridianCfg.longChauMax,
    scenes: [...scenes.values()].map(s => ({ id: s.id, name: s.name })).sort((a, b) => a.id - b.id),
  };

  function summary(r) {
    return { id: r.id, name: r.name, account: r.account, party: r.party, level: r.level || 1, scene: r.scene, online: !!online(r), vipTitle: r.vipTitle === true };
  }
  function itemRow(it) {
    const d = itemById.get(it.id);
    return { slot: it.slot, id: it.id, count: it.count || 1, name: d?.name || `#${it.id}`, kind: d?.kind ?? 1, position: d?.position || 0, icon: d ? d.iconBig ?? d.icon : 0, ...itemLook(d, qualityOf(it)) };
  }
  // The guild this character belongs to, read the same way guild.cjs reads it.
  function guildOf(r) {
    const g = roles().map(v => v.guildData).filter(Boolean).find(g => g.members.some(m => m.id === r.id));
    if (!g) return null;
    const me = g.members.find(m => m.id === r.id);
    const leader = roles().find(v => v.id === g.members.find(m => m.rank === 1)?.id);
    return {
      id: g.id, name: g.name, notice: g.notice || '', flagName: g.flagName || '', autoJoin: g.autoJoin === true,
      members: g.members.length, copper: g.copper || 0, leader: leader?.name || '',
      rank: me.rank, title: me.title || '', gong: me.gong || 0,
    };
  }
  function detail(r) {
    init(r);
    const inv = r.inventory;
    return {
      ...summary(r),
      head: r.head, sex: r.sex,
      exp: r.exp || 0, expNext: requiredExp(r.level || 1), free: r.free, points: r.points,
      copper: r.copper, gold: r.wallet.gold, locked: r.wallet.locked || 0,
      zhenqi: r.zhenqi, sceneName: scenes.get(r.scene)?.name || '', x: r.x, y: r.y,
      pages: inv.pages,
      worn: inv.slots.filter(it => it.slot < 100).sort((a, b) => a.slot - b.slot).map(itemRow),
      bag: inv.slots.filter(it => it.slot >= 100).sort((a, b) => a.slot - b.slot).map(itemRow),
      skills: Object.entries(r.known).map(([id, k]) => ({ id: Number(id), level: k.level, name: skillById.get(Number(id))?.name || `#${id}` })).sort((a, b) => a.id - b.id),
      learnable: grantable(r).map(s => s.id),
      mounts: r.mounts.list.map(m => ({
        id: m.id, horseId: m.horseId, name: mountModels[m.horseId]?.[0] || `#${m.horseId}`,
        grade: m.grade, quality: m.quality, savvy: m.savvy, dream: m.dream, skillCount: (m.skills || []).length,
        riding: r.mounts.rideId === m.id, fighting: r.mounts.fightId === m.id, gear: (m.gear || []).map(itemRow),
      })),
      mountSlots: r.mounts.maxSlot,
      mountSkins: { unlocked: Object.keys(r.mounts.skins || {}).length, ride: r.mounts.rideSkin || 0, fight: r.mounts.fightSkin || 0 },
      meridian: {
        tier: r.meridian.tier, qihaiDone: r.meridian.qihai.filter(q => q.done).length, qihaiTotal: r.meridian.qihai.length,
        longChauUsed: r.meridian.longChauUsed || 0, hoThe: r.meridian.hoThe === true,
      },
      training: { stance: r.training?.dichCanKinhStance || 0 },
      kungfu: kungfuSummary(r),
      weapon: weaponSummary(r),
      tasks: {
        active: Object.keys(r.tasks?.active || {}).map(Number),
        completed: Object.keys(r.tasks?.completed || {}).map(Number),
      },
      guild: guildOf(r),
      guilds: roles().map(v => v.guildData).filter(Boolean).map(g => ({ id: g.id, name: g.name, members: g.members.length })),
      buffs: Object.entries(r.combat?.effects || {})
        .filter(([id]) => itemBuffRules.rules[id])
        .map(([id, e]) => ({ id: Number(id), name: itemById.get(Number(id))?.name || `#${id}`, until: e.until || 0 })),
      seals: { foot: r.langbaSeals?.footUntil || 0, mount: r.langbaSeals?.mountUntil || 0, learned: !!r.known?.[58007] },
      mall: { day: r.mallPurchases?.day || '', rows: Object.keys(r.mallPurchases?.rows || {}).length },
      titleShowAll: r.titles?.showAll !== false,
      // `owned` is what the game shows (ranking, earned or granted); `granted` is the hand-out itself.
      titles: titleDefinitions.map(d => ({
        id: d.id, name: d.name,
        kind: d.value ? 'ranked' : d.earned ? 'earned' : 'granted',
        owned: titleHolders(d, roles()).has(r.id),
        granted: d.flag ? r[d.flag] === true : (r.titlesGranted || []).includes(d.id),
        hidden: (r.titles?.hidden || []).includes(d.id),
      })),
    };
  }

  function bearer(req) {
    const header = String(req.headers.authorization || '');
    return header.startsWith('Bearer ') ? header.slice(7) : '';
  }
  const authorized = given => open || crypto.timingSafeEqual(digest(given), expected);

  async function body(req, limit = 65536) {
    // Decode once at the end: a UTF-8 character split across two chunks must not become U+FFFD.
    const parts = [];
    let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > limit) throw new AdminError('Dữ liệu quá lớn.'); parts.push(chunk); }
    const raw = Buffer.concat(parts).toString('utf8');
    if (!raw) return {};
    let b;
    try { b = JSON.parse(raw); } catch { throw new AdminError('JSON không hợp lệ.'); }
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw new AdminError('JSON không hợp lệ.');
    return b;
  }

  // Runs one action on one role, persists it, then refreshes or re-logs the player if online.
  async function act(r, action, b, ip) {
    init(r);
    const ws = online(r), ctx = { roles, grant, relogin: false };
    let message;
    const heldBefore = defaultLedger.holding(r);
    if (action === 'teleport') {
      const scene = int(b.scene, 1, 2 ** 31 - 1, 'Bản đồ');
      if (!scenes.has(scene)) throw new AdminError('Không có bản đồ này.');
      if (ws) { if (!ws.entity || !transfer(ws, scene)) throw new AdminError('Không dịch chuyển được lúc này (đang bay, bị khống chế hoặc chưa vào bản đồ).'); }
      else { const point = landing(scene); if (!point) throw new AdminError('Bản đồ này chưa có điểm đứng hợp lệ.'); Object.assign(r, { scene }, point); }
      message = `Đã dịch chuyển tới ${scenes.get(scene).name} (${r.x}, ${r.y}).`;
    } else if (action === 'kick') {
      if (!ws) throw new AdminError('Nhân vật không online.');
      ctx.relogin = true; message = 'Đã đưa nhân vật ra khỏi game.';
    } else if (action === 'password') {
      if (!validPassword(b.password)) throw new AdminError(`Mật khẩu cần ${PASSWORD_MIN}–${PASSWORD_MAX} ký tự.`);
      await accounts().setPassword(r.account, await hashPassword(b.password));
      message = `Đã đặt mật khẩu mới cho tài khoản ${r.account}.`;
    } else if (action === 'account-lock') {
      const store = accounts();
      if (typeof store.setLocked !== 'function') throw new AdminError('Kho tài khoản không hỗ trợ khóa.');
      const lock = b.locked !== false;
      if (lock && !await store.get(r.account)) throw new AdminError(`Tài khoản ${r.account} chưa có mật khẩu nên chưa đăng nhập được; không cần khóa.`);
      await store.setLocked(r.account, lock);
      // Locking takes a player offline: the session is dead, so the client cannot come back.
      if (lock) ctx.relogin = true;
      message = lock
        ? `Đã khóa tài khoản ${r.account}: không đăng nhập được cho tới khi mở khóa.`
        : `Đã mở khóa tài khoản ${r.account}.`;
    } else {
      const spec = ACTIONS[action];
      if (!spec) throw new AdminError('Thao tác không hợp lệ.');
      message = spec.run(r, b, ctx);
      if (!spec.live) ctx.relogin = true;
    }
    const change = defaultLedger.holding(r) - heldBefore;
    if (change > 0) ledger.source(r, 'admin', change); else ledger.sink(r, 'admin', -change);
    save();
    await flush();
    const safe = { ...b }; if ('password' in safe) safe.password = '***';
    log(`[admin] ${ip} ${action} role=${r.id} (${r.name}) ${JSON.stringify(safe)}`);
    if (ws && action !== 'password') {
      if (ctx.relogin) { notice(ws, RELOGIN_NOTICE); kick(ws); message += ' Người chơi đang online đã được đưa ra để vào lại game.'; }
      else if (action !== 'teleport') { refresh(ws); notice(ws, 'Nhân vật vừa được quản trị viên cập nhật.'); }
    }
    return message;
  }

  // Creates a character on an existing account, the same shape /api/role/create builds.
  async function create(b, ip) {
    if (typeof createRole !== 'function') throw new AdminError('Máy chủ không hỗ trợ tạo nhân vật từ trang quản trị.');
    const account = String(b.account ?? '').trim().toLowerCase();
    if (!account) throw new AdminError('Cần tên tài khoản sở hữu nhân vật.');
    if (!roles().some(v => String(v.account).toLowerCase() === account) && !await accounts().get(account))
      throw new AdminError(`Tài khoản ${account} không tồn tại. Hãy đăng ký trước ở trang /dang-ky/.`);
    const name = String(b.name ?? '').trim();
    if (!name || name.length > 24 || [...name].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127))
      throw new AdminError('Tên: 1–24 ký tự, không chứa ký tự điều khiển.');
    if (roles().some(v => v.name.toLowerCase() === name.toLowerCase())) throw new AdminError(`Tên "${name}" đã có nhân vật khác dùng.`);
    const role = createRole({
      account, name,
      party: int(b.party ?? 1, 1, 4, 'Phái'),
      head: int(b.head ?? 10, HEAD_MIN, HEAD_MAX, 'Kiểu đầu'),
      sex: int(b.sex ?? 0, 0, 1, 'Giới tính'),
    });
    init(role);
    save();
    await flush();
    log(`[admin] ${ip} role-create role=${role.id} (${role.name}) account=${account}`);
    return { message: `Đã tạo nhân vật ${role.name} (ID ${role.id}) cho tài khoản ${account}.`, role: detail(role) };
  }

  // Deletes a character for good. The name must be retyped, so a stray click cannot do it.
  async function destroy(r, b, ip) {
    if (typeof removeRole !== 'function') throw new AdminError('Máy chủ không hỗ trợ xóa nhân vật từ trang quản trị.');
    if (String(b.confirmName ?? '').trim() !== r.name) throw new AdminError(`Hãy nhập đúng tên "${r.name}" để xác nhận xóa.`);
    const ws = online(r);
    if (ws) { notice(ws, 'Nhân vật đã bị quản trị viên xóa.'); kick(ws); }
    // A guild lives on its founder's role, so deleting the founder would take the guild with it.
    const own = roles().map(v => v.guildData).filter(Boolean).find(g => g.members.some(m => m.id === r.id));
    const founder = !!r.guildData;
    if (own) {
      if (founder) { for (const v of roles()) if (v.guildData?.id === own.id) delete v.guildData; }
      else own.members = own.members.filter(m => m.id !== r.id);
    }
    const { id, name, account } = r;
    removeRole(r);
    save();
    await flush();
    log(`[admin] ${ip} delete role=${id} (${name}) account=${account}`);
    return `Đã xóa vĩnh viễn nhân vật ${name} (ID ${id}) của tài khoản ${account}` +
      (own ? (founder ? `; bang ${own.name} do nhân vật này lập nên đã giải tán` : `; đã rút khỏi bang ${own.name}`) : '') + '.';
  }

  // --- economy (server/src/monitoring/economy.cjs) ----------------------------------------------
  const holder = r => ({ id: r.id, name: r.name, account: r.account, level: r.level || 1, copper: r.copper || 0, depot: r.depot?.copper || 0, bot: isBot(r) });
  // Listed price per piece of every item in the open stalls (copper listings only), most listed first.
  function stallPrices(all) {
    const items = new Map();
    for (const r of all) for (const row of r.stall?.rows || []) {
      if (!(row.copper > 0) || !(row.item?.count > 0)) continue;
      const t = items.get(row.item.id) || { id: row.item.id, listings: 0, count: 0, copper: 0, unitSum: 0 };
      t.listings++; t.count += row.item.count; t.copper += row.copper; t.unitSum += row.copper / row.item.count;
      items.set(row.item.id, t);
    }
    return [...items.values()].sort((a, b) => b.listings - a.listings || b.copper - a.copper).slice(0, 30)
      .map(({ unitSum, ...t }) => ({ ...t, name: listedItemName(t.id), average: Math.round(unitSum / t.listings) }));
  }
  function economy() {
    ledger.sweep();
    const { days, large, watched, hourly } = ledger.summary();
    const all = roles(), byId = new Map(all.map(r => [r.id, r]));
    const totals = { roles: all.length, copper: 0, botCopper: 0, depot: 0, guildFunds: 0 };
    for (const r of all) {
      const held = defaultLedger.holding(r);
      totals.copper += held;
      totals.depot += r.depot?.copper || 0;
      totals.guildFunds += r.guildData?.copper || 0;
      if (isBot(r)) totals.botCopper += held;
    }
    const gainLimit = economyRules.alerts?.hourlyGainCopper || 0;
    return {
      days, totals,
      top: [...all].sort((a, b) => defaultLedger.holding(b) - defaultLedger.holding(a)).slice(0, 20).map(holder),
      stall: stallPrices(all),
      tax: { stall: economyRules.stallTax, trade: economyRules.tradeTax },
      alerts: {
        hourlyGainCopper: gainLimit,
        transferCopper: economyRules.alerts?.transferCopper || 0,
        hourly: gainLimit ? hourly.filter(v => v.gained >= gainLimit && byId.has(v.roleId))
          .sort((a, b) => b.gained - a.gained).slice(0, 50).map(v => ({ ...holder(byId.get(v.roleId)), gained: v.gained })) : [],
        transfers: large,
        received: watched,
      },
    };
  }

  // --- server settings (server/src/config) ------------------------------------------------------
  const CONFIG_LIMIT = 4 * 1024 * 1024;
  const configCtx = () => ({ items: itemById });
  function configEntry(name) {
    const e = settings.registry.byName.get(name);
    if (!e) throw new AdminError('Không có cấu hình này.');
    return e;
  }
  function configInfo(e) {
    return { ...e, overridden: settings.overridden(e.name), last: settings.lastChange(e.name) };
  }
  function checked(name, value) {
    const { errors, value: clean } = checkConfig(name, value, settings.defaults(name), configCtx());
    return { errors, clean };
  }
  // Accounts that redeemed each giftcode (a code is once per account).
  function codeUsage() {
    const out = {};
    for (const r of roles()) for (const code of Object.keys(r.welfare?.codes || {})) (out[code] ||= new Set()).add(r.account ?? r.id);
    return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.size]));
  }
  // Rolls the live drop tables N times for one monster level, with a stub drops instance (no world).
  let dropSim = null;
  function simulate(b) {
    const level = int(b.level ?? 1, 1, 200, 'Cấp quái');
    const kills = int(b.kills ?? 1000, 1, 100000, 'Số con');
    const party = int(b.party ?? 0, 0, 6, 'Phái');
    const boss = b.boss === true;
    dropSim ||= require('../gameplay/drops.cjs')({ send() {}, world: {}, save() {}, notice() {} });
    const { bossIds } = require('../gameplay/drops.cjs');
    const bands = settings.get('drop-tables').bands;
    // A normal kill uses a non-boss monster of the band covering this level (some bands hold bosses too).
    const normalOf = x => (x.cfgIds || []).find(id => !bossIds.has(id));
    const band = bands.find(x => level >= x.minLevel && level <= x.maxLevel && normalOf(x));
    const cfgId = boss ? [...bossIds][0] : (band ? normalOf(band) : 0);
    const totals = new Map();
    let money = 0, items = 0, equips = 0;
    const colours = new Map(SAMPLE_ORDER.map(q => [q, 0])), samples = new Map(SAMPLE_ORDER.map(q => [q, []]));
    for (let i = 0; i < kills; i++) for (const d of dropSim.roll({ cfgId, level }, party ? { party } : null)) {
      if (d.itemId === -1) { money += d.count; continue; }
      items += d.count;
      const def = itemById.get(d.itemId);
      if (def?.kind === 2) {
        // The same roll as a real kill (drops.roll); catalog-coloured pieces count under their colour.
        const colour = Math.min(4, Math.max(1, d.quality || 1));
        equips += d.count; colours.set(colour, colours.get(colour) + d.count);
        if (samples.get(colour).length < SAMPLE_MAX) samples.get(colour).push(equipSample(def, { ...d, quality: colour }));
      }
      const t = totals.get(d.itemId) || { id: d.itemId, name: itemById.get(d.itemId)?.name || `#${d.itemId}`, category: d.category, times: 0, count: 0 };
      t.times++; t.count += d.count; totals.set(d.itemId, t);
    }
    return { level, kills, boss, band: boss ? 'Boss' : band?.name || '(không thuộc vùng nào)', money, items,
      rows: [...totals.values()].sort((a, b) => b.times - a.times),
      equips, colours: [1, 2, 3, 4].map(q => ({ quality: q, name: COLOUR_NAMES[q], color: itemAssets.assets.qualityColors[q], count: colours.get(q) })),
      samples: pickSamples(samples) };
  }
  async function configApi(req, route, ip, json) {
    if (req.method === 'GET' && route === 'config') return json({ ok: true, configs: settings.registry.list.map(configInfo) });
    const m = /^config\/([a-z-]+)(?:\/(check|reset|simulate|history\/(\d+)))?$/.exec(route);
    if (!m) return false;
    const e = configEntry(m[1]), name = e.name, who = `admin@${ip}`;
    if (req.method === 'GET' && !m[2]) {
      return json({ ok: true, config: configInfo(e), value: settings.get(name), defaults: settings.defaults(name),
        history: settings.history(name), usage: name === 'giftcodes' ? codeUsage() : undefined });
    }
    if (req.method === 'GET' && m[3]) return json({ ok: true, value: settings.version(name, Number(m[3])) });
    if (req.method === 'POST' && m[2] === 'simulate') {
      // Leveling: hours/days to each milestone for the posted pace (or the live one), nothing saved.
      if (name === 'leveling') { const b = await body(req); return json({ ok: true, result: require('../gameplay/progression.cjs').preview(b?.pace || settings.get('leveling').pace) }); }
      if (name !== 'drop-rules') throw new AdminError('Chỉ mô phỏng được rơi đồ và tiến độ lên cấp.');
      return json({ ok: true, result: simulate(await body(req)) });
    }
    if (req.method === 'POST' && m[2] === 'reset') {
      try { settings.reset(name, who); } catch (error) { throw new AdminError(error.message); }
      log(`[admin] ${ip} config-reset ${name}`);
      return json({ ok: true, message: `Đã trả "${e.title}" về mặc định.` + (e.live ? '' : ' Cần khởi động lại server để áp dụng.'), value: settings.get(name), history: settings.history(name), config: configInfo(e) });
    }
    if (req.method === 'POST' && (m[2] === 'check' || !m[2])) {
      const b = await body(req, CONFIG_LIMIT);
      const { errors, clean } = checked(name, b.value);
      if (m[2] === 'check') return json({ ok: errors.length === 0, errors, message: errors.length ? '' : 'Dữ liệu hợp lệ.' });
      if (errors.length) return json({ ok: false, error: `Chưa lưu: ${errors.length} lỗi.`, errors }, 400);
      try { settings.set(name, clean, who); } catch (error) { throw new AdminError(error.message); }
      log(`[admin] ${ip} config-set ${name}`);
      return json({ ok: true, message: `Đã lưu "${e.title}".` + (e.live ? ' Có hiệu lực ngay.' : ' Cần khởi động lại server để áp dụng.'),
        value: settings.get(name), history: settings.history(name), config: configInfo(e) });
    }
    return false;
  }

  async function api(req, res, route, ip) {
    const json = (o, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
    if (!allowRemote && !LOOPBACK.test(ip)) return json({ ok: false, error: 'Trang quản trị chỉ mở cho truy cập từ chính máy chủ (localhost).' }, 403);
    if (open && !LOCAL_HOST.test(String(req.headers.host || ''))) return json({ ok: false, error: 'Hãy mở trang quản trị qua http://localhost.' }, 403);
    if (req.headers[HEADER] !== '1') return json({ ok: false, error: 'Thiếu header X-VLCM-Admin.' }, 403);
    const wait = failures.blocked(ip);
    if (wait) { res.setHeader('Retry-After', String(wait)); return json({ ok: false, error: 'Sai mã quá nhiều lần, thử lại sau.' }, 429); }
    const given = bearer(req);
    if (!authorized(given)) {
      if (given) failures.hit(ip); // opening the page without a saved token is not a guess
      return json({ ok: false, error: given ? 'Mã quản trị không đúng.' : 'Cần mã quản trị.' }, 401);
    }
    try {
      if (req.method === 'GET' && route === 'me') return json({ ok: true, open });
      if (req.method === 'GET' && route === 'catalog') return json({ ok: true, ...catalog });
      if (req.method === 'GET' && route === 'roles') {
        const q = String(new URL(req.url, 'http://x').searchParams.get('q') || '').trim().toLowerCase();
        const list = roles().filter(r => !q || String(r.id) === q || r.name.toLowerCase().includes(q) || String(r.account).toLowerCase().includes(q));
        return json({ ok: true, total: list.length, roles: list.slice(0, 200).map(summary) });
      }
      if (req.method === 'GET' && route === 'economy') return json({ ok: true, ...economy() });
      if (req.method === 'GET' && route === 'bots') return json({ ok: true, ...bots.list() });
      if (req.method === 'POST' && route === 'bots/seed') {
        const result = await bots.seed(await body(req));
        log(`[admin] ${ip} bots-seed item=${result.itemId} count=${result.count} quality=${result.quality} roles=${result.given.map(v => v.id).join(',')}`);
        return json({ ok: true, message: `Đã phát ${result.count} × ${result.name} cho ${result.given.length} bot.` +
          (result.missing ? ` Còn ${result.missing} chưa phát được vì túi bot đầy.` : ''), ...result });
      }
      if (req.method === 'POST' && route === 'bots/recall') {
        const result = await bots.recall(await body(req));
        log(`[admin] ${ip} bots-recall rows=${result.rows} mailed=${result.mailed}`);
        return json({ ok: true, message: `Đã thu ${result.rows} món khỏi gian hàng bot` +
          (result.mailed ? ` (${result.mailed} món gửi qua thư vì túi đầy)` : '') + '.', ...result });
      }
      if (route === 'config' || route.startsWith('config/')) {
        if (await configApi(req, route, ip, json) !== false) return;
        return json({ ok: false, error: 'Không có API này.' }, 404);
      }
      if (req.method === 'POST' && route === 'role-create') {
        const { message, role } = await create(await body(req), ip);
        return json({ ok: true, message, role });
      }
      const m = /^roles\/(\d+)(?:\/([a-z-]+))?$/.exec(route);
      const r = m && roles().find(v => v.id === Number(m[1]));
      if (m && !r) return json({ ok: false, error: 'Không tìm thấy nhân vật.' }, 404);
      if (m && req.method === 'GET' && !m[2]) {
        const row = await accounts().get(String(r.account).toLowerCase());
        return json({ ok: true, role: { ...detail(r), accountKnown: !!row, accountLocked: !!row?.lockedAt } });
      }
      // Deleting removes the character, so there is no detail to send back afterwards.
      if (m && req.method === 'POST' && m[2] === 'delete') {
        const message = await destroy(r, await body(req), ip);
        return json({ ok: true, message, deleted: true });
      }
      if (m && req.method === 'POST' && m[2]) {
        const message = await act(r, m[2], await body(req), ip);
        const row = await accounts().get(String(r.account).toLowerCase());
        return json({ ok: true, message, role: { ...detail(r), accountKnown: !!row, accountLocked: !!row?.lockedAt } });
      }
      return json({ ok: false, error: 'Không có API này.' }, 404);
    } catch (error) {
      if (error instanceof AdminError) return json({ ok: false, error: error.message }, 400);
      throw error;
    }
  }

  // Returns true when the request belonged to the admin panel.
  async function handle(req, res, p, ip) {
    if (p !== '/admin' && !p.startsWith('/admin/') && !p.startsWith('/admin-api/')) return false;
    if (!enabled) { res.writeHead(404); res.end('Not found'); return true; }
    if (p === '/admin') { res.writeHead(301, { Location: '/admin/' }); res.end(); return true; }
    if (p === '/admin/') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
        'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; form-action 'none'",
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      });
      res.end(fs.readFileSync(PAGE));
      return true;
    }
    if (p.startsWith('/admin-api/')) { await api(req, res, p.slice(11), ip); return true; }
    res.writeHead(404); res.end('Not found'); return true;
  }

  // marketPlan serves the bot process, so it works whether or not the panel itself is enabled.
  return { enabled, open, handle, detail, marketPlan: bots.marketPlan };
};

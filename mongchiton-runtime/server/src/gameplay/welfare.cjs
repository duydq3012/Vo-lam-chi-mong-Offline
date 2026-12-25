// Phúc lợi: điểm danh (daily/monthly check-in), quà online (online-time + login-day rewards) and
// giftcode. Protocol decoded from the shipped client, build 7c1bebf98598:
//   chunk-ZRPDO3P5  the shared message registry: C→S request ids `L` (0x212..0x21f) and
//                   S→C response ids `D` (0x226..0x230).
//   chunk-MN4IK5S6  the "daily" store/HUD: builds the sign/online/login widgets and wires
//                   `socket.on(responseId, packet => store.apply(id, packet, now))`.
//   chunk-ZLY6HURM  store `apply(id, reader, now)`: the exact body parsers (see writers below).
//   m-phuc-loi-T5MWNJ36  the "Phúc lợi / 限时大奖兑换" panel (điểm danh + giftcode tabs).
//   main.js  the giftcode connector: redeem(code,id) → C CodeRedeem str(code) i32(eventId).
// The full packet table and field order is in docs/PROTOCOL-WELFARE.md.
//
// C→S requests (fixed sizes in `packets.sizes`; CodeRedeem/CodeCheck are variable, checked here):
//   530 SignInfo ()          531 SignCheck ()        532 SignClaim (i32 tierDay)
//   533 OnlineInfo ()        534 LoginClaim (i32 day) 535 BoxClaim ()
//   536 ActiveInfo ()        537 ActiveCheck ()       538 ChestClaim (u8 index)
//   539 BenefitInfo ()       540 CodeCheck (*)        541 CodeRedeem (str code, i32 eventId)
//   542 PendingTake (i32 id) 543 Affiche ()
// S→C responses:
//   550 Sign   551 Online  552 Box    553 Active   554 Benefit  555 Code
//   556 CodeDone 557 Pending 558 Hint 559 Affiche   560 Open
//
// Reset, thresholds, reward lists and giftcode contents are LOCAL rules in server/data/welfare.json
// and server/data/giftcodes.json (both carry a `source` string saying so). Điểm danh and quà online
// persist on `role.welfare`; giftcode redemptions are once per account (scanned across the account's
// roles). Năng động (Active/ActiveCheck/ChestClaim), hộp quà online (Box/BoxClaim), quà chưa nhận
// (Pending/PendingTake) and the quà tân thủ level mails run on the same LOCAL config; Benefit and
// Affiche answer with a well-formed empty response.
const C = { SignInfo: 530, SignCheck: 531, SignClaim: 532, OnlineInfo: 533, LoginClaim: 534, BoxClaim: 535,
  ActiveInfo: 536, ActiveCheck: 537, ChestClaim: 538, BenefitInfo: 539, CodeCheck: 540, CodeRedeem: 541,
  PendingTake: 542, Affiche: 543 };
const S = { Sign: 550, Online: 551, Box: 552, Active: 553, Benefit: 554, Code: 555, CodeDone: 556,
  Pending: 557, Hint: 558, Affiche: 559, Open: 560 };
// Hint bit flags (chunk-MN4IK5S6: sign/active/login/pending/box).
const HINT = { sign: 0x1, active: 0x2, login: 0x4, pending: 0x8, box: 0x10 };
// The shared objects that admin edits replace in place (server/src/config/store.cjs).
const settings = require('../config/store.cjs');
const equipQuality = require('./equip-quality.cjs');
const ledger = require('../monitoring/economy.cjs');
const { isBrokenGear } = require('./item-rules.cjs');
const economyRules = require('../../data/economy.json');   // LOCAL: giftcodeMinLevel, read at call time

function monthKey(t) { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth() + 1}`; }
function dayKey(t) { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; }
// Monday-first weekday (1..7) of day 1 of the month, matching the client's renderDays offset.
function firstWeekday(t) { const d = new Date(t); const j = new Date(d.getFullYear(), d.getMonth(), 1).getDay(); return ((j + 6) % 7) + 1; }
function daysInMonth(t) { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(); }
function popcount(mask) { let n = 0; for (let i = 1; i <= 31; i++) if (mask & (1 << i)) n++; return n; }

module.exports = function welfare({ send, save, grant, onChange = () => {}, itemDefs = require('./inventory.cjs').itemDefinitions,
  roles = () => [], mail = null, random = Math.random, now = Date.now, config = settings.get('welfare'), codes: givenCodes }) {
  const defs = new Map(itemDefs.map(d => [d.id, d]));
  // Derived views of the config, rebuilt when an admin edit lands (only for the shared default objects).
  let signTiers, signDaily, onlineTiers, loginTiers, codeMap, activeCfg, boxCfg;
  function derive() {
    signTiers = config.sign?.tiers || []; signDaily = config.sign?.daily || [];
    onlineTiers = config.online?.tiers || []; loginTiers = config.online?.logins || [];
    activeCfg = config.active || { tasks: [], chests: [] }; boxCfg = config.box || { pool: [] };
    const codes = givenCodes || settings.get('giftcodes').codes;
    codeMap = new Map(Object.entries(codes || {}).map(([k, v]) => [k.toUpperCase(), v]));
  }
  derive();
  if (config === settings.get('welfare')) settings.onChange('welfare', derive);
  if (!givenCodes) settings.onChange('giftcodes', derive);
  const notice = (ws, text) => send(ws, 112, w => w.u8(1).str(text));

  function init(r) {
    const w = (r.welfare ||= {});
    w.sign ||= { month: '', mask: 0, claimed: {} };
    w.online ||= { day: '', seconds: 0, tiers: {}, loginDate: '', loginTotal: 0, logins: {} };
    w.codes ||= {};
    w.daily ||= { key: '' };
    w.pending ||= [];
    w.newbie ||= {};
    return w;
  }
  // Server-local monthly reset for điểm danh.
  function refreshSign(w, t) {
    const key = monthKey(t);
    if (w.sign.month !== key) { w.sign.month = key; w.sign.mask = 0; w.sign.claimed = {}; }
  }
  // Server-local daily reset for the online-time accumulator; login-day count is lifetime.
  function refreshOnline(w, t) {
    const key = dayKey(t);
    if (w.online.day !== key) { w.online.day = key; w.online.seconds = 0; w.online.tiers = {}; }
  }
  function signCount(w) { return popcount(w.sign.mask >>> 0); }
  function reward(w, rw) { const d = defs.get(rw.id); w.i32(rw.id).i32(rw.count).str(d?.name || String(rw.id)).i32(d?.icon || 0); }

  // --- điểm danh ---------------------------------------------------------------------------------
  function signState(w, tier) {
    if (w.sign.claimed[tier.day]) return 2;            // đã nhận
    return signCount(w) >= tier.day ? 1 : 0;           // 1 có thể nhận, 0 chưa đủ
  }
  function sendSign(ws) {
    const w = init(ws.role), t = now(); refreshSign(w, t);
    const d = new Date(t), today = d.getDate();
    const focus = signTiers.find(x => signState(w, x) === 1)?.day || signTiers[0]?.day || 1;
    send(ws, S.Sign, wr => {
      wr.u8(1).u8(d.getMonth() + 1).u8(daysInMonth(t)).u8(today).u8(firstWeekday(t)).u32(w.sign.mask >>> 0).u8(focus).u8(signTiers.length);
      for (const tier of signTiers) { wr.u8(tier.day).u8(signState(w, tier)).u8(tier.rewards.length); for (const rw of tier.rewards) reward(wr, rw); }
    });
  }
  // Daily check-in: once per server-local day grants `daily`, sets today's bit (so the month count rises).
  function signCheck(ws) {
    const w = init(ws.role), t = now(); refreshSign(w, t);
    const today = new Date(t).getDate(), bit = 1 << today;
    if (!(w.sign.mask & bit)) {
      if (!grantAll(ws, signDaily)) { notice(ws, 'Túi đồ đã đầy, không thể điểm danh hôm nay.'); return; }
      w.sign.mask = (w.sign.mask | bit) >>> 0; save(); onChange(ws);
      notice(ws, 'Điểm danh thành công. Nhận quà điểm danh hằng ngày!');
    }
    sendSign(ws); sendHint(ws);
  }
  function signClaim(ws, day) {
    const w = init(ws.role), t = now(); refreshSign(w, t);
    const tier = signTiers.find(x => x.day === day);
    if (tier && !w.sign.claimed[day] && signCount(w) >= day) {
      if (!grantAll(ws, tier.rewards)) { notice(ws, 'Túi đồ đã đầy, không thể nhận mốc điểm danh.'); return; }
      w.sign.claimed[day] = now(); save(); onChange(ws);
      notice(ws, `Nhận thưởng mốc ${day} ngày điểm danh!`);
    } else if (tier && w.sign.claimed[day]) notice(ws, 'Mốc điểm danh này đã nhận.');
    else notice(ws, 'Chưa đủ số ngày điểm danh cho mốc này.');
    sendSign(ws); sendHint(ws);
  }

  // --- quà online + quà đăng nhập ----------------------------------------------------------------
  function loginState(w, tier) {
    if (w.online.logins[tier.day]) return 2;
    return w.online.loginTotal >= tier.day ? 1 : 0;
  }
  function sendOnline(ws) {
    const w = init(ws.role), t = now(); refreshOnline(w, t);
    send(ws, S.Online, wr => {
      wr.i32(Math.min(w.online.seconds, 2 ** 31 - 1)).u8(onlineTiers.length);
      for (const tier of onlineTiers) { wr.u16(tier.minutes).u8(tier.rewards.length); for (const rw of tier.rewards) reward(wr, rw); }
      wr.u8(Math.min(255, w.online.loginTotal)).u8(loginTiers.length);
      for (const tier of loginTiers) { wr.u8(tier.day).u8(loginState(w, tier)).u8(tier.rewards.length); for (const rw of tier.rewards) reward(wr, rw); }
    });
  }
  // Accumulate online seconds and auto-grant any online-time tier reached today. Returns true if it
  // granted something (so the caller can re-push Online). Driven from the per-player tick.
  function accrue(ws) {
    if (!ws.ready || !ws.role) return;
    const w = init(ws.role), t = now(); refreshOnline(w, t);
    const last = ws.welfareAt ?? t;
    const secs = Math.floor((t - last) / 1000);
    if (secs <= 0) return;
    ws.welfareAt = last + secs * 1000;
    w.online.seconds += secs;
    let granted = false;
    for (const tier of onlineTiers)
      if (!w.online.tiers[tier.minutes] && w.online.seconds >= tier.minutes * 60) {
        w.online.tiers[tier.minutes] = true; granted = true;
        if (grantAll(ws, tier.rewards)) notice(ws, `Nhận quà online ${tier.minutes} phút!`);
        else { keep(ws, tier.rewards); notice(ws, `Túi đầy: quà online ${tier.minutes} phút nằm ở Quà chưa nhận.`); }
      }
    if (granted) { save(); onChange(ws); sendOnline(ws); sendHint(ws); }
  }
  function loginClaim(ws, day) {
    const w = init(ws.role), t = now(); refreshOnline(w, t);
    const tier = loginTiers.find(x => x.day === day);
    if (tier && !w.online.logins[day] && w.online.loginTotal >= day) {
      if (!grantAll(ws, tier.rewards)) { notice(ws, 'Túi đồ đã đầy, không thể nhận quà đăng nhập.'); return; }
      w.online.logins[day] = now(); save(); onChange(ws);
      notice(ws, `Nhận quà đăng nhập ngày thứ ${day}!`);
    } else if (tier && w.online.logins[day]) notice(ws, 'Quà đăng nhập này đã nhận.');
    else notice(ws, 'Chưa đủ số ngày đăng nhập cho mốc này.');
    sendOnline(ws); sendHint(ws);
  }

  // --- giftcode ----------------------------------------------------------------------------------
  function redeemed(r, code) {
    // Once per account: a code counts as used if any role of the account holds it.
    if (r.welfare?.codes?.[code]) return true;
    return roles().some(x => x.account && x.account === r.account && x.welfare?.codes?.[code]);
  }
  // Accounts that have redeemed a code (a code is once per account).
  function usedBy(code) { return new Set(roles().filter(x => x.welfare?.codes?.[code]).map(x => x.account ?? x.id)).size; }
  // The giftcode form lives in the gift-event panel (chunk-HGOYDMSI `Qt`, m-phuc-loi `aX`): its
  // Giftcode tab asks C1241 Info for event 9100000 and only shows the code box for a content row of
  // view 64 that carries a code object; the row's code id comes back as CodeRedeem's eventId.
  // The row's text, desc and howTo are LOCAL wording; one generic row serves every admin code, so
  // `claimed` stays 0 (a redeemed code is refused per account in codeRedeem instead).
  const GIFT = { List: 1240, Info: 1241, SList: 1260, SInfo: 1261, CODE_EVENT: 9100000, VIEW_CODE: 64, CODE_ID: 1 };
  function giftList(ws, tab) {
    // No limited-time gift events are run here: tab echo, empty desc, no events, no NPC links.
    send(ws, GIFT.SList, wr => wr.i32(tab).str('').u16(0).u16(0));
  }
  function giftInfo(ws, eventId) {
    send(ws, GIFT.SInfo, wr => {
      wr.i32(eventId);
      if (eventId !== GIFT.CODE_EVENT) { wr.u16(0); return; }
      wr.u16(1).i32(eventId).u8(GIFT.VIEW_CODE).str('Giftcode');
      wr.i32(GIFT.CODE_ID).str('Nhập mã quà tặng để nhận thưởng.')
        .str('Nhập mã vào ô Mã số rồi bấm Nhận thưởng. Mỗi mã chỉ nhận được một lần cho mỗi tài khoản.')
        .str('').u32(0).u32(0).u32(Math.floor(now() / 1000)).u8(0).str('');
      wr.u8(0);                                         // awards: each code grants its own rewards
    });
  }
  function codeRedeem(ws, raw, eventId) {
    const r = ws.role, w = init(r), code = String(raw || '').trim().toUpperCase();
    if (!code) { notice(ws, 'Hãy nhập mã thẻ quà tặng.'); return; }
    const minLevel = economyRules.giftcodeMinLevel || 0;
    if ((r.level || 1) < minLevel) { notice(ws, `Cần đạt cấp ${minLevel} để nhập mã quà tặng.`); return; }
    const def = codeMap.get(code);
    if (!def) { notice(ws, 'Mã quà tặng không tồn tại hoặc đã hết hạn.'); return; }
    // Optional limits set in the admin panel: expires (YYYY-MM-DD, last valid day, server-local) and
    // maxUses (accounts across the whole server).
    if (def.expires && now() > new Date(`${def.expires}T23:59:59`).getTime()) { notice(ws, 'Mã quà tặng không tồn tại hoặc đã hết hạn.'); return; }
    if (redeemed(r, code)) { notice(ws, 'Mã quà tặng này tài khoản của bạn đã nhận rồi.'); return; }
    if (def.maxUses && usedBy(code) >= def.maxUses) { notice(ws, 'Mã quà tặng đã hết lượt sử dụng.'); return; }
    const copper = def.copper || 0, gold = def.gold || 0, items = def.items || [];
    if (items.some(it => isBrokenGear(defs.get(it.id)))) { notice(ws, 'Mã quà tặng có vật phẩm bị lỗi, vui lòng báo quản trị viên.'); return; }
    if (copper && !Number.isSafeInteger((r.copper || 0) + copper)) { notice(ws, 'Vượt giới hạn tiền đồng.'); return; }
    // LOCAL: giftcode tpoint is paid as bound tpoint (wallet.locked), which trade and stalls cannot move.
    if (gold && !Number.isSafeInteger((r.wallet?.locked || 0) + gold)) { notice(ws, 'Vượt giới hạn tpoint.'); return; }
    // Stage items so a full bag refuses atomically.
    const staged = JSON.parse(JSON.stringify(r));
    for (const it of items) if (!grant(staged, it.id, it.count, true)) { notice(ws, 'Túi đồ đã đầy, hãy dọn bớt rồi nhập lại mã.'); return; }
    if (staged.inventory) r.inventory = staged.inventory;
    if (copper) { r.copper = (r.copper || 0) + copper; ledger.source(r, 'gift', copper); }
    if (gold) { r.wallet ||= { gold: 0, locked: 0 }; r.wallet.locked = (r.wallet.locked || 0) + gold; }
    w.codes[code] = now(); save(); onChange(ws);
    // S.Code shows what was granted; S.CodeDone clears the client's code input.
    send(ws, S.Code, wr => { wr.i32(copper).i32(gold).i32(0).u8(items.length); for (const it of items) reward(wr, it); });
    send(ws, S.CodeDone, () => {});
    notice(ws, `Nhập mã "${code}" thành công!`);
    void eventId;
  }

  // --- năng động / hộp quà online / quà chưa nhận -------------------------------------------------
  // Per-day counters, reset on the server-local day.
  function day(w, t) {
    const key = dayKey(t);
    if (w.daily.key !== key) w.daily = { key, check: 0, kill: 0, task: 0, box: 0, chests: {} };
    return w.daily;
  }
  // Hooks from the rest of gameplay: kills, quests handed in.
  function count(ws, track, n = 1) { if (ws.role) { const w = init(ws.role); day(w, now())[track] = (day(w, now())[track] || 0) + n; } }
  function progress(w, track, t) {
    if (track === 'sign') return w.sign.mask & (1 << new Date(t).getDate()) ? 1 : 0;
    if (track === 'online') return Math.floor(w.online.seconds / 60);
    return day(w, t)[track] || 0;
  }
  function score(w, t) {
    return activeCfg.tasks.reduce((n, task) => n + (progress(w, task.track, t) >= task.max ? task.score : 0), 0);
  }
  const maxScore = () => activeCfg.tasks.reduce((n, task) => n + task.score, 0);
  const chestState = (w, i, t) => (day(w, t).chests[i] ? 2 : score(w, t) >= activeCfg.chests[i].need ? 1 : 0);
  function sendActive(ws) {
    const w = init(ws.role), t = now(); refreshSign(w, t); refreshOnline(w, t);
    const d = day(w, t);
    send(ws, S.Active, wr => {
      wr.i32(score(w, t)).i32(maxScore()).u8(0).u8(d.check ? 1 : 0).u8(((new Date(t).getDay() + 6) % 7) + 1).u16(activeCfg.tasks.length);
      for (const task of activeCfg.tasks) wr.str(task.name).str(task.tip || '').u16(Math.min(progress(w, task.track, t), task.max)).u16(task.max).u16(task.score);
      wr.u8(activeCfg.chests.length);
      activeCfg.chests.forEach((c, i) => { reward(wr, c.reward); wr.i32(c.need).u8(chestState(w, i, t)); });
    });
  }
  function activeCheck(ws) {
    const w = init(ws.role), d = day(w, now());
    if (!d.check) { d.check = 1; save(); notice(ws, 'Báo danh năng động thành công.'); }
    sendActive(ws); sendHint(ws);
  }
  function chestClaim(ws, index) {
    const w = init(ws.role), t = now(), i = index - 1, c = activeCfg.chests[i];
    if (!c || chestState(w, i, t) !== 1) notice(ws, c && chestState(w, i, t) === 2 ? 'Rương này đã mở.' : 'Chưa đủ điểm năng động.');
    else if (!grantAll(ws, [c.reward])) notice(ws, 'Túi đồ đã đầy, không thể mở rương.');
    else { day(w, t).chests[i] = 1; save(); onChange(ws); notice(ws, `Mở rương năng động ${c.need} điểm.`); }
    sendActive(ws); sendHint(ws);
  }
  // Hộp quà online: has = boxes left today; cd = seconds of online time until the next one.
  function boxState(w, t) {
    refreshOnline(w, t);
    const taken = day(w, t).box || 0, per = boxCfg.perDay || 0, every = (boxCfg.everyMinutes || 20) * 60;
    if (taken >= per) return { has: 0, cd: 0 };
    return { has: 1, cd: Math.max(0, (taken + 1) * every - w.online.seconds) };
  }
  const sendBox = ws => { const b = boxState(init(ws.role), now()); send(ws, S.Box, w => w.u8(b.has).i32(b.cd)); };
  function boxRoll(r) {
    const total = boxCfg.pool.reduce((n, x) => n + x.weight, 0);
    let roll = random() * total;
    const row = boxCfg.pool.find(x => (roll -= x.weight) < 0) || boxCfg.pool[0];
    // A box prize is a random drop, so equipment from it rolls a colour (equip-quality.cjs).
    if (!row.potion) return { id: row.id, count: row.count, mint: d => equipQuality.roll(d, { random })?.state };
    const tiers = boxCfg.potions[row.potion].filter(([lv]) => lv <= (r.level || 1));
    return { id: tiers.at(-1)[1], count: row.count };
  }
  function boxClaim(ws) {
    const w = init(ws.role), t = now(), b = boxState(w, t);
    if (!b.has) notice(ws, 'Hôm nay đã nhận hết hộp quà online.');
    else if (b.cd > 0) notice(ws, `Còn ${Math.ceil(b.cd / 60)} phút nữa mới nhận được hộp quà online.`);
    else {
      const rw = boxRoll(ws.role);
      if (!grantAll(ws, [rw])) notice(ws, 'Túi đồ đã đầy, hãy dọn chỗ rồi nhận hộp quà online.');
      else { day(w, t).box = (day(w, t).box || 0) + 1; save(); onChange(ws); notice(ws, `Hộp quà online: ${defs.get(rw.id)?.name || rw.id} x${rw.count}.`); }
    }
    sendBox(ws); sendHint(ws);
  }
  // Quà chưa nhận: rewards held back for a full bag.
  function keep(ws, rewards) { const w = init(ws.role); for (const rw of rewards) w.pending.push({ id: rw.id, count: rw.count }); save(); sendPending(ws); }
  function pendingTake(ws, id) {
    const w = init(ws.role), i = w.pending.findIndex(x => x.id === id);
    if (i < 0) notice(ws, 'Không còn quà này.');
    else if (!grantAll(ws, [w.pending[i]])) notice(ws, 'Túi đồ đã đầy, hãy dọn chỗ rồi nhận.');
    else { w.pending.splice(i, 1); save(); onChange(ws); }
    sendPending(ws); sendHint(ws);
  }
  // Quà tân thủ: one system mail per level milestone (level 1 = first login), so a full bag loses nothing.
  function newbie(ws) {
    if (!mail) return;
    const r = ws.role, w = init(r);
    // A character that already passed some milestones before this existed is not paid them in one go.
    if (!w.newbie.since) {
      w.newbie.since = now();
      if ((r.level || 1) > 1) for (const g of config.newbie?.gifts || []) if (g.level <= r.level) w.newbie[g.level] = 'before';
      save();
    }
    for (const g of config.newbie?.gifts || []) {
      if ((r.level || 1) < g.level || w.newbie[g.level]) continue;
      w.newbie[g.level] = now();
      // A row with `sect` gives the piece of the role's own sect ({ "1": id, ... } by role.party).
      const items = g.items.map(it => ({ id: it.sect ? it.sect[r.party] : it.id, count: it.count, bind: true })).filter(it => it.id);
      mail.deliver(r, { from: 'Hệ thống', title: g.title, body: g.body, copper: g.copper || 0, items });
      save();
    }
  }
  const sendBenefit = ws => send(ws, S.Benefit, w => w.f64(0).i32(0).i32(0).i32(0).i32(0).i32(0).u8(0));
  const sendPending = ws => { const list = init(ws.role).pending; send(ws, S.Pending, w => { w.u16(list.length); for (const rw of list) reward(w, rw); }); };
  const sendAffiche = ws => send(ws, S.Affiche, w => w.u8(0));

  function hintFlags(ws) {
    const w = init(ws.role), t = now(); refreshSign(w, t); refreshOnline(w, t);
    let flags = 0;
    const today = new Date(t).getDate();
    if (!(w.sign.mask & (1 << today)) || signTiers.some(x => signState(w, x) === 1)) flags |= HINT.sign;
    if (loginTiers.some(x => loginState(w, x) === 1)) flags |= HINT.login;
    if (!day(w, t).check || activeCfg.chests.some((c, i) => chestState(w, i, t) === 1)) flags |= HINT.active;
    if (w.pending.length) flags |= HINT.pending;
    const b = boxState(w, t); if (b.has && !b.cd) flags |= HINT.box;
    return flags;
  }
  function sendHint(ws) { send(ws, S.Hint, w => w.u8(hintFlags(ws))); }

  // LOCAL: every welfare reward is bound.
  function grantAll(ws, rewards) {
    const r = ws.role, staged = JSON.parse(JSON.stringify(r));
    for (const rw of rewards) if (!grant(staged, rw.id, rw.count, true, rw.mint)) return false;
    if (staged.inventory) r.inventory = staged.inventory;
    return true;
  }

  // Trợ Chiến › Thu Lộc: the free gifts that can be taken right now, and taking them all at once.
  // Source flags (local numbering, display-only on the client): 1 daily check-in, 2 check-in
  // milestones, 4 login-day gifts. Online-time tiers are granted by `accrue` on their own.
  const THU_LOC = [[1, 'Điểm danh hằng ngày'], [2, 'Mốc điểm danh tháng'], [4, 'Quà đăng nhập tuần']];
  function claimable(ws) {
    const w = init(ws.role), t = now(); refreshSign(w, t); refreshOnline(w, t);
    const ready = { 1: !(w.sign.mask & (1 << new Date(t).getDate())) && signDaily.length > 0,
      2: signTiers.some(x => signState(w, x) === 1), 4: loginTiers.some(x => loginState(w, x) === 1) };
    return THU_LOC.map(([flag, name]) => ({ flag, name, ready: ready[flag], detail: ready[flag] ? 'Có quà' : 'Đã nhận' }));
  }
  function autoClaim(ws, mask = 7, { manual = false } = {}) {
    const w = init(ws.role), t = now(); refreshSign(w, t); refreshOnline(w, t);
    const got = [], take = (source, rewards) => { if (!grantAll(ws, rewards)) return false; for (const rw of rewards) got.push({ source, id: rw.id, count: rw.count }); return true; };
    const bit = 1 << new Date(t).getDate();
    let full = false;
    if (mask & 1 && !(w.sign.mask & bit) && signDaily.length) {
      if (take('Điểm danh', signDaily)) w.sign.mask = (w.sign.mask | bit) >>> 0; else full = true;
    }
    if (mask & 2) for (const tier of signTiers)
      if (signState(w, tier) === 1) { if (take(`Mốc ${tier.day} ngày`, tier.rewards)) w.sign.claimed[tier.day] = t; else full = true; }
    if (mask & 4) for (const tier of loginTiers)
      if (loginState(w, tier) === 1) { if (take(`Đăng nhập ngày ${tier.day}`, tier.rewards)) w.online.logins[tier.day] = t; else full = true; }
    // The automatic pass reruns every housekeeping minute while a gift stays ready, so a full bag
    // is reported once per socket per day; an explicit claim (`manual`) always reports it.
    if (full && (manual || ws.thuLocFullDay !== dayKey(t))) { ws.thuLocFullDay = dayKey(t); notice(ws, 'Thu Lộc: túi đồ đã đầy, còn quà chưa nhận.'); }
    if (got.length) { save(); onChange(ws); sendHint(ws); }
    return got;
  }

  // Login-day count: each server-local day the role is seen counts once, whether it logs in that
  // day or is still online from the day before. Returns true when it counted a new day.
  function countLoginDay(w, t) {
    const today = dayKey(t);
    if (w.online.loginDate === today) return false;
    w.online.loginDate = today; w.online.loginTotal++; save();
    return true;
  }
  function login(ws) {
    const w = init(ws.role), t = now();
    refreshSign(w, t); refreshOnline(w, t);
    countLoginDay(w, t);
    ws.welfareAt = t;
    newbie(ws);
    sendHint(ws);
  }
  function tick(ws) {
    if (ws.ready && ws.role && countLoginDay(init(ws.role), now())) sendHint(ws);
    accrue(ws);
    if (ws.ready && ws.role && now() >= (ws.newbieAt || 0)) { ws.newbieAt = now() + 10000; newbie(ws); }
  }

  function handle(ws, id, b) {
    if (id === GIFT.List || id === GIFT.Info) {
      if (b.length !== 4) throw Error('welfare length');
      if (ws.ready && ws.role) (id === GIFT.List ? giftList : giftInfo)(ws, b.readInt32BE(0));
      return true;
    }
    if (!Object.values(C).includes(id)) return false;
    if (!ws.ready || !ws.role) return true;
    switch (id) {
      case C.SignInfo: sendSign(ws); break;
      case C.SignCheck: signCheck(ws); break;
      case C.SignClaim: if (b.length !== 4) throw Error('welfare length'); signClaim(ws, b.readInt32BE(0)); break;
      case C.OnlineInfo: sendOnline(ws); sendBox(ws); sendPending(ws); break;
      case C.LoginClaim: if (b.length !== 4) throw Error('welfare length'); loginClaim(ws, b.readInt32BE(0)); break;
      case C.CodeRedeem: {
        if (b.length < 2) throw Error('welfare length');
        const n = b.readUInt16BE(0);
        if (2 + n + 4 !== b.length) throw Error('welfare length');
        codeRedeem(ws, b.toString('utf8', 2, 2 + n), b.readInt32BE(2 + n)); break;
      }
      case C.CodeCheck: break;                            // query only; nothing to push for the local build
      case C.BoxClaim: boxClaim(ws); break;
      case C.ActiveInfo: sendActive(ws); sendHint(ws); break;
      case C.ActiveCheck: activeCheck(ws); break;
      case C.ChestClaim: if (b.length !== 1) throw Error('welfare length'); chestClaim(ws, b[0]); break;
      case C.BenefitInfo: sendBenefit(ws); break;
      case C.PendingTake: if (b.length !== 4) throw Error('welfare length'); pendingTake(ws, b.readInt32BE(0)); break;
      case C.Affiche: sendAffiche(ws); break;
      default: return false;
    }
    return true;
  }

  return { init, handle, login, tick, accrue, sendSign, sendOnline, sendHint, claimable, autoClaim, count, sendActive, sendBox, definitions: { config, get codes() { return codeMap; } }, C, S };
};
module.exports.packets = { sizes: { 530: 0, 531: 0, 532: 4, 533: 0, 534: 4, 535: 0, 536: 0, 537: 0, 538: 1, 539: 0, 542: 4, 543: 0, 1240: 4, 1241: 4 } };
module.exports.C = { SignInfo: 530, SignCheck: 531, SignClaim: 532, OnlineInfo: 533, LoginClaim: 534, BoxClaim: 535, ActiveInfo: 536, ActiveCheck: 537, ChestClaim: 538, BenefitInfo: 539, CodeCheck: 540, CodeRedeem: 541, PendingTake: 542, Affiche: 543 };
module.exports.S = { Sign: 550, Online: 551, Box: 552, Active: 553, Benefit: 554, Code: 555, CodeDone: 556, Pending: 557, Hint: 558, Affiche: 559, Open: 560 };

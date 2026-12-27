// Sư đồ (mentor / apprentice). Wire layout recovered from the original client, build
// 7c1bebf98598: the store in src/main.js sends C 878 as `u8 op` + body and dispatches S 879 on
// `u8 op` through the readers exported by src/chunk-QKOR3L2W.js. See docs/PROTOCOL-SU-DO.md.
// Balance/text data is resolved-data/client-data/mentor.json; reward amounts are local balance.
const data = require('../../../resolved-data/client-data/mentor.json');
const appearance = require('./appearance.cjs');
const progression = require('./progression.cjs');
const { isBot } = require('../monitoring/bot-accounts.cjs');

const IN = 878, OUT = 879;
// Client ops: `v` in chunk-QKOR3L2W.js.
const C = { List: 1, Candidates: 2, Request: 3, Answer: 4, Leave: 5, Kick: 6, AutoConfirm: 7,
  MasterClaim: 8, RewardList: 9, ClaimExp: 10, ClaimPrestige: 11, CraftMedicine: 12,
  TakeMedicine: 13, UseAnSu: 14, SetTitle: 15, Info: 16, ShopList: 17, ShopBuy: 18 };
// Server ops: `lt` in chunk-QKOR3L2W.js.
const S = { Members: 1, Candidates: 2, Ask: 3, Recommend: 5, Claimed: 8, Rewards: 9,
  AnSuTip: 14, Self: 15, Info: 16, Shop: 17, Bought: 18 };
const FLAG_AUTO = 1, FLAG_ANSU = 2;          // `ft` / `ht`, tested against the Self flags byte
const LEVEL_MIN = 15;                        // `Ust` in main.js, matches text "#等级不到15级"
const TITLE_MAX = 8;                         // `ot`, the SetTitle input's maxLength
const SHOP_KIND = 3;                         // `K`; also mentor.json shop[].type
const PAGE_MAX = 20;                         // the client asks for 10 (`bt`); cap what we honour
const MAX_DISCIPLES = data.maxSlot;          // 3
const ANSU_ID = data.anSu.id;                // 2007 "Lệnh Ân Sư"
const REWARD_STEP = 5;                       // the panel text: rewards every 5 disciple levels
const ASK_MS = 60000;                        // local balance: how long a bái sư/thu đồ ask lives
// Cường Thân Dược (ops 12/13). mentor.json carries no item or buff id for the tonic, so the
// id is a local one from server/data/original-items.json and overridable by the host. The
// prestige the master earns for handing it out is local balance too.
const MEDICINE_ID_DEFAULT = 900003;
const MEDICINE_PRESTIGE = 10;
const T = key => data.text[key] || '';
const day = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);

module.exports = function ({ send, clients, roles, save, stats = () => ({}),
  writeItem = () => {}, grant = () => false, changed = () => {},
  medicineItemId = MEDICINE_ID_DEFAULT, solo = null }) {
  const online = id => [...clients].find(p => p.ready && p.role?.id === id);
  const role = id => roles().find(r => r.id === id);
  const asks = new Map();                    // `${targetId}:${fromId}` -> { kind, until }
  function reader(b) {
    let p = 0;
    const take = n => { if (p + n > b.length) throw Error('mentor length'); const at = p; p += n; return at; };
    return { u8: () => b.readUInt8(take(1)), u16: () => b.readUInt16BE(take(2)),
      i32: () => b.readInt32BE(take(4)),
      str: () => { const n = b.readUInt16BE(take(2)), at = take(n); return b.toString('utf8', at, at + n).normalize('NFC'); },
      end: () => { if (p !== b.length) throw Error('mentor length'); } };
  }
  function st(r) {
    r.mentor ??= {};
    const m = r.mentor;
    m.master ??= 0; m.disciples ??= []; m.prestige ??= 0; m.auto ??= false;
    m.usedAnSu ??= false; m.pending ??= { exp: 0, prestige: 0 };
    // craftDay (master handed one out) and takeDay (disciple took one) are separate, because
    // a role can be both a master and a disciple. Saves from before the split carry one
    // shared `medicineDay`; fold it into both.
    m.craftDay ??= m.medicineDay || ''; m.takeDay ??= m.medicineDay || '';
    m.medicineFrom ??= '';               // the day my sư phụ last handed the tonic out
    delete m.medicineDay;
    m.level ??= r.level || 1;
    return m;
  }
  const notice = (ws, text) => { if (text) send(ws, 112, w => w.u8(1).str(text)); };
  const entry = (master, id) => st(master).disciples.find(d => d.id === id);
  // Type 0 is the disciple view (master + siblings, Leave enabled); type 1 is the master view
  // (my disciples, Kick/SetTitle/CraftMedicine enabled). `isDisciple()` in main.js is `type === 0`.
  const view = r => (st(r).disciples.length ? 1 : 0);
  // Two roles already linked either way may not be linked again the other way round: a pair
  // that is each other's master would draw both sides' rewards.
  const mutual = (a, b) => st(a).master === b.id || st(b).master === a.id;

  // Rewards accrue on the disciple's own level-ups, every REWARD_STEP levels, for both sides.
  // The original per-level table is not in the captured data, so the amounts are local balance.
  function accrue(r) {
    const m = st(r), level = r.level || 1;
    if (!m.master) { m.level = level; return false; }
    const steps = Math.floor(level / REWARD_STEP) - Math.floor(m.level / REWARD_STEP);
    m.level = level;
    if (steps <= 0) return false;
    const exp = steps * 200 * level, prestige = steps * 5;   // local balance
    m.pending.exp += exp; m.pending.prestige += prestige;
    const master = role(m.master), row = master && entry(master, r.id);
    if (row) { row.exp = (row.exp || 0) + exp; row.prestige = (row.prestige || 0) + prestige; }
    return true;
  }

  function self(ws) {
    const m = st(ws.role);
    send(ws, OUT, w => w.u8(S.Self).i32(Math.min(m.prestige, 0x7fffffff))
      .u8((m.auto ? FLAG_AUTO : 0) | (m.usedAnSu ? FLAG_ANSU : 0)));
  }
  function members(ws) {
    const r = ws.role, m = st(r), type = view(r);
    // Disciple view: the master first (master flag) then the master's other disciples.
    const rows = type === 1
      ? m.disciples.map(d => ({ id: d.id, master: false, title: d.title || '' })).filter(d => role(d.id))
      : (() => {
        const master = role(m.master);
        if (!master) return [];
        return [{ id: master.id, master: true, title: '' },
          ...st(master).disciples.filter(d => d.id !== r.id && role(d.id))
            .map(d => ({ id: d.id, master: false, title: d.title || '' }))];
      })();
    send(ws, OUT, w => {
      w.u8(S.Members).u8(type).u8(Math.min(rows.length, 255));
      for (const row of rows.slice(0, 255)) {
        const a = role(row.id);
        w.i32(a.id).u8(row.master ? 1 : 0).str(a.name).u16(a.level || 1).str(row.title).u8(online(a.id) ? 1 : 0);
      }
    });
  }
  // mode 0 lists masters to bái sư, mode 1 lists disciples to thu đồ; the response echoes it.
  function candidates(ws, mode, page, per) {
    const r = ws.role, m = st(r);
    const count = Math.max(1, Math.min(per || 10, PAGE_MAX));
    const all = roles().filter(a => a.id !== r.id && (a.level || 1) >= LEVEL_MIN
      && !mutual(r, a)
      && (mode === 0 ? st(a).disciples.length < MAX_DISCIPLES && a.id !== m.master
        : !st(a).master && !m.disciples.some(d => d.id === a.id)));
    const pages = Math.max(1, Math.ceil(all.length / count));
    const at = Math.max(1, Math.min(page || 1, pages));
    send(ws, OUT, w => {
      w.u8(S.Candidates).u8(mode).i32(pages).i32(at);
      const rows = all.slice((at - 1) * count, at * count);
      w.u8(rows.length);
      for (const a of rows) w.i32(a.id).str(a.name).u16(a.level || 1)
        .u16(st(a).disciples.length).u16(MAX_DISCIPLES).u8(a.party || 0);
      w.f64(m.pending.exp).i32(Math.min(m.pending.prestige, 0x7fffffff));
    });
  }
  function rewards(ws, page) {
    const m = st(ws.role);
    const all = m.disciples.filter(d => role(d.id));
    const pages = Math.max(1, Math.ceil(all.length / 10)), at = Math.max(1, Math.min(page || 1, pages));
    send(ws, OUT, w => {
      w.u8(S.Rewards).u8(pages).u8(at);
      const rows = all.slice((at - 1) * 10, at * 10);
      w.u8(rows.length);
      for (const d of rows) {
        const a = role(d.id);
        w.i32(a.id).str(a.name).u16(a.level || 1).f64(d.exp || 0).f64(d.prestige || 0);
      }
    });
  }
  // kind 0 recommends masters to a master-less player, kind 1 recommends disciples to a master.
  function recommend(ws, kind) {
    const r = ws.role, m = st(r);
    const rows = roles().filter(a => a.id !== r.id && (a.level || 1) >= LEVEL_MIN && !mutual(r, a)
      && (kind === 0 ? st(a).disciples.length < MAX_DISCIPLES : !st(a).master)).slice(0, 5);
    if (!rows.length) return;
    send(ws, OUT, w => {
      w.u8(S.Recommend).u8(kind).u8(rows.length);
      for (const a of rows) w.i32(a.id).u8(a.head || 0).str(a.name).u16(a.level || 1).u8(a.party || 0);
      if (kind === 1) w.u8(m.disciples.length).u8(MAX_DISCIPLES);
    });
  }
  function info(ws, id) {
    const a = role(id);
    if (!a) return;
    const s = stats(a) || {}, worn = (a.inventory?.slots || []).filter(it => it.slot < 100);
    send(ws, OUT, w => {
      w.u8(S.Info).i32(a.id).i32(a.body || 0);
      appearance.write(w, a);
      // Local balance: this server has no original combat-power table. Realm is the captured
      // LOOK_REALM ladder in appearance.cjs.
      w.f64(Math.round((s.atk || 0) * 2 + (s.def || 0) * 2 + (s.hp || 0) / 10));
      w.f64(appearance.realm(a));
      w.u8(Math.min(worn.length, 255));
      for (const it of worn.slice(0, 255)) writeItem(w, it);
      w.u8(0);
    });
  }
  function shop(ws) {
    send(ws, OUT, w => {
      w.u8(S.Shop).u8(SHOP_KIND).u8(data.shop.length);
      for (const row of data.shop) w.i32(row.id).i32(row.item).i32(row.price);
    });
  }
  const result = (ws, ok) => send(ws, OUT, w => w.u8(S.Claimed).u8(ok ? 1 : 0));
  function sync(ws) { self(ws); members(ws); }
  function syncPair(r) {
    for (const id of [r.id, st(r).master, ...st(r).disciples.map(d => d.id)]) {
      const p = id && online(id);
      if (p) sync(p);
    }
  }
  function unlink(masterRole, discipleRole) {
    st(masterRole).disciples = st(masterRole).disciples.filter(d => d.id !== discipleRole.id);
    st(discipleRole).master = 0;
  }

  function handle(ws, id, b) {
    if (!ws.ready || id !== IN) return false;
    const q = reader(b), r = ws.role, m = st(r), op = q.u8();
    if (op === C.List) { q.end(); sync(ws); }
    else if (op === C.Candidates) { const mode = q.u8(), page = q.i32(), per = q.u8(); q.end(); candidates(ws, mode ? 1 : 0, page, per); }
    else if (op === C.Request) {
      const mode = q.u8(), target = q.i32(); q.end();
      const a = role(target), peer = online(target);
      if ((r.level || 1) < LEVEL_MIN) return notice(ws, T('#等级不到15级')), true;
      if (!a || a.id === r.id) return notice(ws, 'Không tìm thấy người chơi.'), true;
      // mode 0: target becomes my master. mode 1: target becomes my disciple.
      const master = mode ? r : a, disciple = mode ? a : r;
      if (st(disciple).master) return notice(ws, 'Người này đã có sư phụ.'), true;
      if (mutual(master, disciple)) return notice(ws, 'Hai người đã là sư đồ của nhau.'), true;
      if (st(master).disciples.length >= MAX_DISCIPLES) return notice(ws, 'Số đồ đệ đã đầy.'), true;
      if ((a.level || 1) < LEVEL_MIN) return notice(ws, T('#等级不到15级')), true;
      // Auto-confirm, and the live bots: they stand in for players but do not speak the sư đồ protocol, so
      // an ask to one would expire unanswered (LOCAL: a bot agrees, as a player with auto-confirm would).
      if (st(a).auto || isBot(a)) {
        if (bind(master, disciple)) notice(ws, `${a.name} đã đồng ý${mode ? ' làm đồ đệ của bạn' : ' nhận bạn làm đồ đệ'}.`);
        return true;
      }
      // Solo play (data/solo-rules.json offlineConsent, LOCAL): an offline character that may be answered for agrees.
      if (!peer && solo?.consent(ws, a)) {
        bind(master, disciple);
        notice(ws, `${a.name} đang ngoại tuyến và đã đồng ý${mode ? ' làm đồ đệ' : ' nhận bạn làm đồ đệ'}.`);
        return true;
      }
      if (!peer) return notice(ws, 'Người chơi không trực tuyến.'), true;
      asks.set(`${a.id}:${r.id}`, { kind: mode ? 0 : 1, until: Date.now() + ASK_MS });
      send(peer, OUT, w => w.u8(S.Ask).u8(mode ? 0 : 1).i32(r.id).str(r.name));
      notice(ws, `Đã gửi lời mời tới ${a.name}, chờ trả lời.`);
    }
    else if (op === C.Answer) {
      const kind = q.u8(), from = q.i32(), accept = q.u8(); q.end();
      const key = `${r.id}:${from}`, ask = asks.get(key);
      asks.delete(key);
      const a = role(from);
      if (!accept || !ask || ask.kind !== kind || ask.until < Date.now() || !a) {
        const p = a && ask && online(a.id);
        if (p && !accept) notice(p, `${r.name} đã từ chối lời mời sư đồ.`);
        return true;
      }
      // kind 0 means `a` asked to take me as a disciple; kind 1 means `a` asked me to be master.
      bind(kind === 0 ? a : r, kind === 0 ? r : a);
    }
    else if (op === C.Leave) {
      q.end();
      const master = role(m.master);
      if (!m.master) return result(ws, false), true;
      // A master whose character was deleted leaves only the dangling id to clear.
      if (!master) { m.master = 0; save(); sync(ws); return result(ws, true), true; }
      unlink(master, r); save(); syncPair(r); sync(ws);
      const p = online(master.id); if (p) sync(p);
      result(ws, true);
    }
    else if (op === C.Kick) {
      const target = q.i32(); q.end();
      const a = role(target);
      if (!entry(r, target)) return result(ws, false), true;
      // A deleted disciple still holds a slot; drop the row.
      if (!a) { m.disciples = m.disciples.filter(d => d.id !== target); save(); sync(ws); return result(ws, true), true; }
      unlink(r, a); save(); sync(ws);
      const p = online(target); if (p) sync(p);
      result(ws, true);
    }
    else if (op === C.AutoConfirm) { const on = q.u8(); q.end(); m.auto = !!on; save(); self(ws); }
    else if (op === C.MasterClaim) {
      const target = q.i32(); q.end();
      const row = entry(r, target);
      if (!row || !((row.exp || 0) + (row.prestige || 0))) return result(ws, false), true;
      if (row.exp) progression.reward(r, row.exp, 0, 'mentor');
      m.prestige += row.prestige || 0;
      row.exp = 0; row.prestige = 0;
      save(); changed(ws); self(ws); result(ws, true);
    }
    else if (op === C.RewardList) { const page = q.u8(); q.end(); rewards(ws, page); }
    else if (op === C.ClaimExp || op === C.ClaimPrestige) {
      q.end();
      const key = op === C.ClaimExp ? 'exp' : 'prestige', amount = m.pending[key] || 0;
      if (!amount) return notice(ws, 'Chưa có thưởng để nhận.'), true;
      m.pending[key] = 0;
      if (op === C.ClaimExp) progression.reward(r, amount, 0, 'mentor'); else m.prestige += amount;
      save(); changed(ws); self(ws);
      candidates(ws, view(r), 1, 10);
    }
    else if (op === C.CraftMedicine) {
      // Master: phát Cường Thân Dược, once a day. Hands the dose to every disciple's bag and
      // keeps one. The item id and the +prestige are local balance (see MEDICINE_ID_DEFAULT).
      q.end();
      const today = day();
      if (!m.disciples.length) return notice(ws, 'Chưa có đồ đệ.'), true;
      if (m.craftDay === today) return notice(ws, 'Hôm nay đã phát Cường Thân Dược.'), true;
      if (!grant(r, medicineItemId, 1)) return notice(ws, 'Túi đồ đã đầy.'), true;
      m.craftDay = today;
      m.prestige += MEDICINE_PRESTIGE;
      for (const d of m.disciples) {
        const a = role(d.id);
        if (a) st(a).medicineFrom = today;
      }
      save(); changed(ws); self(ws);
      notice(ws, T('#师傅每天可发放次强身药剂') || 'Đã phát Cường Thân Dược cho đồ đệ.');
    }
    else if (op === C.TakeMedicine) {
      // Disciple: nhận Cường Thân Dược, once a day, after the sư phụ has handed it out.
      q.end();
      const today = day();
      if (!m.master) return notice(ws, 'Chưa có sư phụ.'), true;
      if (m.takeDay === today) return notice(ws, 'Hôm nay đã nhận Cường Thân Dược.'), true;
      // Solo play: a sư phụ who cannot be online (stand-in, own character, or while alone) hands it out.
      if (m.medicineFrom !== today && !solo?.consent(ws, role(m.master)))
        return notice(ws, 'Sư phụ chưa phát Cường Thân Dược hôm nay.'), true;
      if (!grant(r, medicineItemId, 1)) return notice(ws, 'Túi đồ đã đầy.'), true;
      m.takeDay = today;
      save(); changed(ws); self(ws);
      notice(ws, T('#徒弟每天可领取次强身药剂') || 'Đã nhận Cường Thân Dược từ sư phụ.');
    }
    else if (op === C.UseAnSu) {
      q.end();
      const slot = (r.inventory?.slots || []).find(it => it.slot >= 100 && it.id === ANSU_ID && it.count > 0);
      if (!slot) return notice(ws, T('#很抱歉，您的') + T('#恩师令') + T('#不足')), true;
      slot.count--;
      r.inventory.slots = r.inventory.slots.filter(it => it.count > 0);
      // drugValue of item 2007 in the original catalog: 50,000,000 exp.
      const def = require('./inventory.cjs').itemDefinitions.find(d => d.id === ANSU_ID);
      progression.reward(r, progression.pillExp(def?.drugValue || 0, r.level), 0, 'pill');
      m.usedAnSu = true;
      save(); changed(ws); self(ws);
      notice(ws, T('#使用恩师令，可获得巨额经验，出师更迅速。'));
    }
    else if (op === C.SetTitle) {
      const target = q.i32(), title = q.str(); q.end();
      const row = entry(r, target);
      if (!row) return result(ws, false), true;
      row.title = [...title.trim()].slice(0, TITLE_MAX).join('');
      save(); sync(ws);
      const p = online(target); if (p) sync(p);
    }
    else if (op === C.Info) { const target = q.i32(); q.end(); info(ws, target); }
    else if (op === C.ShopList) { q.u8(); q.end(); shop(ws); }
    else if (op === C.ShopBuy) {
      const rowId = q.i32(), count = q.u16(); q.end();
      const row = data.shop.find(s => s.id === rowId);
      if (!row || count < 1 || count > 999) return notice(ws, 'Đạo cụ không hợp lệ.'), true;
      const total = row.price * count;
      if (m.prestige < total) return notice(ws, T('#很抱歉，您的') + T('#师徒声望') + T('#不足')), true;
      if (!grant(r, row.item, count)) return notice(ws, 'Túi đồ đã đầy.'), true;
      m.prestige -= total;
      save(); changed(ws); self(ws);
      send(ws, OUT, w => w.u8(S.Bought));
    }
    else return false;
    return true;
  }

  function bind(masterRole, discipleRole) {
    if (st(discipleRole).master || st(masterRole).disciples.length >= MAX_DISCIPLES) return false;
    if (masterRole.id === discipleRole.id || mutual(masterRole, discipleRole)) return false;
    st(masterRole).disciples.push({ id: discipleRole.id, title: '', exp: 0, prestige: 0 });
    st(discipleRole).master = masterRole.id;
    st(discipleRole).level = discipleRole.level || 1;
    save();
    for (const a of [masterRole, discipleRole]) { const p = online(a.id); if (p) sync(p); }
    return true;
  }

  return {
    handle, bind, state: st,
    medicine: { id: medicineItemId, prestige: MEDICINE_PRESTIGE },
    login(ws) {
      const m = st(ws.role);
      // Drop links to characters that no longer exist, so a deleted master or disciple does not
      // block bái sư or hold a disciple slot forever.
      const live = m.disciples.filter(d => role(d.id));
      if ((m.master && !role(m.master)) || live.length !== m.disciples.length) {
        if (m.master && !role(m.master)) m.master = 0;
        m.disciples = live; save();
      }
      // Solo play: with nobody else in the save, the stand-in master is what the candidate list offers.
      solo?.standIns(ws);
      if (accrue(ws.role)) save();
      sync(ws);
      if ((ws.role.level || 1) >= LEVEL_MIN) {
        if (!m.master && !m.disciples.length) recommend(ws, 0);
        else if (m.disciples.length && m.disciples.length < MAX_DISCIPLES) recommend(ws, 1);
      }
      // Nudge the Ân Sư Lệnh prompt when one is sitting in the bag unused.
      if (!m.usedAnSu && (ws.role.inventory?.slots || []).some(it => it.slot >= 100 && it.id === ANSU_ID && it.count > 0))
        send(ws, OUT, w => w.u8(S.AnSuTip));
    },
    tick(ws) {
      if (Date.now() - (ws.mentorTick || 0) < 2000) return;
      ws.mentorTick = Date.now();
      if (accrue(ws.role)) { save(); self(ws); }
    },
    logout(ws) { syncPair(ws.role); },
  };
};
module.exports.constants = { LEVEL_MIN, MAX_DISCIPLES, ANSU_ID, REWARD_STEP, TITLE_MAX,
  SHOP_KIND, MEDICINE_ID_DEFAULT, MEDICINE_PRESTIGE };

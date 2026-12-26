// Trợ Chiến (the client's auto-assist window), C 50611–50699 / S 50612–50698. The wire layouts are in
// docs/PROTOCOL-TRO-CHIEN.md (read out of client build 7c1bebf98598: chunk-5CCUKVRP readers, main.js
// `trochien` plugin). The client drives nothing while a mode runs: the server moves and fights for the
// character through the treo-máy channel it already obeys (auto.cjs: S1131 on/off, S1134 target,
// S1135 walk) and through scene transfers.
//
// What runs here:
//   Train quái     walk to the chosen spots and treo máy there, switching spot when it runs dry
//   Nhật Trình     the daily route: Thu Lộc, then Train quái (the dungeon, escort and loop-quest
//                  steps are skipped until those systems exist on this server)
//   Thu Lộc        claim the free gifts (daily check-in, check-in and login milestones, online box)
//   Hành Trang     while a mode runs and the bag is nearly full, sell low-quality equipment
//   Ân Oán         keep the book of players who killed the character, with the HUD alert
//   Tổng quát      server-side general flags: Bế Quan auto-claim (×2 with a Bùa Bế Quan), copper repair
//   Chiến báo      the session report shown when a mode stops
// Modes whose base system this server does not have (Phó bản auto-clear, Vận tiêu, Truy kích, Săn lùng,
// Nhiệm vụ vòng, Sát Trận) answer with a disabled panel and a notice instead of leaving the client waiting.
//
// LOCAL rules (no original table): the session runs while the player is online; reaching a spot on
// another map is a scene transfer, then a walk; repairs cost REPAIR_COPPER per missing durability point;
// Hành Trang sells in place at the shop's half price; Trợ Chiến is free (S50626 isFree, S50664 on=0).

const MODE = { NONE: 0, PHO_BAN: 1, TRAIN: 2, VAN_TIEU: 3, TRUY_KICH: 4, SAN_LUNG: 5, NHAT_TRINH: 7,
  NHIEM_VU: 8, AN_OAN: 9, HANH_TRANG: 10, HO_PHAP: 11, SAT_TRAN: 12 };
const MODE_NAME = { 1: 'Phó bản', 2: 'Train quái', 3: 'Vận tiêu', 4: 'Truy kích', 5: 'Săn lùng', 7: 'Nhật Trình',
  8: 'Nhiệm vụ vòng', 12: 'Sát Trận' };
const C = { PhoBanOpen: 50611, PhoBanStart: 50613, Stop: 50615, TrainOpen: 50617, TrainStart: 50619,
  VanTieuOpen: 50621, VanTieuStart: 50623, Save: 50625, SettingGet: 50627, TrainMark: 50629,
  TruyKichOpen: 50633, TruyKichStart: 50635, TruyKichTarget: 50637, SanLungOpen: 50639, SanLungStart: 50641,
  ReportGet: 50643, ThuLocClaim: 50647, NhatTrinhOpen: 50649, NhatTrinhStart: 50651, SatTranOpen: 50655,
  SatTranStart: 50657, SatTranName: 50659, SatTranConfirm: 50661, GoiOpen: 50663, GoiMua: 50665,
  NhiemVuOpen: 50685, NhiemVuStart: 50687, AnOanOpen: 50689, AnOanAction: 50691, HanhTrangOpen: 50693,
  HanhTrangKeep: 50695, HoPhapOpen: 50697, HoPhapClaim: 50699 };
const S = { PhoBan: 50612, Status: 50614, Train: 50618, VanTieu: 50622, Setting: 50626, TruyKich: 50634,
  SanLung: 50640, Report: 50644, ThuLoc: 50648, NhatTrinh: 50650, SatTran: 50656, Goi: 50664, NhiemVu: 50686,
  AnOan: 50690, Alert: 50692, HanhTrang: 50694, HoPhap: 50698 };
// Fixed body sizes for codec.validate(); the variable ones are checked by `parse` below.
const SIZES = { 50611: 0, 50615: 0, 50617: 4, 50621: 0, 50623: 12, 50627: 0, 50633: 0, 50639: 0, 50641: 4,
  50643: 0, 50647: 0, 50649: 0, 50651: 4, 50655: 0, 50661: 0, 50663: 0, 50665: 9, 50685: 0, 50687: 4,
  50689: 0, 50691: 5, 50693: 0, 50695: 5, 50697: 0, 50699: 1 };

// General flags (Save key 0) acted on by the server.
const FLAG = { AUTO_BIGUAN: 1 << 11, BIGUAN_DOUBLE: 1 << 12, AUTO_REPAIR: 1 << 23 };
const repairPct = (flags) => ((flags >>> 24) & 127) || 20;
const THU_LOC_AUTO = 256;
const NT = { THU_LOC: 1, PHO_BAN: 2, VAN_TIEU: 4, NHIEM_VU: 8, TRAIN: 16 };
const NT_STEPS = [[NT.THU_LOC, 'Thu Lộc'], [NT.PHO_BAN, 'Phó bản'], [NT.VAN_TIEU, 'Vận tiêu'],
  [NT.NHIEM_VU, 'Nhiệm vụ vòng'], [NT.TRAIN, 'Train quái']];
const STEP = { WAIT: 0, RUN: 1, DONE: 2, SKIP: 3, OFF: 4 };

const MAX_SELECT = 5;
const OUTGROWN = 10;             // LOCAL: a saved spot this many levels below the role is no longer offered
const SWITCH_SECONDS = 30;       // LOCAL: no monster in reach for this long moves on to the next spot
const ARRIVE_RANGE = 4;          // tiles from the spot that count as "there"
const WALK_MS = 30000;           // LOCAL: a walk that has not arrived by then fights where it stands
const SCENE_MS = 20000;          // waiting for the client to finish loading a transferred scene
const REPAIR_COPPER = 2;         // LOCAL: copper per missing durability point
const HOUSEKEEP_MS = 60000;      // Bế Quan / repair / Thu Lộc checks
const BAG_CHECK_MS = 15000;      // Hành Trang check while a mode runs
const BOOK_MAX = 30, BOOKMARK_MAX = 10;
const EQUIP_KIND = 2;
// A piece's own colour (a rolled drop) counts, not only the catalog's.
const qualityOf = (it) => require('./inventory.cjs').qualityOf(it);
const ledger = require('../monitoring/economy.cjs');
const { salePriceOf } = require('./item-rules.cjs');

module.exports = function troChien({ send, save, notice, auto, transfer, dead = () => false,
  spots, isBoss = () => false, scenes, open = () => true, suggest = () => null, levelWait = () => null,
  inventory, defs, biguan, welfare, onChange = () => {}, busy = () => false, now = Date.now }) {
  const sceneMeta = new Map(scenes.map((s) => [s.id, s]));

  function state(r) {
    r.troChien ||= {};
    const t = r.troChien;
    t.flags ??= 0; t.buffs ??= []; t.display ??= 0; t.baoVat ??= 1; t.pair ??= 0; t.intro ??= 0;
    t.train ||= { selected: [], bookmarks: [] };
    t.thuLoc ??= 63; t.nhatTrinh ??= 31; t.nhiemVu ??= 0; t.sanLung ??= 0; t.anOan ??= 8;
    t.hanhTrang ??= 0; t.keep ||= []; t.book ||= []; t.extra ||= {};
    return t;
  }

  // --- wire writers -------------------------------------------------------------------------------
  function writeStatus(w, ws) {
    const s = ws.tc;
    w.u8(s ? 1 : 0).u8(s ? s.mode : 0).u8(0).i32(0).str(s ? s.text : '')
      .i16(s ? Math.min(s.done, 32767) : 0).i16(s ? Math.min(s.planned, 32767) : 0);
  }
  const status = (ws) => send(ws, S.Status, (w) => writeStatus(w, ws));
  function setting(ws) {
    const t = state(ws.role);
    send(ws, S.Setting, (w) => {
      w.i32(t.flags | 0).u8(t.buffs.length);
      for (const id of t.buffs) w.i32(id);
      w.i32(t.display | 0).i32(t.baoVat | 0).i32(t.pair | 0)
        .u8(0).str('')
        .u8(1).str('').str('Trợ Chiến miễn phí trên máy chủ này.')
        .u8(t.intro ? 0 : 1);
    });
  }
  const goi = (ws, message = '', ok = 1) => send(ws, S.Goi, (w) =>
    w.u8(0).u8(0).i32(0).i32(0).i32(0).i32(0).u8(0).u8(0).str(message).u8(ok));
  const hoPhap = (ws) => send(ws, S.HoPhap, (w) =>
    w.u8(0).u8(0).str('').i32(0).i32(0).i32(0).i32(0).i32(0).u8(0).u8(0).u8(0).i32(0).i32(0).str('').i32(0));

  // Spot catalog for the Train panel: every field monster kind per open map, the densest point kept so a
  // pick without coordinates has somewhere to go. Built once; per-role filtering happens in `trainLists`.
  let catalog = null;
  function buildCatalog() {
    const maps = [], list = [];
    for (const s of scenes) {
      if (s.isFuben) continue;
      const kinds = new Map();
      for (const m of spots(s.id)) {
        if (!(m.exp > 0) || isBoss(m)) continue;
        const k = kinds.get(m.cfgId) || { sceneID: s.id, monsterID: m.cfgId, monsterName: m.name, level: m.level, points: [] };
        k.points.push({ x: m.x, y: m.y });
        kinds.set(m.cfgId, k);
      }
      if (!kinds.size) continue;
      maps.push({ sceneID: s.id, name: s.name || String(s.id), levelLimit: s.levelLimit || 0 });
      for (const k of kinds.values()) {
        const near = (p) => k.points.filter((o) => Math.max(Math.abs(o.x - p.x), Math.abs(o.y - p.y)) <= 10).length;
        k.center = k.points.map((p) => ({ p, n: near(p) })).sort((a, b) => b.n - a.n)[0].p;
        k.count = k.points.length;
        list.push(k);
      }
    }
    return { maps, list };
  }
  function trainLists(r) {
    catalog ||= buildCatalog();
    const level = r.level || 1, hint = suggest(r);
    const maps = catalog.maps.filter((m) => open(m.sceneID, level));
    const ids = new Set(maps.map((m) => m.sceneID));
    const list = catalog.list.filter((k) => ids.has(k.sceneID) && k.level <= level + 10)
      .map((k) => ({ ...k, isSuggested: !!hint && hint.sceneId === k.sceneID && hint.monsterId === k.monsterID }));
    let h = 2166136261;
    for (const k of list) h = Math.imul(h ^ (k.sceneID * 31 + k.monsterID + (k.isSuggested ? 7 : 0)), 16777619);
    h = Math.imul(h ^ maps.length, 16777619) | 0;
    return { maps, list, hash: h || 1 };
  }
  // A saved pick outlives the level it was made at, and the client's self-play starts from the saved
  // picks before the suggestion. Picks whose monster fell more than OUTGROWN levels below the role are
  // left out of what the panel offers; an explicit TrainStart with points is still honoured as sent.
  function current(r, picks) {
    catalog ||= buildCatalog();
    const level = r.level || 1;
    return picks.filter((p) => {
      const k = catalog.list.find((k) => k.sceneID === p.sceneID && k.monsterID === p.monsterID);
      return !k || k.level >= level - OUTGROWN;
    });
  }
  function train(ws, hash = 0) {
    const r = ws.role, t = state(r), l = trainLists(r), selected = current(r, t.train.selected);
    send(ws, S.Train, (w) => {
      w.u8(1).i32(0).u8(MAX_SELECT).i16(SWITCH_SECONDS).u8(selected.length);
      for (const p of selected) w.i32(p.sceneID).i32(p.monsterID).i16(p.x).i16(p.y);
      w.i32(l.hash);
      if (hash !== l.hash) {
        w.u8(1).u16(l.maps.length);
        for (const m of l.maps) w.i32(m.sceneID).str(m.name).i16(m.levelLimit);
        w.u16(l.list.length);
        for (const k of l.list) w.i32(k.sceneID).i32(k.monsterID).str(k.monsterName).i16(k.level).i16(Math.min(k.count, 32767)).u8(k.isSuggested ? 1 : 0);
      } else w.u8(0);
      w.u8(t.train.bookmarks.length);
      for (const b of t.train.bookmarks) w.i32(b.sceneID).i16(b.x).i16(b.y).str(b.mapName);
      writeStatus(w, ws);
    });
  }
  function thuLocSources(w, ws) {
    const list = welfare.claimable ? welfare.claimable(ws) : [];
    w.u8(list.length);
    for (const s of list) w.i32(s.flag).str(s.name).u8(s.ready ? 1 : 3).str(s.detail || '');
  }
  function nhatTrinh(ws) {
    const t = state(ws.role), s = ws.tc?.mode === MODE.NHAT_TRINH ? ws.tc : null;
    send(ws, S.NhatTrinh, (w) => {
      w.u8(1).i32(t.nhatTrinh).u8(NT_STEPS.length);
      for (const [flag, name] of NT_STEPS) {
        const supported = flag === NT.THU_LOC || flag === NT.TRAIN;
        const st = !(t.nhatTrinh & flag) ? STEP.OFF : !supported ? STEP.SKIP : s ? (s.steps?.[flag] ?? STEP.WAIT) : STEP.WAIT;
        w.i32(flag).str(name).u8(st).str(supported ? '' : 'Máy chủ chưa mở, bỏ qua');
      }
      w.i32(0).i32(0).u8(0).u8(0).i32(t.thuLoc);
      thuLocSources(w, ws);
      writeStatus(w, ws);
    });
  }
  function hanhTrang(ws) {
    const r = ws.role, t = state(r), slots = r.inventory?.slots || [];
    const bag = slots.filter((it) => it.slot >= 100), size = (r.inventory?.pages || 1) * 30;
    const sell = sellable(r), equips = bag.filter((it) => defs.get(it.id)?.kind === EQUIP_KIND);
    send(ws, S.HanhTrang, (w) => {
      w.u8(1).i32(t.hanhTrang).i16(Math.max(0, size - bag.length)).i16(size).u8(Math.min(sell.length, 255));
      for (const it of sell.slice(0, 255)) { const d = defs.get(it.id); w.i32(it.id).str(d.name || '').u8(qualityOf(it) || 1).i32(it.count).i32(Math.floor(salePriceOf(d) * it.count * 0.5)); }
      const keep = t.keep.slice(0, 255);
      w.u8(keep.length);
      for (const id of keep) { const d = defs.get(id) || {}; w.i32(id).str(d.name || '').u8(d.quality || 1); }
      const eq = equips.slice(0, 255);
      w.u8(eq.length);
      for (const it of eq) { const d = defs.get(it.id); w.i32(it.id).str(d.name || '').u8(qualityOf(it) || 1); }
    });
  }
  function anOan(ws) {
    const t = state(ws.role);
    send(ws, S.AnOan, (w) => {
      w.u8(1).i32(t.anOan).u8(BOOK_MAX).u8(t.book.length);
      for (const e of t.book) w.i32(e.roleID).str(e.name).i32(e.killedMe).i32(e.revenge).str(e.lastTime).str(e.mapName)
        .u8(e.online ? 1 : 0).i16(e.level || 0).u8(0);
    });
  }
  // Panels of modes this server cannot run: the client's own disabled state (isEnabled 0).
  const closed = {
    [C.PhoBanOpen]: (ws) => send(ws, S.PhoBan, (w) => { w.u8(0).u8(0).u8(0).u8(0).u16(0); writeStatus(w, ws); }),
    [C.VanTieuOpen]: (ws) => send(ws, S.VanTieu, (w) => { w.u8(0).u8(0).str('Máy chủ chưa mở Vận tiêu.').i16(0).i32(0).i32(0).i32(0).i32(0).i32(0).i32(0).u8(0); writeStatus(w, ws); }),
    [C.TruyKichOpen]: (ws) => send(ws, S.TruyKich, (w) => { w.u8(0).u8(0).u8(0).u8(0).u8(0).u8(0); writeStatus(w, ws); }),
    [C.SanLungOpen]: (ws) => send(ws, S.SanLung, (w) => { w.u8(0).i32(state(ws.role).sanLung); for (let i = 0; i < 5; i++) w.str('Chưa mở').i16(0); writeStatus(w, ws); }),
    [C.NhiemVuOpen]: (ws) => send(ws, S.NhiemVu, (w) => { w.u8(0).i32(state(ws.role).nhiemVu).u8(0).i16(0); writeStatus(w, ws); }),
    [C.SatTranOpen]: (ws) => send(ws, S.SatTran, (w) => {
      w.u8(0).u8(0).i32(0).i16(0).i16(0).str('').u8(0).str('Máy chủ chưa mở Sát Trận.').u8(0).u8(0)
        .i32(0).i32(0).i32(0).i16(0).i16(0).i32(0).i16(0).u8(0).u8(0).u8(255).str('').i16(0);
      writeStatus(w, ws);
    }),
  };
  const CLOSED_START = { [C.PhoBanStart]: MODE.PHO_BAN, [C.VanTieuStart]: MODE.VAN_TIEU, [C.TruyKichStart]: MODE.TRUY_KICH,
    [C.SanLungStart]: MODE.SAN_LUNG, [C.NhiemVuStart]: MODE.NHIEM_VU, [C.SatTranStart]: MODE.SAT_TRAN };

  // --- session ------------------------------------------------------------------------------------
  function begin(ws, mode, extra = {}) {
    if (ws.tc) end(ws, 'Đổi chế độ', false);
    const r = ws.role, t = now();
    ws.tc = { mode, text: MODE_NAME[mode] || '', done: 0, planned: 0, start: t, next: 0, house: 0, bag: t + BAG_CHECK_MS,
      exp: 0, copper: r.copper || 0, sold: 0, soldCopper: 0, kills: 0, elite: 0, boss: 0, pk: 0, deaths: 0, items: new Map(),
      repairs: 0, repairCost: 0, repairPoor: 0, ...extra };
    status(ws);
  }
  function end(ws, reason, report = true) {
    const s = ws.tc;
    if (!s) return;
    if (s.mode === MODE.TRAIN || s.mode === MODE.NHAT_TRINH) auto.stop(ws);
    ws.tc = null;
    const r = ws.role;
    state(r).report = { mode: s.mode, name: MODE_NAME[s.mode] || 'Trợ Chiến', startText: new Date(s.start).toLocaleTimeString('vi-VN'),
      duration: Math.floor((now() - s.start) / 1000), exp: s.exp, copper: Math.max(0, (r.copper || 0) - s.copper + 0), sold: s.sold,
      soldCopper: s.soldCopper, kills: s.kills, elite: s.elite, boss: s.boss, pk: s.pk, deaths: s.deaths, runs: s.done,
      reason, items: [...s.items.values()].slice(0, 50), repairs: s.repairs, repairCost: s.repairCost, repairPoor: s.repairPoor };
    save();
    status(ws);
    if (report) sendReport(ws, true);
  }
  function sendReport(ws, isNew) {
    const p = state(ws.role).report;
    send(ws, S.Report, (w) => {
      if (!p) { w.u8(0); return; }
      w.u8(1).u8(isNew ? 1 : 0).u8(p.mode).str(p.name).str(p.startText).i32(p.duration).f64(p.exp).i32(Math.min(p.copper, 2 ** 31 - 1))
        .i32(Math.min(p.soldCopper, 2 ** 31 - 1)).i32(p.kills).i32(p.elite).i32(p.boss).i32(p.pk).i32(p.deaths).i16(Math.min(p.runs, 32767))
        .str(p.reason).u8(p.items.length);
      for (const it of p.items) w.i32(it.id).str(it.name).u8(it.quality).i32(it.count);
      w.i32(0).i16(0).i32(p.sold).i32(p.repairs).i32(Math.min(p.repairCost, 2 ** 31 - 1)).i32(p.repairPoor);
    });
  }

  // Train points: coordinates of 0 mean "where that monster is densest".
  function resolvePoint(p) {
    if (p.x > 0 && p.y > 0) return p;
    catalog ||= buildCatalog();
    const k = catalog.list.find((k) => k.sceneID === p.sceneID && k.monsterID === p.monsterID);
    return k ? { ...p, x: k.center.x, y: k.center.y } : null;
  }
  function startTrain(ws, points, mode = MODE.TRAIN, extra = {}) {
    const r = ws.role, level = r.level || 1;
    const list = points.map(resolvePoint).filter((p) => p && sceneMeta.has(p.sceneID) && open(p.sceneID, level));
    if (!list.length) { notice(ws, 'Chưa có bãi Train hợp lệ: hãy chọn bãi quái ở bản đồ đã mở.'); status(ws); return false; }
    begin(ws, mode, { points: list, idx: 0, phase: 'go', until: 0, idle: 0, ...extra });
    ws.tc.text = 'Đi tới bãi Train';
    status(ws);
    return true;
  }
  function trainTick(ws, t) {
    const s = ws.tc, r = ws.role, p = s.points[s.idx % s.points.length];
    const map = sceneMeta.get(p.sceneID)?.name || p.sceneID;
    if (dead(ws)) { s.phase = 'dead'; s.fighting = false; return; }
    if (s.phase === 'dead') { s.phase = 'go'; }
    if (s.phase === 'go') {
      s.arrived = false;
      if (r.scene !== p.sceneID) {
        if (!transfer(ws, p.sceneID)) { s.text = 'Chưa thể tới ' + map + ', thử lại sau'; status(ws); s.next = t + 5000; return; }
        s.phase = 'load'; s.until = t + SCENE_MS; s.text = 'Tới ' + map; status(ws); return;
      }
      s.phase = 'load'; s.until = t;
    }
    if (s.phase === 'load') {
      // The transfer has already set the scene: a different one now means the character walked off.
      if (r.scene !== p.sceneID) { if (s.arrived) { end(ws, 'Đã rời bãi Train'); return; } if (t > s.until) s.phase = 'go'; return; }
      s.arrived = true;
      if (!ws.ready) return;
      if (Math.max(Math.abs(r.x - p.x), Math.abs(r.y - p.y)) > ARRIVE_RANGE) {
        send(ws, 1135, (w) => w.i16(p.x).i16(p.y));
        s.phase = 'walk'; s.until = t + WALK_MS; s.text = 'Đi tới bãi ở ' + map; status(ws); return;
      }
      s.phase = 'fight';
    }
    if (s.phase === 'walk') {
      // Left the spot's map on the way there (Tự chơi went back to a quest, or the player walked off):
      // end the mode instead of pulling the character back.
      if (r.scene !== p.sceneID) { end(ws, 'Đã rời bãi Train'); return; }
      if (Math.max(Math.abs(r.x - p.x), Math.abs(r.y - p.y)) > ARRIVE_RANGE && t < s.until) return;
      s.phase = 'fight';
    }
    if (s.phase === 'fight') {
      if (!ws.auto) {
        if (s.fighting) {
          // Treo máy went off with the character alive on the spot's map: the player turned it off.
          if (r.scene === p.sceneID && !dead(ws)) { end(ws, 'Đã tắt treo máy'); return; }
          // Off the spot's map while alive, and not for a death or a potion run (both handled above):
          // the player, or the client's Tự chơi going to a quest NPC, took the character elsewhere.
          // Pulling it back would undo every such trip, so the mode ends instead.
          if (!dead(ws)) { end(ws, 'Đã rời bãi Train'); return; }
          s.fighting = false; s.phase = 'go'; return;
        }
        auto.handle(ws, 1121, Buffer.from([1]));
        if (!ws.auto) { s.next = t + 3000; return; }
        s.fighting = true; s.idle = t; s.done++;
        s.text = 'Train quái ở ' + map; status(ws);
      }
      ws.auto.deadline = t + 3600000;       // the mode, not afkTime, decides when to stop
      if (ws.auto.target) s.idle = t;
      else if (s.points.length > 1 && t - s.idle >= SWITCH_SECONDS * 1000) {
        auto.stop(ws); s.fighting = false; s.idx++; s.phase = 'go'; s.text = 'Đổi bãi Train'; status(ws);
      }
    }
  }
  function nhatTrinhTick(ws, t) {
    const s = ws.tc, flags = state(ws.role).nhatTrinh;
    if (s.stepFlag === NT.TRAIN) return trainTick(ws, t);
    for (const [flag] of NT_STEPS) {
      if (s.steps[flag] !== undefined) continue;
      if (!(flags & flag)) { s.steps[flag] = STEP.OFF; continue; }
      if (flag === NT.THU_LOC) {
        s.steps[flag] = STEP.RUN; s.text = 'Nhật Trình: Thu Lộc'; status(ws);
        claimThuLoc(ws, false); s.steps[flag] = STEP.DONE; s.done++; return;
      }
      if (flag === NT.TRAIN) {
        const hint = suggest(ws.role);
        const saved = current(ws.role, state(ws.role).train.selected);
        const picked = saved.length ? saved
          : hint ? [{ sceneID: hint.sceneId, monsterID: hint.monsterId, x: hint.x, y: hint.y }] : [];
        const list = picked.map(resolvePoint).filter((p) => p && open(p.sceneID, ws.role.level || 1));
        if (!list.length) { s.steps[flag] = STEP.SKIP; continue; }
        Object.assign(s, { points: list, idx: 0, phase: 'go', stepFlag: flag });
        s.steps[flag] = STEP.RUN; s.text = 'Nhật Trình: Train quái'; status(ws); return;
      }
      s.steps[flag] = STEP.SKIP;
    }
    end(ws, 'Hoàn thành Nhật Trình');
  }

  // --- housekeeping ---------------------------------------------------------------------------------
  function claimThuLoc(ws, manual) {
    const got = welfare.autoClaim ? welfare.autoClaim(ws, state(ws.role).thuLoc & 63, { manual: !!manual }) : [];
    send(ws, S.ThuLoc, (w) => {
      w.u8(manual ? 1 : 0).i32(state(ws.role).thuLoc).u8(Math.min(got.length, 255));
      for (const g of got.slice(0, 255)) { const d = defs.get(g.id) || {}; w.str(g.source).i32(g.id).str(d.name || '').u8(d.quality || 1).i32(g.count); }
      thuLocSources(w, ws);
    });
    if (manual && !got.length) notice(ws, 'Thu Lộc: chưa có quà nào để nhận.');
    return got;
  }
  function sellable(r) {
    const t = state(r), flags = t.hanhTrang, maxQ = (flags >>> 8) & 255 || 1;
    return (r.inventory?.slots || []).filter((it) => {
      const d = defs.get(it.id);
      // Item quality: 0/1 trắng, 2 lam, 3 lục, 4 tím (the client colour table); "bán tới phẩm" sells up to that value.
      return it.slot >= 100 && d && d.kind === EQUIP_KIND && (qualityOf(it) || 0) <= maxQ && !t.keep.includes(it.id)
        && ((d.flags ?? (d.salePrice ? 3 : 0)) & 1) && !it.locked;
    });
  }
  function sellLow(ws) {
    const r = ws.role, t = state(r), flags = t.hanhTrang;
    if (!(flags & 1)) return;
    const size = (r.inventory?.pages || 1) * 30, used = (r.inventory?.slots || []).filter((it) => it.slot >= 100).length;
    const threshold = (flags >>> 16) & 255 || 5;
    if (size - used > threshold) return;
    const list = sellable(r);
    if (!list.length) return;
    let copper = 0;
    for (const it of list) copper += Math.floor(salePriceOf(defs.get(it.id)) * it.count * 0.5);
    if (!Number.isSafeInteger((r.copper || 0) + copper)) return;
    const gone = new Set(list);
    r.inventory.slots = r.inventory.slots.filter((it) => !gone.has(it));
    r.copper = (r.copper || 0) + copper;
    ledger.source(r, 'npcSell', copper);
    if (ws.tc) { ws.tc.sold += list.length; ws.tc.soldCopper += copper; ws.tc.copper += copper; }
    save(); onChange(ws);
    notice(ws, `Hành Trang: đã bán ${list.length} trang bị phẩm thấp, nhận ${copper} đồng.`);
  }
  function repair(ws) {
    const r = ws.role, pct = repairPct(state(r).flags);
    const worn = (r.inventory?.slots || []).filter((it) => it.slot < 100 && it.durMax > 0 && it.dur * 100 < it.durMax * pct);
    if (!worn.length) return;
    let fixed = 0, cost = 0;
    for (const it of worn) {
      const price = (it.durMax - it.dur) * REPAIR_COPPER;
      if ((r.copper || 0) < price) { if (ws.tc) ws.tc.repairPoor++; continue; }
      r.copper -= price; cost += price; it.dur = it.durMax; fixed++;
    }
    if (!fixed) return;
    ledger.sink(r, 'repair', cost);
    if (ws.tc) { ws.tc.repairs += fixed; ws.tc.repairCost += cost; ws.tc.copper -= cost; }
    save(); onChange(ws, true);
    notice(ws, `Trợ Chiến: đã sửa ${fixed} trang bị, tốn ${cost} đồng.`);
  }
  function housekeep(ws) {
    const r = ws.role, t = state(r);
    if (t.flags & FLAG.AUTO_BIGUAN && biguan && biguan.full(r)) {
      const double = t.flags & FLAG.BIGUAN_DOUBLE && biguan.hasDouble(r);
      biguan.handle(ws, 744, Buffer.from([double ? 2 : 1]));
    }
    if (t.flags & FLAG.AUTO_REPAIR) repair(ws);
    if (t.thuLoc & THU_LOC_AUTO && welfare.autoClaim) {
      const got = welfare.claimable(ws).some((s) => s.ready && t.thuLoc & s.flag);
      if (got) claimThuLoc(ws, false);
    }
  }

  // --- inbound --------------------------------------------------------------------------------------
  function reader(b) {
    let p = 0;
    const need = (n) => { if (p + n > b.length) throw Error('trochien packet length'); const at = p; p += n; return at; };
    return { u8: () => b[need(1)], i16: () => b.readInt16BE(need(2)), i32: () => b.readInt32BE(need(4)),
      str: () => { const n = b.readUInt16BE(need(2)); return b.toString('utf8', need(n), p); },
      done: () => { if (p !== b.length) throw Error('trochien packet length'); } };
  }
  function readPoints(x) {
    const n = x.u8(), out = [];
    if (n > 20) throw Error('trochien points');
    for (let i = 0; i < n; i++) out.push({ sceneID: x.i32(), monsterID: x.i32(), x: x.i16(), y: x.i16() });
    return out;
  }
  function saveKey(ws, b) {
    const x = reader(b), key = x.u8(), t = state(ws.role);
    switch (key) {
      case 0: { t.flags = x.i32(); const n = x.u8(); if (n > 16) throw Error('trochien buffs'); t.buffs = []; for (let i = 0; i < n; i++) t.buffs.push(x.i32()); break; }
      case 1: { const v = { flower: x.u8(), accept: x.u8() }; const n = x.u8(); v.ids = []; for (let i = 0; i < n; i++) v.ids.push(x.i32()); v.muc = x.u8(); t.extra.phoBan = v; break; }
      case 2: t.train.selected = readPoints(x).slice(0, MAX_SELECT); break;
      case 3: t.extra.vanTieu = [x.i32(), x.i32(), x.i32()]; break;
      case 4: { const v = { priority: x.u8(), windows: [] }; const n = x.u8(); for (let i = 0; i < n; i++) v.windows.push([x.i16(), x.i16()]); t.extra.truyKich = v; break; }
      case 5: t.sanLung = x.i32(); break;
      case 6: t.display = x.i32(); break;
      case 7: t.thuLoc = x.i32(); break;
      case 8: t.nhatTrinh = x.i32(); break;
      case 9: t.nhiemVu = x.i32(); break;
      case 10: t.anOan = x.i32(); break;
      case 11: t.hanhTrang = x.i32(); break;
      case 12: t.pair = x.i32(); break;
      case 13: t.baoVat = x.i32(); break;
      case 14: t.extra.satTran = { flags: x.i32(), radius: x.i16(), leader: x.str().slice(0, 32) }; break;
      case 15: t.intro = x.i32(); break;
      case 16: t.extra.launcher = x.i32(); break;
      default: throw Error('trochien save key');
    }
    x.done();
    save();
  }
  function handle(ws, id, b) {
    if (id < 50611 || id > 50699 || !(id & 1)) return false;
    if (SIZES[id] !== undefined && b.length !== SIZES[id]) throw Error('trochien packet length');
    if (!ws.ready || !ws.role) return true;
    const r = ws.role, t = state(r);
    if (closed[id]) { closed[id](ws); return true; }
    if (CLOSED_START[id]) {
      notice(ws, `Máy chủ chưa mở ${MODE_NAME[CLOSED_START[id]]} trong Trợ Chiến.`);
      status(ws);
      return true;
    }
    switch (id) {
      case C.SettingGet: setting(ws); status(ws); break;
      case C.GoiOpen: goi(ws); break;
      case C.GoiMua: goi(ws, 'Trợ Chiến đang miễn phí, không cần mua gói.', 0); break;
      case C.HoPhapOpen: case C.HoPhapClaim: hoPhap(ws); break;
      case C.Save: saveKey(ws, b); break;
      case C.Stop: end(ws, 'Người chơi dừng'); break;
      case C.ReportGet: sendReport(ws, true); break;
      case C.TrainOpen: train(ws, b.readInt32BE(0)); break;
      case C.TrainStart: {
        const x = reader(b), points = readPoints(x); x.done();
        if (points.length) t.train.selected = points.slice(0, MAX_SELECT);
        const hint = points.length ? null : suggest(r);
        const go = points.length ? t.train.selected : current(r, t.train.selected);
        if (startTrain(ws, go.length || !hint ? go : [{ sceneID: hint.sceneId, monsterID: hint.monsterId, x: hint.x, y: hint.y }])) {
          // Say why the character is being taken to a training map, so the trip is not a surprise.
          const wait = levelWait(r), p = ws.tc.points[0], map = sceneMeta.get(p.sceneID)?.name || p.sceneID;
          if (wait) notice(ws, `Nhiệm vụ "${wait.name}" cần cấp ${wait.level} mới ${wait.handin ? 'trả' : 'nhận'} được: đi Train ở ${map}.`);
          else notice(ws, `Bắt đầu Train quái ở ${map}.`);
        }
        break;
      }
      case C.TrainMark: {
        const x = reader(b), action = x.u8();
        if (action === 1) {
          if (t.train.bookmarks.length >= BOOKMARK_MAX) notice(ws, `Chỉ lưu được ${BOOKMARK_MAX} điểm.`);
          else t.train.bookmarks.push({ sceneID: r.scene, x: r.x, y: r.y, mapName: sceneMeta.get(r.scene)?.name || String(r.scene) });
        } else if (action === 2) {
          const sc = x.i32(), px = x.i16(), py = x.i16();
          t.train.bookmarks = t.train.bookmarks.filter((m) => !(m.sceneID === sc && m.x === px && m.y === py));
        }
        x.done(); save(); train(ws, -1);
        break;
      }
      case C.ThuLocClaim: claimThuLoc(ws, true); break;
      case C.NhatTrinhOpen: nhatTrinh(ws); break;
      case C.NhatTrinhStart: {
        t.nhatTrinh = b.readInt32BE(0); save();
        begin(ws, MODE.NHAT_TRINH, { steps: {}, planned: NT_STEPS.filter(([f]) => t.nhatTrinh & f).length });
        nhatTrinh(ws);
        break;
      }
      case C.HanhTrangOpen: hanhTrang(ws); break;
      case C.HanhTrangKeep: {
        const itemId = b.readInt32BE(1);
        if (b[0] === 1 && defs.has(itemId) && !t.keep.includes(itemId)) { t.keep.push(itemId); if (t.keep.length > 100) t.keep.shift(); save(); }
        hanhTrang(ws);
        break;
      }
      case C.AnOanOpen: anOan(ws); break;
      case C.AnOanAction: {
        const action = b[0], roleID = b.readInt32BE(1);
        if (action === 2) t.book = t.book.filter((e) => e.roleID !== roleID);
        else if (action === 3) t.book = [];
        else notice(ws, 'Máy chủ chưa mở Truy kích trong Trợ Chiến.');
        save(); anOan(ws);
        break;
      }
      case C.TruyKichTarget: case C.SatTranName: notice(ws, `Máy chủ chưa mở ${id === C.TruyKichTarget ? 'Truy kích' : 'Sát Trận'} trong Trợ Chiến.`); break;
      case C.SatTranConfirm: break;
      default: return false;
    }
    return true;
  }

  // --- hooks from the rest of gameplay ---------------------------------------------------------------
  function killed(ws, d, exp) {
    const s = ws.tc;
    if (!s) return;
    s.kills++; s.exp += exp || 0;
    if (isBoss(d)) s.boss++;
  }
  function picked(ws, item) {
    const s = ws.tc, d = defs.get(item.itemId);
    if (!s || !d) return;
    const e = s.items.get(item.itemId) || { id: item.itemId, name: d.name || '', quality: item.quality || d.quality || 1, count: 0 };
    e.count += item.count; s.items.set(item.itemId, e);
  }
  function died(ws) { if (ws.tc) ws.tc.deaths++; }
  // Killed by another player: the Sổ Ân Oán entry and, when ticked, the HUD alert.
  function pkDied(ws, by) {
    if (!by?.role) return;
    const t = state(ws.role), k = by.role;
    let e = t.book.find((x) => x.roleID === k.id);
    if (!e) { e = { roleID: k.id, name: k.name, killedMe: 0, revenge: 0 }; t.book.unshift(e); if (t.book.length > BOOK_MAX) t.book.pop(); }
    Object.assign(e, { name: k.name, level: k.level, killedMe: e.killedMe + 1, lastTime: new Date(now()).toLocaleString('vi-VN'),
      mapName: sceneMeta.get(ws.role.scene)?.name || '', online: true });
    save();
    if (t.anOan & 8) send(ws, S.Alert, (w) => w.u8(2).i32(k.id).str(k.name).str(e.mapName).i32(e.killedMe));
    // Killed by a player while training: the PK reaction "đổi bãi" moves on to the next spot.
    if ((t.anOan & 3) === 2 && ws.tc?.points?.length > 1) { ws.tc.idx++; ws.tc.phase = 'go'; ws.tc.fighting = false; }
  }
  function pkKilled(by, victim) {
    const t = by.role.troChien, e = t?.book?.find((x) => x.roleID === victim.role.id);
    if (by.tc) by.tc.pk++;
    if (!e) return;
    e.revenge++; save();
    if (t.anOan & 8) send(by, S.Alert, (w) => w.u8(3).i32(victim.role.id).str(victim.role.name).str(sceneMeta.get(by.role.scene)?.name || '').i32(e.revenge));
  }
  function tick(ws) {
    if (!ws.ready || !ws.role) return;
    const t = now();
    if (t >= (ws.tcHouse || 0)) { ws.tcHouse = t + HOUSEKEEP_MS; housekeep(ws); }
    const s = ws.tc;
    if (!s || t < s.next) return;
    s.next = t + 1000;
    // A trip to town for potions (restock.cjs) owns the character; the mode walks back to its spot after.
    if (busy(ws)) { s.phase = 'go'; s.fighting = false; return; }
    if (t >= s.bag) { s.bag = t + BAG_CHECK_MS; sellLow(ws); }
    if (s.mode === MODE.TRAIN) trainTick(ws, t);
    else if (s.mode === MODE.NHAT_TRINH) nhatTrinhTick(ws, t);
  }
  const running = (ws) => !!ws.tc;
  return { handle, tick, killed, picked, died, pkDied, pkKilled, running, stop: (ws, reason) => end(ws, reason), state, MODE };
};
module.exports.packets = { sizes: SIZES };
module.exports.C = C;
module.exports.S = S;
module.exports.MODE = MODE;

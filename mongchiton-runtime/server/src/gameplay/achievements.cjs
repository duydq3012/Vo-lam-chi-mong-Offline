// Thành tựu / Accomplishment — the achievement half of the unified "Thành tựu và danh hiệu" panel.
//
// Protocol (decoded from the mirrored client build 7c1bebf98598, chunk-OZKQYQFC.js — see
// docs/PROTOCOL-THANH-TUU.md). The panel shares its opcode block with the danh-hiệu/title system in
// titles.cjs: titles.cjs owns the title side (UseTitle 572, TitleList 576->586, TitleToggle 577,
// TitleToggleAll 578, HeadTitles 587); this module owns the achievement side and the two *shared*
// catalog/info packets, which carry BOTH achievements and titles:
//
//   C 570 Catalog  u32 cachedHash                         -> S 580 Catalog
//        S 580: u32 hash, u8 flags(1=same,2=last); if !same: u16 n, n×achieveRow, u16 m, m×titleRow.
//               achieveRow = i32 id,u8 kind,i32 count,i32 point,i32 ico,i32 goodId,
//                            str name,str title,str desc,str note,str goodName
//               titleRow   = i32 id,str name,i32 valid,i32 atk,i32 def,i32 crit,i32 eva,
//                            i32 moveSpeed,i32 atkSpeed   (title stats are 0, as titles.cjs always sent)
//   C 571 Info     (empty)                                -> S 581 Info
//        S 581: i32 points,i32 maxPoints,i32 titleCount,f64 owed,
//               u16 d, d×{i32 id,u8 flags(1=rewardPending)},  (the "done" set: completed achievements)
//               u16 p, p×{i32 id,f64 value}                   (the "prog" map: in-progress values)
//   C 573 Claim    i32 achieveId                          -> S 583 Claim  {i32 id,u8 ok}
//   C 574 Search   u16 page, str name                     -> S 584 Search {u16 page,u8 n,n×{i32 id,str name,u16 level,u8 party}}
//   C 575 Compare  i32 playerId                           -> S 585 Compare{i32 id,str name,i32 points,u16 d,d×i32 id,u16 p,p×{i32 id,f64 value}}
//   S 582 Done (server push on a NEW completion): i32 id, u8 flags(1=rewardPending,2=mailed), i32 points
//
// The catalog itself is server-authored data (resolved-data/publisher/achievements.json when the
// publisher layer ships it, otherwise the LOCAL server/data/achievements.json). The client caches it
// in localStorage keyed "vlcm.achieve.catalog.v1" and sends back its cached hash so an unchanged
// catalog can be answered with flags=same (no body). No CDN resource is involved.
//
// childKind is NOT on the wire: it is a server-only condition code. Each row's progress is evaluated
// from state the engine already tracks. Rows whose childKind has no backing state (PvP kills, siege)
// are INERT: they never complete and report 0 progress, as marked in the catalog's `note`.
const fs = require('node:fs');
const path = require('node:path');
const appearance = require('./appearance.cjs');
const titleModule = require('./titles.cjs');

// Flag bits (client: Kt/$t for Catalog, At/Ft for Info/Done).
const SAME = 1, LAST = 2, PENDING = 1, MAILED = 2;

// --- condition evaluators, keyed by the catalog's REAL childKind codes (see the 157-row publisher
// catalog resolved-data/publisher/achievements.json; childKind→meaning is documented in
// docs/PROTOCOL-THANH-TUU.md). Each returns the current numeric progress toward `count`; completion is
// value >= count; booleans return 0/1 against a count of 1. A childKind absent from this map is INERT —
// always 0, never auto-completes — which is how rows needing counters the engine does not track yet
// (first-kill tutorials, escort/treasure/siege counts, equipment-set bonuses, mount bone tiers)
// stay dormant. Those are still obtainable by the admin "grant achievement" action.
const equipped = r => (r.equipment?.slots || r.equip?.slots || r.inventory?.slots || []).filter(it => it && it.slot !== undefined);
const maxStars = r => equipped(r).reduce(
  (best, it) => Math.max(best, Array.isArray(it.stars) ? it.stars.reduce((a, b) => Math.max(a, b || 0), 0) : 0), 0);
const CONDITIONS = {
  // kind 0 — online / login (approximate from welfare + tracked online seconds).
  1:  (r) => Math.floor((r.achievements?.onlineSeconds || 0) / 60),   // phút online
  2:  (r) => r.welfare?.online?.loginTotal || 0,                      // ngày đăng nhập
  3:  (r) => Math.floor((r.achievements?.onlineSeconds || 0) / 3600), // giờ online
  // kind 1 — social / wealth / quest-count milestones with real backing state.
  8:  (r) => (r.friends?.length || r.social?.friends?.length || 0),   // số hảo hữu
  10: (r) => (r.guildData ? 1 : 0),                                   // lập/gia nhập bang
  26: (r) => (r.guildData?.members?.find(m => m.id === r.id)?.gong || 0), // cống hiến bang
  27: (r) => r.copper || 0,                                           // tài phú (đồng)
  28: (r) => Object.keys(r.tasks?.completed || {}).length,           // số nhiệm vụ hoàn thành
  63: (r) => (r.wedding?.spouse ? 1 : 0),                            // đã kết hôn
  64: (r) => (r.wedding?.intimacy || r.wedding?.affinity || 0),      // độ thân mật phu thê
  // kind 2 — level & cultivation.
  30: (r) => r.level || 1,                                           // cấp nhân vật
  32: (r) => (r.meridian?.process || []).filter((id, i) => id === (i + 1) * 100 + 1).length, // số mạch thông
  // kind 4 — ám khí kills, counted by gameplay.cjs anqiProc / the ám khí damage-over-time
  // (5135 "Dùng ám khí tiêu diệt 500 con quái", 5137 "Dùng ám khí đánh bại 50 người chơi").
  61: (r) => r.weapon?.hidden?.kills || 0,                           // quái bị ám khí hạ
  62: (r) => r.weapon?.hidden?.pvpKills || 0,                        // người chơi bị ám khí hạ
  // kind 3 — equipment strengthening (max stars on an equipped piece).
  33: (r) => maxStars(r),                                            // cường hóa vũ khí/trang bị (sao)
  34: (r) => maxStars(r),
  // Everything else (first-time tutorials 5/6/7/9/11/13/14; escort 16; dungeons 17/18/19/29/69/70;
  // formations 25; treasure 15; jumps 20/21; mounts 22/23/24/45–55/71–74; sets 35/38/41; gems 42/43;
  // reroll 36/37; combine 39/40; kungfu tier 31; true-dragon 65; PvP/war 56/57/58/59/60/66/67)
  // is INERT until the engine tracks that counter — obtainable via the admin grant.
};

// A reward item quantity: an explicit goodNum (local file) or parsed from a trailing "xN" in goodName
// (the publisher file carries only goodName), defaulting to 1.
function rewardQty(row) {
  if (Number.isInteger(row.goodNum) && row.goodNum > 0) return row.goodNum;
  const m = /x\s*(\d+)\s*$/i.exec(row.goodName || '');
  return m ? Number(m[1]) : 1;
}

// FNV-1a over the catalog content so the client's cache invalidates whenever any row changes.
function catalogHash(rows, titleRows) {
  const s = JSON.stringify([
    rows.map(r => [r.id, r.kind, r.count, r.point, r.ico, r.goodId, r.name, r.title, r.desc, r.note, r.goodName]),
    titleRows.map(t => [t.id, t.name]),
  ]);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

// Normalise raw catalog rows to the wire fields plus the server-only childKind/goodNum.
function normalise(raw) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.rows) ? raw.rows : [];
  return list.filter(r => r && Number.isInteger(r.id)).map(r => ({
    id: r.id, kind: r.kind | 0, childKind: r.childKind | 0, count: r.count | 0, point: r.point | 0,
    ico: r.ico | 0, goodId: r.goodId | 0, goodNum: Number.isInteger(r.goodNum) ? r.goodNum : undefined,
    name: String(r.name || ''), title: String(r.title || ''), desc: String(r.desc || ''),
    note: String(r.note || ''), goodName: String(r.goodName || ''),
  }));
}
// Load the catalog: publisher layer first (authoritative), else the local file. Malformed → [].
function loadCatalog() {
  const pubPath = path.resolve(__dirname, '../../../resolved-data/publisher/achievements.json');
  const localPath = path.resolve(__dirname, '../../data/achievements.json');
  let raw = null, source = 'local';
  try {
    if (fs.existsSync(pubPath)) { raw = JSON.parse(fs.readFileSync(pubPath, 'utf8')); source = 'publisher'; }
  } catch (e) { console.warn('[achievements] publisher catalog unreadable (' + e.message + '); using local'); raw = null; }
  if (!raw) { try { raw = JSON.parse(fs.readFileSync(localPath, 'utf8')); } catch (e) { console.warn('[achievements] local catalog unreadable (' + e.message + ')'); return { rows: [], source }; } }
  return { rows: normalise(raw), source };
}

// `catalog` may be injected (an array of raw rows) to run over a fixed catalog in tests; otherwise the
// shipped catalog is loaded from disk.
// `onChange(ws)` re-pushes the bag after a reward lands (the client never asks for it on S583).
module.exports = ({ send, roles, clients, save, grant, notice, onChange = () => {}, catalog: injected }) => {
  const { rows: catalog, source } = injected ? { rows: normalise(injected), source: 'injected' } : loadCatalog();
  const byId = new Map(catalog.map(r => [r.id, r]));
  const maxPoints = catalog.reduce((s, r) => s + r.point, 0);
  const titleDefs = titleModule.definitions;
  const hash = catalogHash(catalog, titleDefs);
  const ctx = { roles };

  function state(r) {
    const s = (r.achievements ||= { points: 0, completed: [], claimed: [], titles: [], onlineSeconds: 0 });
    s.completed ||= []; s.claimed ||= []; s.titles ||= []; s.onlineSeconds ||= 0; s.points ||= 0;
    return s;
  }
  const hasEvaluator = row => typeof CONDITIONS[row.childKind] === 'function';
  function progress(r, row) {
    const fn = CONDITIONS[row.childKind];
    if (!fn) return 0;
    try { return Math.max(0, Number(fn(r, ctx)) || 0); } catch { return 0; }
  }
  const complete = (r, row) => hasEvaluator(row) && row.count > 0 && progress(r, row) >= row.count;
  const claimable = (r, row, s) => row.goodId > 0 && s.completed.includes(row.id) && !s.claimed.includes(row.id);

  // Fold any newly-satisfied achievements into role state: award points, record the reward title, and
  // (unless silent, e.g. the first catch-up after a login) push S582 so the client toasts "thành tựu
  // mới". Returns the list of rows that newly completed.
  function evaluate(ws, { silent = false } = {}) {
    const r = ws.role; if (!r) return [];
    const s = state(r);
    const fresh = [];
    for (const row of catalog) {
      if (s.completed.includes(row.id)) continue;
      if (!complete(r, row)) continue;
      s.completed.push(row.id);
      s.points += row.point;
      if (row.title && !s.titles.includes(row.title)) {
        s.titles.push(row.title);
        // If a danh-hiệu definition shares this name, grant it outright so it shows on the head.
        const def = titleDefs.find(d => d.name === row.title);
        if (def) { r.titlesGranted ||= []; if (!r.titlesGranted.includes(def.id)) r.titlesGranted.push(def.id); }
      }
      fresh.push(row);
    }
    if (fresh.length) {
      save();
      if (!silent && ws.ready) for (const row of fresh) {
        notice(ws, `Đạt được thành tựu mới: ${row.name} (+${row.point} điểm thành tựu)`);
        send(ws, 582, w => w.i32(row.id).u8((claimable(r, row, s) ? PENDING : 0)).i32(s.points));
      }
    }
    return fresh;
  }

  function sendCatalog(ws, cachedHash) {
    if (cachedHash === hash) { send(ws, 580, w => w.u32(hash).u8(SAME | LAST)); return; }
    send(ws, 580, w => {
      w.u32(hash).u8(LAST);
      w.u16(catalog.length);
      for (const row of catalog)
        w.i32(row.id).u8(row.kind & 0xff).i32(row.count).i32(row.point).i32(row.ico).i32(row.goodId)
         .str(row.name).str(row.title).str(row.desc).str(row.note).str(row.goodName);
      w.u16(titleDefs.length);
      for (const d of titleDefs)
        w.i32(d.id).str(d.name).i32(0).i32(0).i32(0).i32(0).i32(0).i32(0).i32(0);
    });
  }

  function sendInfo(ws) {
    const r = ws.role, s = state(r);
    const done = catalog.filter(row => s.completed.includes(row.id));
    const prog = catalog.filter(row => !s.completed.includes(row.id));
    const titleCount = done.filter(row => row.title).length;
    send(ws, 581, w => {
      w.i32(s.points).i32(maxPoints).i32(titleCount).f64(0);   // owed stays 0 (point->HP/lễ kim bonus not implemented)
      w.u16(done.length);
      for (const row of done) w.i32(row.id).u8(claimable(r, row, s) ? PENDING : 0);
      w.u16(prog.length);
      for (const row of prog) w.i32(row.id).f64(progress(r, row));
    });
  }

  function claim(ws, achieveId) {
    const r = ws.role, s = state(r);
    const row = byId.get(achieveId);
    const ok = !!row && claimable(r, row, s) && grant(r, row.goodId, rewardQty(row), true);   // LOCAL: rewards are bound
    if (ok) {
      s.claimed.push(achieveId);
      save();
      onChange(ws);
      notice(ws, `Đã nhận thưởng thành tựu: ${row.goodName || row.name}`);
    } else if (row && s.completed.includes(achieveId) && s.claimed.includes(achieveId)) {
      notice(ws, 'Phần thưởng thành tựu này đã được nhận.');
    } else if (row && !s.completed.includes(achieveId)) {
      notice(ws, 'Bạn chưa hoàn thành thành tựu này.');
    }
    send(ws, 583, w => w.i32(achieveId).u8(ok ? 1 : 0));
  }

  // Search (574) / Compare (575): the "thành tựu so sánh" social tab. Both read from the live roster.
  function search(ws, name) {
    const needle = String(name || '').toLocaleLowerCase('vi');
    const hits = roles().filter(r => r.name && r.name.toLocaleLowerCase('vi').includes(needle)).slice(0, 50);
    send(ws, 584, w => { w.u16(0).u8(hits.length); for (const r of hits) w.i32(r.id).str(r.name).u16(r.level || 1).u8(r.party || 0); });
  }
  function compare(ws, playerId) {
    const r = roles().find(x => x.id === playerId);
    if (!r) { send(ws, 585, w => w.i32(playerId).str('').i32(0).u16(0).u16(0)); return; }
    const s = state(r);
    const done = catalog.filter(row => s.completed.includes(row.id));
    const prog = catalog.filter(row => !s.completed.includes(row.id));
    send(ws, 585, w => {
      w.i32(r.id).str(r.name || '').i32(s.points);
      w.u16(done.length); for (const row of done) w.i32(row.id);
      w.u16(prog.length); for (const row of prog) w.i32(row.id).f64(progress(r, row));
    });
  }

  function login(ws) {
    if (!ws.role) return;
    state(ws.role);
    ws._achStamp = Date.now();
    ws._achNext = 0;
    // Silent catch-up: fold in anything already satisfied (e.g. a high-level character's first login
    // after this module shipped) without a toast storm. Later completions push normally.
    evaluate(ws, { silent: true });
  }

  function tick(ws) {
    if (!ws.ready || !ws.role) return;
    const s = state(ws.role);
    const now = Date.now();
    if (ws._achStamp) {
      const delta = (now - ws._achStamp) / 1000;
      if (delta > 0 && delta < 60) s.onlineSeconds += delta;   // cap guards against clock jumps/long gaps
    }
    ws._achStamp = now;
    if (now >= (ws._achNext || 0)) { ws._achNext = now + 5000; evaluate(ws); }
  }

  function handle(ws, id, b) {
    if (id === 570) { sendCatalog(ws, b.length >= 4 ? b.readUInt32BE(0) : 0); return true; }
    if (id === 571) { evaluate(ws); sendInfo(ws); return true; }
    if (id === 573) { claim(ws, b.readInt32BE(0)); return true; }
    if (id === 574) {
      // body: u16 page, str name (u16 len + bytes). Variable, so validate here (codec leaves it alone).
      if (b.length < 4 || 4 + b.readUInt16BE(2) !== b.length) { notice(ws, 'Yêu cầu tìm kiếm không hợp lệ.'); return true; }
      search(ws, b.subarray(4).toString('utf8'));
      return true;
    }
    if (id === 575) { compare(ws, b.readInt32BE(0)); return true; }
    return false;
  }

  return { handle, login, tick, evaluate, catalog, hash, source, maxPoints, state,
    _test: { progress, complete, claimable, sendCatalog, sendInfo, claim, search, compare, rewardQty } };
};

// Fixed inbound body sizes for codec.cjs validate(). 570/571/572/576/577/578 are already registered
// there (shared with titles/ranking); only the achievement-specific fixed packets are added here.
// 574 Search is variable (u16 page + str) and is length-checked inside handle().
module.exports.SIZES = { 573: 4, 575: 4 };
module.exports.CONDITIONS = CONDITIONS;
module.exports.loadCatalog = loadCatalog;

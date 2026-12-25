// Kết hôn (marriage). Wire layout recovered from the original client, build 7c1bebf98598: the
// store in src/main.js uses one packet id per message (C 880/882/884/885/887/889/891/893/895/897,
// S 881/883/886/888/890/892/894/896/898) and the readers exported by src/chunk-NDEAGGZK.js.
// See docs/PROTOCOL-KET-HON.md. Balance data is resolved-data/client-data/wedding.json.
const data = require('../../../resolved-data/client-data/wedding.json');
const progression = require('./progression.cjs');
const ledger = require('../monitoring/economy.cjs');

// Client -> server.
const C = { Propose: 880, ShopList: 882, Buy: 884, Send: 885, Answer: 887, Refresh: 889,
  Whisper: 891, Jade: 893, Divorce: 895, SongPhi: 897 };
// Server -> client.
const S = { Propose: 881, Shop: 883, Affirm: 886, Success: 888, Info: 890, Whisper: 892,
  Swap: 894, Divorce: 896, Self: 898 };
// The Self flags byte. Bit 2 is emitted by the client as `dongChu` but nothing in this build
// reads it, so the module never sets it rather than guessing a meaning.
const FLAG_ONLINE = 1, FLAG_RECLAIM = 4;
const WHISPER_MAX_LEN = 200;        // the textarea's maxLength (0xc8)
const WHISPER_MAX = 20;             // local balance: how many lines a couple keeps
const PROPOSE_SECONDS = 60;         // local balance: the u16 the affirm tip counts down
const DIVORCE_FEE = data.divorceFee;                         // 2,000,000 copper
const COUPLE_TYPE = 5, JADE_TYPE = 6;                        // `cn` / `dn`, skills[].wugongType
const SONGPHI_MIN = 6101, SONGPHI_MAX = 6107;                // `Mtt` / `Ntt` in main.js
// Favor thresholds the marriage-success panel quotes for the three banquet tiers.
const FEAST_FAVOR = [250, 2500, 25000];
const T = key => data.text[key] || '';
const jades = data.jades;
const jadeOf = id => jades.find(j => j.id === id || j.good1 === id || j.good2 === id) || null;
const gradeOf = id => { const i = jades.findIndex(j => j.id === id); return i < 0 ? 0 : i + 1; };
const pairItems = new Set(jades.map(j => j.id));
const inbound = new Set(Object.values(C));

module.exports = function ({ send, clients, roles, save, scenes = new Map(), stats = () => ({}),
  grant = () => false, changed = () => {}, warp = null, solo = null }) {
  // Solo play (server/data/solo-rules.json, LOCAL): an offline spouse-to-be who may be answered for
  // (a stand-in, your own other character, or anyone while you play alone) says yes on their behalf.
  const answers = (ws, a) => !!solo && !!a && solo.consent(ws, a);
  const soloRules = solo?.rules?.wedding || {};
  const online = id => [...clients].find(p => p.ready && p.role?.id === id);
  const role = id => roles().find(r => r.id === id);
  const proposals = new Map();        // `${targetId}:${fromId}` -> { jade, until }
  let whisperSeq = 0;
  function reader(b) {
    let p = 0;
    const take = n => { if (p + n > b.length) throw Error('wedding length'); const at = p; p += n; return at; };
    return { u8: () => b.readUInt8(take(1)), u16: () => b.readUInt16BE(take(2)),
      i32: () => b.readInt32BE(take(4)),
      str: () => { const n = b.readUInt16BE(take(2)), at = take(n); return b.toString('utf8', at, at + n).normalize('NFC'); },
      end: () => { if (p !== b.length) throw Error('wedding length'); } };
  }
  function st(r) {
    r.wedding ??= {};
    const m = r.wedding;
    m.spouse ??= 0; m.spouseName ??= ''; m.jade ??= 0; m.at ??= 0; m.husband ??= ''; m.wife ??= '';
    m.favor ??= 0; m.whispers ??= []; m.reclaim ??= 0; m.swap ??= 0;
    m.divorceFrom ??= 0; m.songPhiAt ??= 0;
    for (const row of m.whispers) whisperSeq = Math.max(whisperSeq, row.id || 0);
    return m;
  }
  const notice = (ws, text) => { if (text) send(ws, 112, w => w.u8(1).str(text)); };
  // Local convention: sex 0 wears the left half (good1) as the husband, sex 1 the right (good2).
  const isHusband = r => !(r.sex || 0);
  const halfOf = (r, jade) => { const j = jadeOf(jade); return j ? (isHusband(r) ? j.good1 : j.good2) : 0; };
  const guildName = r => (roles().find(a => a.guildData?.members?.some(mb => mb.id === r.id))?.guildData?.name) || '';
  const bag = r => (r.inventory?.slots || []).filter(it => it.slot >= 100);
  const countOf = (r, id) => bag(r).reduce((n, it) => n + (it.id === id ? it.count || 0 : 0), 0);
  function consume(r, id, count) {
    if (countOf(r, id) < count) return false;
    let left = count;
    for (const it of bag(r)) if (it.id === id && left > 0) { const used = Math.min(left, it.count); it.count -= used; left -= used; }
    r.inventory.slots = r.inventory.slots.filter(it => it.count > 0);
    return true;
  }
  // A jade half may be worn (slot 15/16) rather than carried: take the worn copy if there is one,
  // otherwise one from the bag, so a souvenir half kept in the bag survives.
  function strip(r, id) {
    if (!id || !r.inventory?.slots) return;
    const at = r.inventory.slots.findIndex(it => it.id === id && it.slot < 100);
    if (at >= 0) r.inventory.slots.splice(at, 1); else consume(r, id, 1);
  }
  // Hand out a half still waiting to be reclaimed before a new one takes its place.
  function settleReclaim(one) {
    const s = st(one);
    if (s.reclaim && grant(one, s.reclaim, 1)) s.reclaim = 0;
  }

  // Couple skills: wedding.json rows with wugongType 5 carry charLevel 30/40/50/60 while the
  // tooltip says "đạt cấp 3/4/5/6", i.e. the jade grade. Both readings are honoured, so a skill
  // needs the character level AND the jade grade (charLevel / 10). The jade's own skill1/skill2
  // (Song Phi / Liên Chi tiers, wugongType 6) come straight from the jades row.
  function coupleSkills(r) {
    const m = st(r);
    if (!m.spouse) return [];
    const grade = gradeOf(m.jade), j = jadeOf(m.jade), out = [];
    for (const s of data.skills)
      if (s.wugongType === COUPLE_TYPE && (r.level || 1) >= s.charLevel && grade >= Math.floor(s.charLevel / 10))
        out.push(s.id);
    if (j) out.push(j.skill1, j.skill2);
    return out;
  }
  function learn(r) {
    r.known ??= {};
    const owned = coupleSkills(r);
    for (const s of data.skills)
      if (s.wugongType === COUPLE_TYPE && owned.includes(s.id)) r.known[s.id] ??= { level: 1, slot: 0 };
  }
  function forget(r) {
    if (!r.known) return;
    for (const s of data.skills) if (s.wugongType === COUPLE_TYPE) delete r.known[s.id];
  }

  function self(ws) {
    const r = ws.role, m = st(r), spouse = role(m.spouse);
    const cooldown = Math.max(0, 40000 - (Date.now() - m.songPhiAt));   // Song Phi cooldown: 40 s
    const skills = coupleSkills(r);
    send(ws, S.Self, w => {
      w.i32(m.spouse).str(spouse?.name || m.spouseName || '').i32(m.jade).i32(m.spouse ? halfOf(r, m.jade) : 0)
        .i32(Math.min(m.favor, 0x7fffffff))
        .u8((m.spouse && online(m.spouse) ? FLAG_ONLINE : 0) | (m.reclaim ? FLAG_RECLAIM : 0))
        .i32(m.spouse ? cooldown : 0)
        .u8(Math.min(skills.length, 255));
      for (const id of skills.slice(0, 255)) w.i32(id);
      w.str(m.husband).str(m.wife).f64(m.at).u8(spouse?.head || 0);
    });
  }
  function info(ws) {
    const r = ws.role, m = st(r), a = role(m.spouse);
    send(ws, S.Info, w => {
      w.i32(m.jade).u8(a ? 2 : 0);
      if (!a) return;
      const s = stats(a) || {}, points = a.points || [0, 0, 0, 0];
      w.i32(a.id).str(a.name).u16(a.level || 1).u8(a.party || 0).u8(a.head || 0).str(guildName(a))
        .str(r.name).f64(a.exp || 0).f64(progression.requiredExp(a.level || 1))
        .i32(a.combat?.hp ?? s.hp ?? 0).i32(s.hp || 0).i32(s.atk || 0).i32(s.def || 0)
        .f64(s.crit || 0).f64(s.dodge || 0)
        .i32(halfOf(a, m.jade)).i32(a.scene || 0).str(scenes.get(a.scene)?.name || '');
      for (let i = 0; i < 4; i++) w.f64(points[i] || 0);
    });
  }
  const card = (w, a) => w.i32(a.id).u8(a.head || 0).str(a.name).u16(a.level || 1).str(guildName(a)).u8(a.party || 0);
  const writeJade = (w, id) => { const j = jadeOf(id) || { id: 0, skill1: 0, skill2: 0, good1: 0, good2: 0 }; w.i32(j.id).i32(j.skill1).i32(j.skill2).i32(j.good1).i32(j.good2); };
  const whisperRow = (w, viewer, row) => w.f64(row.at).u8(row.from === viewer ? 1 : 2).i32(row.id).str(row.text);
  function whispers(ws) {
    const m = st(ws.role);
    send(ws, S.Whisper, w => { w.u8(3).u8(Math.min(m.whispers.length, 255)); for (const row of m.whispers.slice(-255)) whisperRow(w, ws.role.id, row); });
  }
  function refresh(ws) { self(ws); if (st(ws.role).spouse) { info(ws); whispers(ws); } }
  function syncBoth(r) { for (const id of [r.id, st(r).spouse]) { const p = id && online(id); if (p) refresh(p); } }

  function marry(a, b, jade) {
    const husband = isHusband(a) ? a : b, wife = husband === a ? b : a;
    const at = Date.now();
    for (const [one, other] of [[a, b], [b, a]]) {
      const m = st(one);
      m.spouse = other.id; m.spouseName = other.name; m.jade = jade; m.at = at;
      m.husband = husband.name; m.wife = wife.name; m.favor = 0; m.whispers = [];
      m.divorceFrom = 0; m.songPhiAt = 0; m.swap = 0;
      const half = halfOf(one, jade);
      if (half) grant(one, half, 1);
      learn(one);
    }
    save();
    for (const [one, other] of [[a, b], [b, a]]) {
      const p = online(one.id);
      if (!p) continue;
      send(p, S.Success, w => w.u8(other.head || 0).str(other.name).u8(one.head || 0));
      notice(p, T('WeddingMarriageSuccess_Mediator#成功结为夫妻').split('$0').join(other.name));
      changed(p); refresh(p);
    }
    return true;
  }
  // "Sau khi ly hôn ... giữ 1/2 ngọc bội để làm kỷ niệm": the worn half goes away and becomes
  // reclaimable, which is the flag the client's "Nhận 1/2 ngọc bội đính hôn" button needs.
  function divorce(a) {
    const m = st(a), b = role(m.spouse);
    for (const one of [a, b].filter(Boolean)) {
      const s = st(one), half = halfOf(one, s.jade) || 0;
      strip(one, half);
      settleReclaim(one);
      if (half) s.reclaim = half;
      s.spouse = 0; s.spouseName = ''; s.jade = 0; s.at = 0; s.husband = ''; s.wife = '';
      s.favor = 0; s.whispers = []; s.divorceFrom = 0; s.swap = 0;
      forget(one);
    }
    save();
    for (const one of [a, b].filter(Boolean)) {
      const p = online(one.id);
      if (!p) continue;
      send(p, S.Divorce, w => w.u8(0));
      changed(p); refresh(p);
    }
  }

  function handle(ws, id, b) {
    if (!ws.ready || !inbound.has(id)) return false;
    const q = reader(b), r = ws.role, m = st(r);
    if (id === C.Propose) {
      const target = q.i32(); q.end();
      const a = role(target);
      if (!a || a.id === r.id) return notice(ws, 'Không tìm thấy người chơi.'), true;
      if (m.spouse) return notice(ws, 'Bạn đã có phối ngẫu.'), true;
      if (st(a).spouse) return notice(ws, 'Người ấy đã có phối ngẫu.'), true;
      send(ws, S.Propose, w => card(w, a));
    }
    else if (id === C.ShopList) {
      q.end();
      send(ws, S.Shop, w => { w.u8(jades.length); for (const j of jades) w.i32(j.id).i32(j.price).i32(j.skill1).i32(j.skill2).i32(j.good1).i32(j.good2); });
    }
    else if (id === C.Buy) {
      const jade = q.i32(); q.end();
      const j = jades.find(x => x.id === jade);
      if (!j) return notice(ws, T('WeddingLaunchProposal_Mediator#该物品不是玉佩')), true;
      if ((r.copper || 0) < j.price) return notice(ws, 'Không đủ đồng.'), true;
      if (!grant(r, j.id, 1)) return notice(ws, 'Túi đồ đã đầy.'), true;
      r.copper -= j.price;
      ledger.sink(r, 'social', j.price);
      save(); changed(ws);
    }
    else if (id === C.Send) {
      const target = q.i32(), jade = q.i32(); q.end();
      const a = role(target), peer = online(target);
      if (!a || a.id === r.id || m.spouse || st(a).spouse) return notice(ws, 'Không thể cầu hôn người này.'), true;
      if (!pairItems.has(jade)) return notice(ws, T('WeddingLaunchProposal_Mediator#该物品不是玉佩')), true;
      if (!countOf(r, jade)) return notice(ws, T('WeddingLaunchProposal_Mediator#请先放入玉佩')), true;
      if (!peer && answers(ws, a)) {
        if (!consume(r, jade, 1)) return notice(ws, T('WeddingLaunchProposal_Mediator#请先放入玉佩')), true;
        notice(ws, `${a.name} đang ngoại tuyến và đã nhận lời cầu hôn.`);
        marry(r, a, jade);
        return true;
      }
      if (!peer) return notice(ws, 'Người chơi không trực tuyến.'), true;
      proposals.set(`${a.id}:${r.id}`, { jade, until: Date.now() + PROPOSE_SECONDS * 1000 });
      send(peer, S.Affirm, w => { card(w, r); writeJade(w, jade); w.u16(PROPOSE_SECONDS); });
      notice(ws, T('WeddingLaunchProposal_Mediator#求婚请求已经发送'));
    }
    else if (id === C.Answer) {
      const from = q.i32(), jade = q.i32(), accept = q.u8(); q.end();
      const key = `${r.id}:${from}`, ask = proposals.get(key);
      proposals.delete(key);
      const a = role(from);
      if (!accept || !ask || ask.jade !== jade || ask.until < Date.now() || !a) return true;
      if (m.spouse || st(a).spouse) return notice(ws, 'Không thể kết hôn.'), true;
      if (!consume(a, jade, 1)) return notice(ws, T('WeddingLaunchProposal_Mediator#请先放入玉佩')), true;
      marry(a, r, jade);
    }
    else if (id === C.Refresh) { q.end(); refresh(ws); }
    else if (id === C.Whisper) {
      const op = q.u8();
      if (op === 0) { q.end(); if (!m.spouse) return notice(ws, 'Chưa có phối ngẫu.'), true; send(ws, S.Whisper, w => w.u8(0)); }
      else if (op === 1) {
        const text = q.str().trim().slice(0, WHISPER_MAX_LEN); q.end();
        const other = role(m.spouse);
        if (!text || !other) return true;
        const row = { id: ++whisperSeq, at: Date.now(), from: r.id, text };
        for (const one of [r, other]) {
          const s = st(one);
          s.whispers.push({ ...row });
          while (s.whispers.length > WHISPER_MAX) s.whispers.shift();
        }
        save();
        for (const one of [r, other]) {
          const p = online(one.id);
          if (p) send(p, S.Whisper, w => { w.u8(1); whisperRow(w, one.id, row); });
        }
      }
      else if (op === 2) {
        const rowId = q.i32(); q.end();
        const other = role(m.spouse);
        if (!m.whispers.some(x => x.id === rowId)) return true;
        for (const one of [r, other].filter(Boolean)) st(one).whispers = st(one).whispers.filter(x => x.id !== rowId);
        save();
        for (const one of [r, other].filter(Boolean)) { const p = online(one.id); if (p) send(p, S.Whisper, w => w.u8(2).i32(rowId)); }
      }
      else { q.end(); }
    }
    else if (id === C.Jade) {
      const op = q.u8(), value = q.i32(); q.end();
      if (op === 0) { m.swap = 0; send(ws, S.Swap, w => { w.u8(0); writeJade(w, m.jade); }); }
      else if (op === 1) {
        if (!m.spouse) return notice(ws, 'Chưa có phối ngẫu.'), true;
        if (!pairItems.has(value)) return notice(ws, T('WeddingTeam_Mediator#该物品不是玉佩')), true;
        // The swap panel's own note: only a higher grade may replace the current jade.
        if (gradeOf(value) <= gradeOf(m.jade) || !countOf(r, value)) return notice(ws, T('WeddingTeam_Mediator#请先放入高级玉佩')), true;
        m.swap = value;
        send(ws, S.Swap, w => { w.u8(1); writeJade(w, value); });
      }
      else if (op === 2) {
        const other = role(m.spouse);
        if (!other || m.swap !== value || !pairItems.has(value)) return notice(ws, T('WeddingTeam_Mediator#请先放入高级玉佩')), true;
        if (gradeOf(value) <= gradeOf(m.jade) || !consume(r, value, 1)) return notice(ws, T('WeddingTeam_Mediator#请先放入高级玉佩')), true;
        for (const one of [r, other]) {
          const s = st(one), old = halfOf(one, s.jade) || 0;
          strip(one, old);
          settleReclaim(one);
          if (old) s.reclaim = old;
          s.jade = value; s.swap = 0;
          const half = halfOf(one, value);
          if (half) grant(one, half, 1);
          learn(one);
        }
        save();
        send(ws, S.Swap, w => w.u8(2).i32(0));
        for (const one of [r, other]) { const p = online(one.id); if (p) { changed(p); refresh(p); } }
      }
      else if (op === 3) {
        if (!m.reclaim) return true;
        if (!grant(r, m.reclaim, 1)) return notice(ws, 'Túi đồ đã đầy.'), true;
        m.reclaim = 0; save(); changed(ws); self(ws);
      }
    }
    else if (id === C.Divorce) {
      const op = q.u8();
      if (op === 0) {
        q.end();
        const peer = m.spouse && online(m.spouse);
        // Solo play: an offline spouse who may be answered for agrees, as if they had pressed Đồng ý.
        if (!peer && answers(ws, role(m.spouse))) { divorce(r); return true; }
        if (!peer) return notice(ws, 'Phối ngẫu phải đang trực tuyến.'), true;
        st(peer.role).divorceFrom = r.id; save();
        send(peer, S.Divorce, w => w.u8(1));
      }
      else if (op === 1) {
        q.end();
        if (!m.spouse) return notice(ws, 'Chưa có phối ngẫu.'), true;
        if ((r.copper || 0) < DIVORCE_FEE) return notice(ws, 'Không đủ đồng.'), true;
        r.copper -= DIVORCE_FEE;
        ledger.sink(r, 'social', DIVORCE_FEE);
        divorce(r);
      }
      else if (op === 2) {
        const accept = q.u8(); q.end();
        const from = m.divorceFrom;
        m.divorceFrom = 0;
        if (!accept || !from || from !== m.spouse) { save(); return true; }
        divorce(r);
      }
      else { q.end(); }
    }
    else if (id === C.SongPhi) {
      const skill = q.i32(); q.end();
      const a = role(m.spouse), peer = m.spouse && online(m.spouse);
      if (skill < SONGPHI_MIN || skill > SONGPHI_MAX || !coupleSkills(r).includes(skill)) return notice(ws, 'Chưa học Song Phi.'), true;
      // Solo play: Song Phi reaches an offline spouse at the spot they were saved.
      if (!a || (!peer && !answers(ws, a))) return notice(ws, 'Phối ngẫu không trực tuyến.'), true;
      if (Date.now() - m.songPhiAt < 40000) return notice(ws, 'Song Phi đang hồi.'), true;
      if (!warp || !warp(ws, a.scene, a.x, a.y)) return notice(ws, 'Không thể truyền tống lúc này.'), true;
      m.songPhiAt = Date.now(); save(); self(ws);
    }
    else return false;
    return true;
  }

  // Solo play: with nobody else in the save, a stand-in partner (solo-rules.json `standIns`) is made
  // and put on the friend list once, so the client's own name menu (source "friend" → Cầu hôn) reaches it.
  function introduce(ws) {
    const r = ws.role, m = st(r);
    if (m.spouse || r.soloPartner) return;
    const partner = solo?.standIns(ws)?.partner;
    if (!partner) return;
    r.soloPartner = partner.id;
    for (const [a, b] of [[r, partner], [partner, r]]) { a.friends ||= []; if (!a.friends.includes(b.id)) a.friends.push(b.id); }
    save();
    notice(ws, `Chơi một mình: ${partner.name} đã được thêm vào hảo hữu. Mở menu tên trong danh sách hảo hữu để Cầu hôn.`);
  }

  return {
    handle, state: st, marry, divorce, coupleSkills,
    feastTier: r => FEAST_FAVOR.filter(n => st(r).favor >= n).length,
    login(ws) {
      if (st(ws.role).spouse) learn(ws.role);
      introduce(ws);
      refresh(ws); const p = online(st(ws.role).spouse); if (p) self(p);
    },
    logout(ws) { const p = online(st(ws.role).spouse); if (p) self(p); },
    // Local balance: time spent in the same scene as the spouse raises favor, which is what the
    // marriage-success panel gates the three banquet tiers on (250 / 2500 / 25000).
    tick(ws) {
      const m = st(ws.role);
      if (!m.spouse || Date.now() - (ws.weddingTick || 0) < 60000) return;
      ws.weddingTick = Date.now();
      const p = online(m.spouse);
      if (p && p.role.scene === ws.role.scene) { m.favor += 1; save(); }
      // Solo play: a spouse who cannot be online with you grows favour while you are (LOCAL rate).
      else if (!p && answers(ws, role(m.spouse))) {
        const add = soloRules.favorPerMinute ?? 1;
        if (add > 0) { m.favor += add; const a = role(m.spouse); if (a) st(a).favor = m.favor; save(); self(ws); }
      }
    },
  };
};

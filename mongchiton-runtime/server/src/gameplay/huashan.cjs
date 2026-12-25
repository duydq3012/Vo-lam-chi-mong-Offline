// Original client protocol — "Hoa Sơn Luận Kiếm", the cross-server Luận Kiếm Đài (build 7c1bebf98598).
// Opcodes come from the `To` / `xo` maps in main.js (the `hslk` module registered with a97({name:'hslk'}));
// inbound layouts from the readers next to them (v$ / T$ / x$ / _$ / C$ / E$ / S$ / A$) plus the two cannon
// readers it shares with Bang Chiến (`D` / `g` in chunk-7OQ5SQ62.js). Text is resolved-data/client-data/hslk.json
// and arena.json; numbers that the client never carries are sampled in server/data/huashan.json.
// Full table: docs/PROTOCOL-HOA-SON.md. Sibling system: arena.cjs, which owns 900–937 and the shared
// cross-server bag; this module never touches that range.
const data = require('../../data/huashan.json');
const {reward} = require('./progression.cjs');
const ledger = require('../monitoring/economy.cjs');
const C = {lines:2600,ask:2601,enter:2602,pull:2603,cannonInfo:2604,cannonBuy:2605,cannonFire:2606,
           rank:2607,myRank:2608,honor:2609,leave:2610};
const S = {lines:2620,confirm:2621,hud:2622,guilds:2623,state:2624,lock:2625,cannonInfo:2626,
           cannonBuy:2627,cannonResult:2628,rank:2629,myRank:2630};
// C2607 Rank carries a `str` (always '' in this build), so its length is checked in handle() instead.
// C2609 Honor is declared in `To` but never sent by this build, like arena's C907.
const SIZES = {2600:0,2601:1,2602:1,2603:4,2604:4,2605:8,2606:8,2608:0,2610:0};
const SCENE = data.scene;                         // client `cy` = 20197 "Chiến trường liên server"
const REGISTRAR = data.registrar;                 // client `g$` / `b$`: NPC 1680 "Ngự Sứ", function 29
const MIN_LEVEL = data.minLevel;                  // "#（只有60级以上可以进入跨服论剑台）"
const ASK_PLAIN = 1, ASK_LEADER_ELSEWHERE = 2, ASK_LEADER_WENT = 3;  // S2621 kind; client vC / TC are 2 / 3
const PULL_RANGE = data.pullRange;                // client `xC` = 3 tiles
const CANNON_RANGE = data.cannonRange;            // client approaches to `Qlt`+1 = 3 tiles
const LOCK_GRACE = data.interactMs;               // the lock bar hides itself after 15 s on its own

// --- Local balance ------------------------------------------------------------------
// The original scoring curve, cannon prices and zone coefficients live on the cross-server backend and
// are not in the client. Everything here is sampled local balance, flagged the same way as the EXP and
// respawn formulas elsewhere, and overridable through `options`.
const balance = {...data.balance};
const KILL_REPEAT_MS = 300000;   // LOCAL: one scoring kill per killer/victim pair every 5 minutes
// ------------------------------------------------------------------------------------

// The schedule is captured: "Cấp 60 trở lên, 21:00-22:00 thứ Hai và thứ Năm hàng tuần"
// (arena.json `KuafuLunjianCanvas#等级60级以上`).
const DAYS = data.schedule.days, FROM = data.schedule.from, TO = data.schedule.to;
const openAt = t => {const d = new Date(t);
  return DAYS.includes(d.getDay()) && d.getHours()*60+d.getMinutes() >= FROM && d.getHours()*60+d.getMinutes() < TO;};
// End of the window the timestamp sits in, so a session knows when to close.
const closesAt = t => {const d = new Date(t);d.setHours(0,0,0,0);return d.getTime()+TO*60000;};
// Community-sourced: the top 8 by accumulated score enter a final on the 28th, so a season runs from the
// 28th to the 27th. Shifting back 27 days turns that into a plain YYYYMM key.
const seasonKey = t => {const d = new Date(t-27*86400000);return d.getFullYear()*100+d.getMonth()+1;};
const dayKey = t => {const d = new Date(t);return d.getFullYear()*10000+(d.getMonth()+1)*100+d.getDate();};
const cheb = (ax,ay,bx,by) => Math.max(Math.abs(ax-bx),Math.abs(ay-by));   // client `hy`

module.exports = ({send,clients,roles,save,world,transfer=()=>false,guildOf,earn,hurt,maxHp,
                   grant,now=()=>Date.now(),random=Math.random,options={}}) => {
  const cfg = {...balance,...options};
  const swords = data.swords, cannons = data.cannons;
  const swordOf = type => swords.find(s=>s.type===type);
  const cannonOf = npc => cannons.find(c=>c.npc===npc);
  const notice = (ws,text,kind=1) => send(ws,112,w=>w.u8(kind).str(text));
  const online = ws => clients.has ? clients.has(ws) : [...clients].includes(ws);
  const level = r => Math.max(1,r.level||1);
  // Guild membership lives on the founder's role (guild.cjs keeps it out of the member's own object),
  // so the default accessor scans the roster rather than reaching into that module.
  const guild = guildOf || (r => roles().map(x=>x.guildData).find(g=>g?.members.some(m=>m.id===r.id)) || null);
  // Everything earned in the Luận Kiếm Đài lands in the shared cross-server package first
  // ("#竞技收益已全部进入跨服包裹，返回原服后可领"); arena.cjs's C909 is what pays it out. Without that dep
  // the EXP is credited straight to the character and the danh vọng is parked on the role.
  const pay = earn || ((r,gain) => {
    if (gain.exp > 0) reward(r,gain.exp,0,'afk');
    if (gain.prestige > 0) st(r).prestige += gain.prestige;
  });
  const hpMax = maxHp || (ws => 1000+(level(ws.role)-1)*40);

  let session = null, stepped = 0;

  function st(r) {
    const a = r.huashan ||= {score:0,season:0,wins:0,runs:0,seasonMs:0,line:0,sword:0,pulls:0,
      prestige:0,honor:0,honorDay:0,champion:0,ammo:{}};
    const season = seasonKey(now());
    if (a.season !== season) {a.season = season;a.score = 0;a.wins = 0;a.runs = 0;a.seasonMs = 0;a.pulls = 0;}
    a.ammo ||= {};
    return a;
  }

  const reader = b => {let p = 0;const take = n => {if(p+n>b.length)throw Error('huashan length');const a = p;p += n;return a;};
    return {u8:()=>b.readUInt8(take(1)),i16:()=>b.readInt16BE(take(2)),i32:()=>b.readInt32BE(take(4)),
      u32:()=>b.readUInt32BE(take(4)),
      str:()=>{const n = b.readUInt16BE(take(2)),at = take(n);return b.toString('utf8',at,at+n).normalize('NFC');},
      end:()=>{if(p!==b.length)throw Error('huashan length');}};};

  // --- sword bookkeeping --------------------------------------------------------------
  const inside = ws => !!session && session.inside.has(ws);
  const holderOf = type => session?.held.get(type) || null;
  const swordHeldBy = ws => {for (const s of swords) if (holderOf(s.type)?.ws === ws) return s;return null;};
  // Sampled: a sword lying on the ground is a monster-kind entity the client can target, exactly as the
  // client's own guard expects (`kind === aiO && k$[cfgId] !== undefined`).
  function spawn(s,x = s.x,y = s.y,touched = false) {
    if (!session || session.ground.has(s.type)) return;
    const e = {id:s.entityId,scene:SCENE,x,y,touched,
      write:w=>w.u32(s.entityId).u8(3).str(s.name).i32(s.cfgId).i32(s.model).u8(0).u16(1)
        .i16(e.x).i16(e.y).u8(0).i32(1).i32(1).u8(0).u8(0).u16(0)};
    session.ground.set(s.type,e);
    if (world) world.add(e);
  }
  function despawn(s) {
    const e = session?.ground.get(s.type);
    if (!e) return;
    session.ground.delete(s.type);
    if (world) world.remove(e);
  }
  function drop(s,x,y) {
    if (!session) return;
    session.held.delete(s.type);
    const gx = Math.max(0,Math.min(data.w-1,x ?? s.x)),gy = Math.max(0,Math.min(data.h-1,y ?? s.y));
    spawn(s,gx,gy,true);
    guilds();
  }
  // The EXP multiplier the HUD shows is the one of the sword *this player's guild* holds
  // ("Số lần Exp của bang đang giữ Hiên Viên Kiếm"); without a guild only a sword in your own hands counts.
  function mine(ws) {
    const g = guild(ws.role);
    let best = null;
    for (const s of swords) {
      const h = holderOf(s.type);
      if (!h) continue;
      const same = g ? guild(h.ws.role)?.id === g.id : h.ws === ws;
      if (same && (!best || s.expRate > best.s.expRate)) best = {s,h};
    }
    return best;
  }
  // Sampled: concentric rings around the middle of the diamond pay more. Only the *existence* of a
  // position coefficient is captured ("Hệ số EXP vùng"), never its shape or value.
  function zoneRate(r) {
    for (const z of data.zones) if (cheb(r.x,r.y,z.x,z.y) <= z.radius) return z.rate;
    return data.zoneRateDefault;
  }
  // Captured formula (hslk.json `#等级*等级*所在帮会持有轩辕剑经验倍数*所处论剑台位置经验倍数`):
  // level × level × swordRate × zoneRate, every second in the map. `expScale` is sampled on top, because
  // this server's level curve is a local formula (progression.cjs) and not the original's.
  function perSecond(ws) {
    const best = mine(ws),rate = best?best.s.expRate:1;
    return Math.max(0,Math.min(cfg.expCap,Math.floor(level(ws.role)**2*rate*zoneRate(ws.role)*cfg.expScale)));
  }

  // --- outbound -----------------------------------------------------------------------
  function lines(ws) {
    const pop = session ? session.inside.size : 0;
    send(ws,S.lines,w=>{w.u8(1).u8(1).str(data.lineName).i32(pop);});
  }
  const confirm = (ws,kind,leaderLine) => send(ws,S.confirm,w=>{
    w.u8(1).u8(kind);if (kind === ASK_LEADER_ELSEWHERE || kind === ASK_LEADER_WENT) w.str(leaderLine||'');});
  function state(ws) {
    const on = inside(ws);
    send(ws,S.state,w=>{w.u8(on?1:0);
      if (on) w.u8(session.line).str(data.lineName).i16(data.portal.x).i16(data.portal.y);});
  }
  const lock = (ws,on,seconds = 0,text = '') => send(ws,S.lock,w=>{
    w.u8(on?1:0);if (on) w.i16(Math.max(0,Math.min(32767,seconds))).str(text);});
  function hud(ws) {
    const best = mine(ws),rate = best?best.s.expRate:1,r = ws.role;
    const spent = Math.round(((now()-(session.joined.get(ws)||now()))/1000));
    send(ws,S.hud,w=>{
      w.i16(rate).str(best?best.h.name:'').i16(zoneRate(r))
        .f64(perSecond(ws)).i32(Math.max(0,spent)).u8(swords.length);
      for (const s of swords) {
        const e = session.ground.get(s.type),h = holderOf(s.type);
        w.u8(s.type).i16(h?(h.x??s.x):(e?e.x:s.x)).i16(h?(h.y??s.y):(e?e.y:s.y)).u8(h?1:0);
      }
    });
  }
  // S2623 is the set of guilds that currently hold a sword; the client paints their members' names as allies.
  function guilds(ws) {
    const rows = [];
    for (const s of swords) {
      const h = holderOf(s.type);
      const g = h && guild(h.ws.role);
      if (g && !rows.some(x=>x.id===g.id)) rows.push({id:g.id,name:g.name});
    }
    const to = ws ? [ws] : [...(session?.inside||[])];
    for (const peer of to) if (online(peer)) send(peer,S.guilds,w=>{
      w.u8(Math.min(255,rows.length));for (const g of rows) w.i32(g.id).str(g.name);});
  }
  // Ordering is the one the community-documented final uses: accumulated score, then this season's wins,
  // then total time spent in the battlefield.
  const board = () => roles().map(r=>({r,a:st(r)}))
    .sort((x,y)=>y.a.score-x.a.score||y.a.wins-x.a.wins||y.a.seasonMs-x.a.seasonMs||x.r.id-y.r.id)
    .map((row,i)=>({...row,rank:i+1}));
  function rank(ws,filter) {
    const all = board(),pick = filter ? all.filter(row=>row.r.name.includes(filter)) : all;
    const rows = pick.slice(0,Math.min(255,cfg.pageSize));
    const my = all.find(row=>row.r.id===ws.role.id)?.rank||0;
    send(ws,S.rank,w=>{
      w.u8(1).u8(Math.min(255,my)).u8(rows.length);
      for (const row of rows) w.i32(row.r.id).str(row.r.name).str(data.serverName)
        .i16(Math.min(32767,level(row.r)))
        .str(row.a.runs?Math.floor(row.a.wins/row.a.runs*100)+'%':'0%')
        .i32(row.a.score).u8(Math.min(255,row.a.line||0)).i32(row.a.pulls).i32(row.a.wins);
    });
  }
  const honorFor = rank => {
    if (!rank) return 0;
    for (const row of data.honorByRank) if (rank <= row.rank) return row.count;
    return 0;
  };
  function myRank(ws) {
    const row = board().find(x=>x.r.id===ws.role.id),a = st(ws.role);
    const on = !!row && row.a.score > 0 && honorFor(row.rank) > 0;
    const left = on && a.honorDay === dayKey(now()) ? 0 : (on?honorFor(row.rank):0);
    send(ws,S.myRank,w=>w.u8(on?1:0).u8(Math.min(255,left)));
  }
  function cannonInfo(ws,c) {
    const a = st(ws.role);
    send(ws,S.cannonInfo,w=>w.i32(c.npc).i32(c.ammo).i32(c.damage).i16(c.miss).i16(c.scope)
      .i32(a.ammo[c.ammo]||0).i32(c.price));
  }

  // --- the session --------------------------------------------------------------------
  // No instancing (docs/ARCHITECTURE.md §8): one battlefield at a time, fought in the shared scene 20197.
  // The cross-server roster collapses to the single local one, so S2620 always offers exactly one line.
  function open() {
    session = {line:1,until:closesAt(now()),began:now(),inside:new Set(),home:new Map(),
      joined:new Map(),paid:new Map(),held:new Map(),ground:new Map(),pulls:new Map(),shown:0,fired:new Map(),
      killed:new Map()};
    for (const s of swords) spawn(s);
  }
  function close() {
    const s0 = session;
    if (!s0) return;
    for (const s of swords) {
      const h = s0.held.get(s.type);
      if (!h) continue;
      const a = st(h.ws.role);
      // Community-sourced: the sword is kept ("mang về máy chủ thật"), so the type is recorded on the role.
      a.wins++;a.sword = s.type;
      // Captured: whoever holds Thần Kiếm at the whistle becomes "Thiên Hạ Đệ Nhất" until the next session ends.
      if (s.type === 1) a.champion = now();
      if (online(h.ws)) notice(h.ws,`Kết thúc Hoa Sơn Luận Kiếm — bạn giữ ${s.name}`
        +(s.type===1?', trở thành Thiên Hạ Đệ Nhất!':'!'),0);
    }
    s0.held.clear();
    for (const s of swords) despawn(s);
    for (const ws of [...s0.inside]) leave(ws);
    session = null;
    save();
  }
  // `home` has to be sampled before the transfer, or the way back would be scene 20197 itself.
  function join(ws,home = {scene:ws.role.scene,x:ws.role.x,y:ws.role.y},counted = true) {
    const a = st(ws.role);
    if (counted) a.runs++;
    a.line = 1;
    session.inside.add(ws);
    session.home.set(ws,home);
    session.joined.set(ws,now());
    session.paid.set(ws,now());
    state(ws);guilds(ws);hud(ws);
    save();
  }
  function leave(ws,home = true) {
    if (!session || !session.inside.has(ws)) return;
    const held = swordHeldBy(ws);
    if (held) drop(held,ws.role.x,ws.role.y);
    const back = session.home.get(ws);
    const a = st(ws.role);
    a.seasonMs += Math.max(0,now()-(session.joined.get(ws)||now()));
    session.inside.delete(ws);session.home.delete(ws);session.joined.delete(ws);
    session.paid.delete(ws);session.pulls.delete(ws);session.fired.delete(ws);
    if (online(ws)) {
      if (home && back && ws.role.scene === SCENE) transfer(ws,back.scene);
      lock(ws,false);state(ws);
    }
    guilds();save();
  }
  // Standing conditions. No quest or dungeon gate (owner rule); the level gate and the open hours are captured,
  // the mount gate is community-sourced and therefore off by default.
  function gate(ws) {
    if (level(ws.role) < MIN_LEVEL) return `Cần đạt cấp ${MIN_LEVEL} mới vào Luận Kiếm Đài liên server.`;
    if (!openAt(now())) return 'Chưa tới giờ Hoa Sơn Luận Kiếm: 21:00-22:00 thứ Hai và thứ Năm.';
    if (cfg.requireMount ?? data.requireMount) {
      const owned = (ws.role.mounts?.list||[]).some(m=>(m.horseId||0) >= (cfg.minMountModel ?? data.minMountModel));
      if (!owned) return 'Cần có thú cưỡi Viêm Báo trở lên mới vào Luận Kiếm Đài.';
    }
    return null;
  }
  function pull(ws,objectId) {
    if (!inside(ws)) return;
    const s = swords.find(v=>v.entityId===objectId);
    const e = s && session.ground.get(s.type);
    if (!s || !e) {notice(ws,'Hiên Viên Kiếm này đang có người giữ.');return;}
    if (cheb(ws.role.x,ws.role.y,e.x,e.y) > PULL_RANGE) {notice(ws,'Hãy tới gần Hiên Viên Kiếm hơn.');return;}
    if (swordHeldBy(ws)) {notice(ws,'Bạn đang giữ một thanh Hiên Viên Kiếm khác.');return;}
    const already = session.pulls.get(ws);
    if (already && already.until > now()) return;
    // Sampled: taking a sword someone has already carried this session is slower than lifting a fresh one.
    // Capped at the client's own 15 s auto-hide for the lock bar, or it would close before the pull lands.
    const ms = Math.min(LOCK_GRACE,e.touched ? cfg.pullStealMs : cfg.pullMs);
    session.pulls.set(ws,{type:s.type,until:now()+ms});
    lock(ws,true,Math.ceil(ms/1000),'Đang rút '+s.name);
  }
  function take(ws,s) {
    const e = session.ground.get(s.type);
    if (!e) return;
    despawn(s);
    const a = st(ws.role);
    a.pulls++;
    session.held.set(s.type,{ws,name:ws.role.name,x:ws.role.x,y:ws.role.y,since:now()});
    lock(ws,false);
    notice(ws,`Bạn đã rút được ${s.name}!`,0);
    for (const peer of session.inside) if (peer !== ws && online(peer))
      notice(peer,`${ws.role.name} đã rút được ${s.name}.`);
    guilds();hud(ws);save();
  }

  // --- cannons -----------------------------------------------------------------------
  function buy(ws,c,count) {
    const a = st(ws.role);
    if (ws.role.scene !== SCENE) {notice(ws,'Chỉ mua được đạn ngay tại pháo trong Luận Kiếm Đài.');return;}
    if (!Number.isInteger(count) || count < 1 || count > cfg.cannonMaxBuy) return;
    const have = a.ammo[c.ammo]||0;
    if (have+count > cfg.ammoCap) {notice(ws,`Chỉ mang được tối đa ${cfg.ammoCap} viên đạn.`);return;}
    const cost = c.price*count;
    if ((ws.role.copper||0) < cost) {notice(ws,`Không đủ đồng: cần ${cost}.`);return;}
    ws.role.copper -= cost;
    ledger.sink(ws.role, 'activity', cost);
    a.ammo[c.ammo] = have+count;
    save();
    send(ws,S.cannonBuy,w=>w);
  }
  function fire(ws,c,x,y) {
    const refuse = text => send(ws,S.cannonResult,w=>w.u8(0).str(text));
    if (!inside(ws)) return refuse('Chỉ dùng được pháo trong Luận Kiếm Đài.');
    if (cheb(ws.role.x,ws.role.y,c.x,c.y) > CANNON_RANGE) return refuse('Hãy đứng cạnh pháo rồi khai hoả.');
    const a = st(ws.role);
    if ((a.ammo[c.ammo]||0) < 1) return refuse('Hết đạn, hãy mua thêm.');
    const last = session.fired.get(ws)||0;
    if (now()-last < cfg.cannonCooldownMs)
      return refuse(`Pháo còn hồi ${Math.ceil((cfg.cannonCooldownMs-(now()-last))/1000)} giây.`);
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= data.w || y >= data.h)
      return refuse('Toạ độ bắn không hợp lệ.');
    a.ammo[c.ammo]--;session.fired.set(ws,now());
    // Sampled: `miss` is the scatter radius, `scope` the blast radius, `damage` a percentage of max HP —
    // the percentage reading is captured from the panel's own wording ("Giảm $0% SL tối đa").
    const off = n => Math.round((random()*2-1)*n);
    const tx = Math.max(0,Math.min(data.w-1,x+off(c.miss))),ty = Math.max(0,Math.min(data.h-1,y+off(c.miss)));
    const hits = [],dead = [];
    for (const peer of session.inside) {
      if (peer === ws || !online(peer)) continue;
      if (cheb(peer.role.x,peer.role.y,tx,ty) > c.scope) continue;
      if (peer.role.combat?.hp === 0) continue;          // already down: no second death
      const amount = Math.max(1,Math.floor(hpMax(peer)*c.damage/100));
      // hurt(victim, amount, shooter), the same order as arena's dep. A hurt that returns nothing still
      // reports the kill through the victim's HP reaching 0.
      const died = hurt ? (hurt(peer,amount,ws) === true || peer.role.combat?.hp === 0) : false;
      hits.push(peer.role.name);
      if (died) dead.push(peer.role.name);
    }
    send(ws,S.cannonResult,w=>{
      w.u8(1).i32(c.ammo).i16(tx).i16(ty).i16(0).u16(hits.length);
      for (const name of hits) w.str(name);
      w.u16(dead.length);
      for (const name of dead) w.str(name);
    });
    save();
  }

  // --- tick --------------------------------------------------------------------------
  // One global step, not per socket: gameplay's tick calls this for every client.
  function step() {
    const t = now();
    if (t-stepped < cfg.stepMs) return;
    stepped = t;
    if (!session && openAt(t)) open();
    if (!session) return;
    if (!openAt(t) || session.until <= t) {close();return;}
    // Anyone who walked, warped or died out of the scene stops counting.
    for (const ws of [...session.inside])
      if (!online(ws) || !ws.role || ws.role.scene !== SCENE) leave(ws,false);
    for (const [ws,p] of [...session.pulls]) {
      if (!session.inside.has(ws)) {session.pulls.delete(ws);continue;}
      if (p.until > t) continue;
      session.pulls.delete(ws);
      const s = swordOf(p.type),e = s && session.ground.get(s.type);
      if (!e || cheb(ws.role.x,ws.role.y,e.x,e.y) > PULL_RANGE) {lock(ws,false);continue;}
      take(ws,s);
    }
    // Holders carry their sword, so the HUD marker follows them.
    for (const [,h] of session.held) {h.x = h.ws.role.x;h.y = h.ws.role.y;}
    let dirty = false;
    for (const ws of session.inside) {
      const paid = session.paid.get(ws)||t;
      const seconds = Math.floor((t-paid)/1000);
      if (seconds <= 0) continue;
      session.paid.set(ws,paid+seconds*1000);
      const own = swordHeldBy(ws);
      const exp = perSecond(ws)*seconds;
      const gain = {exp,prestige:own?Math.floor(cfg.holdPrestigePerMinute*seconds/60):0};
      pay(ws.role,gain);
      // Community-sourced: holding a sword, not killing, is what accrues the accumulated score.
      if (own) st(ws.role).score += own.score*seconds;
      dirty = true;
    }
    if (t-session.shown >= cfg.hudEveryMs) {
      session.shown = t;
      for (const ws of session.inside) if (online(ws)) hud(ws);
    }
    if (dirty) save();
  }

  // --- inbound -----------------------------------------------------------------------
  function handle(ws,id,b) {
    if (id === C.honor) {                                 // declared by the client, never sent by this build
      if (!ws.ready || !ws.role) return true;
      const row = board().find(x=>x.r.id===ws.role.id),a = st(ws.role);
      const count = row ? honorFor(row.rank) : 0;
      if (count > 0 && a.honorDay !== dayKey(now())) {
        a.honorDay = dayKey(now());a.honor += count;
        if (cfg.honorItem && grant) grant(ws.role,cfg.honorItem,count);
        notice(ws,`Nhận ${count} Lệnh Bài Vinh Dự.`,0);
        save();
      } else notice(ws,'Hôm nay không còn Lệnh Bài Vinh Dự để nhận.');
      myRank(ws);
      return true;
    }
    if (id === C.rank) {
      if (!ws.ready || !ws.role) return true;
      if (b.length < 2 || b.readUInt16BE(0)+2 !== b.length) throw Error('huashan rank length');
      rank(ws,reader(b).str().slice(0,32));
      return true;
    }
    if (SIZES[id] === undefined) return false;
    if (!ws.ready || !ws.role) return true;
    if (b.length !== SIZES[id]) throw Error('huashan packet length');
    const q = reader(b);
    if (id === C.lines) {lines(ws);return true;}
    if (id === C.myRank) {myRank(ws);return true;}
    if (id === C.ask) {
      q.u8();q.end();
      const bad = gate(ws);
      if (bad) {notice(ws,bad);return true;}
      if (inside(ws)) {notice(ws,'Bạn đang ở trong Luận Kiếm Đài.');return true;}
      // kind 2/3 need a guild leader already on another line; with one line there is never another one.
      confirm(ws,ASK_PLAIN);
      return true;
    }
    if (id === C.enter) {
      q.u8();q.end();
      if (inside(ws)) {state(ws);return true;}
      const bad = gate(ws);
      if (bad) {notice(ws,bad);return true;}
      if (!session) open();
      const home = {scene:ws.role.scene,x:ws.role.x,y:ws.role.y};
      if (ws.role.scene !== SCENE && !transfer(ws,SCENE)) {notice(ws,'Chưa thể truyền tống lúc này.');return true;}
      join(ws,home);
      notice(ws,'Vào Luận Kiếm Đài — giữ Hiên Viên Kiếm để tích điểm!',0);
      return true;
    }
    if (id === C.leave) {q.end();leave(ws);return true;}
    if (id === C.pull) {const object = q.u32();q.end();pull(ws,object);return true;}
    if (id === C.cannonInfo) {
      const c = cannonOf(q.i32());q.end();
      if (c) cannonInfo(ws,c);
      return true;
    }
    if (id === C.cannonBuy) {
      const c = cannonOf(q.i32()),count = q.i32();q.end();
      if (c) buy(ws,c,count);
      return true;
    }
    if (id === C.cannonFire) {
      const c = cannonOf(q.i32()),x = q.i16(),y = q.i16();q.end();
      if (c) fire(ws,c,x,y);
      return true;
    }
    return false;
  }

  return {
    handle,
    // A player who disconnected inside the battlefield logs back in there, so put them on the roster again
    // rather than leaving them standing in a scene that pays nothing.
    login(ws) {
      st(ws.role);
      if (session && ws.role.scene === SCENE && !inside(ws) && !gate(ws)) {
        join(ws,{scene:data.portal.target,x:0,y:0},false);   // the scene's only portal leads to 20002
        return;
      }
      state(ws);
    },
    tick: step,
    logout(ws) {leave(ws,false);},
    // The coordinator calls this from gameplay's PvP death path, like arena.kill.
    kill(killer,victim) {
      if (!session || !inside(killer) || !inside(victim) || killer === victim) return false;
      const a = st(killer.role);
      // LOCAL: the same killer scores off the same victim at most once per killRepeatMs, so two players
      // trading deaths cannot farm score and danh vọng. The sword still drops on every kill.
      const pair = killer.role.id+':'+victim.role.id,last = session.killed.get(pair);
      const repeatMs = cfg.killRepeatMs ?? KILL_REPEAT_MS;
      if (last === undefined || now()-last >= repeatMs) {
        session.killed.set(pair,now());
        // Captured: "Đánh bại người chơi khác được điểm Danh vọng" (hslk.json rules canvas).
        a.score += cfg.killScore;
        pay(killer.role,{exp:0,prestige:cfg.killPrestige});
      }
      const held = swordHeldBy(victim);
      if (held) {
        drop(held,victim.role.x,victim.role.y);
        for (const ws of session.inside) if (online(ws)) notice(ws,`${held.name} đã rơi xuống đất!`);
      }
      if (online(killer)) hud(killer);
      save();
      return true;
    },
    state: st,
    inLine: ws => inside(ws),
    lines,
    // NPC 1680 "Ngự Sứ" in Tương Dương, function 29: the client turns that click into C2600.
    registrar: REGISTRAR,
    scene: SCENE,
    opcodes: {C,S,SIZES},
  };
};
module.exports.SIZES = SIZES;
module.exports.balance = balance;
module.exports.data = data;
module.exports.schedule = {days:DAYS,from:FROM,to:TO};

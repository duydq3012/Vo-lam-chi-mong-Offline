// Private dungeon copies (phó bản). Protocol read out of the client's `instance` module (main.js,
// build 7c1bebf98598): opcode tables `qo` (C→S) and `bo` (S→C), readers CU/EU/SU/LU.
//   C650 List    i32 npcId                                  → S670 List
//   C651 Enter   i32 npcId, i32 mapId, u8 mode (1 thường, 3 Phó Bản Lệnh), u8 muc
//   C652 Reply   i32 askId, u8 1 đồng ý / 2 từ chối
//   C654 Portal  i16 x, i16 y   (sent by the client next to a port announced in S678 without flag 2)
//   S670 List    i32 npcId, u8 n × {i32 id, i32 mapId, str name, str tag, u32 tagColor, u16 levelMin,
//                u16 levelMax, u8 team, u8 rewardGrade, u16 entered, u16 max, u8 lenh, u8 flags
//                (1 vào được, 2 đã mở), str openTime, str des, u8 n × {i32 id, i32 count, str name}}
//   S671 Ask     i32 id, str name, u16 levelMin, u8 rewardGrade, u8 seconds, i32 leader, u8 head,
//                str guild, u16 max, u8 n × {i32 id, str name, u16 level, u8 party, u8 status}
//   S672 Status  i32 roleId, u8 status (1 đồng ý, 2 từ chối, 3 chưa trả lời)
//   S673 Countdown i32 askId, u8 seconds      S674 Fail str
//   S675 State   i32 id (0 = rời phó bản), str name, i32 elapsedMs, i32 lifeMs, u8 flags (1 dừng giờ,
//                4 đếm BOSS), u16 round, u16 rounds, i32 killed, i32 total, str goal, str hint
//   S678 Ports   i32 sceneId, u8 n × {i32 id, i16 x, i16 y, str name, u8 flags (1 mở, 2 không tự vào)}
// The NPC menu (S320, chunk-2VQ6R7QO `pe`) carries function 16 (`vU`), which opens the list panel.
// The protocol scene id never changes; each copy is a world place key `<scene>#<run>` (world.cjs).
// Catalog and every number in it: server/data/instances.json (local rules are marked there).
const events = require('../monitoring/event-log.cjs');
const catalog = require('../../data/instances.json');
const OP = { list: 650, enter: 651, reply: 652, portal: 654, talk: 300, portalCore: 10051, travel: 2041 };
const S = { menu: 320, list: 670, ask: 671, status: 672, countdown: 673, fail: 674, state: 675, ports: 678, notice: 112 };
const MODE_LENH = 3, GUARDS = new Set([2456, 2457]);

module.exports = function instances({ send, clients, save, world, scenes, collision, team = () => null,
  actors = () => null, drop = () => {}, reward = () => 0, refresh = () => {}, stop = () => {}, alive = () => true,
  data = catalog, now = () => Date.now() }) {
  // Only offer dungeons whose every floor scene is actually loaded, so a chain that lives in an
  // optional scene layer (e.g. Tàng Kinh Các, build 29ee050459b0) is dropped cleanly when absent.
  const npc = data.npc, defs = data.dungeons.filter(d => d.floors.every(f => scenes.has(f)));
  const byMap = new Map(defs.map(d => [d.floors[0], d]));
  const floorScenes = new Set(defs.flatMap(d => d.floors));
  const runs = new Map(), asks = new Map();
  let nextRun = 1, nextAsk = 1, swept = 0;
  // LOCAL rule: how long a copy waits for a member who dropped out without using the exit.
  const grace = (data.rejoinGraceSecs ?? 120) * 1000;
  const notice = (ws, text) => send(ws, S.notice, w => w.u8(1).str(text));
  const fail = (ws, text) => send(ws, S.fail, w => w.str(text));
  const online = id => [...clients].find(p => p.readyState === 1 && p.role?.id === id);
  const near = (r, x, y, n) => Math.max(Math.abs(r.x - x), Math.abs(r.y - y)) <= n;
  const day = () => { const d = new Date(now()); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
  function daily(r) {
    // The client: "Số lượng tiêu hao sẽ bắt đầu tính lại vào 24:00" — counts reset at local midnight.
    if (r.instanceDaily?.day !== day()) r.instanceDaily = { day: day(), counts: {} };
    return r.instanceDaily.counts;
  }
  function walkable(sceneId, origin, avoid, min) {
    const grid = collision?.maps?.get(sceneId), scene = scenes.get(sceneId);
    if (!grid || !scene) return { x: origin.x, y: origin.y };
    for (let radius = 0; radius <= 30; radius++)
      for (let dx = -radius; dx <= radius; dx++) for (let dy = -radius; dy <= radius; dy++) {
        const x = origin.x + dx, y = origin.y + dy;
        if (x < 0 || y < 0 || x >= scene.w || y >= scene.h || grid.solid(x, y)) continue;
        if (avoid.some(p => near({ x, y }, p.x, p.y, min - 1))) continue;
        return { x, y };
      }
    return { x: origin.x, y: origin.y };
  }
  const exits = (def, sceneId) => (scenes.get(sceneId)?.trans || []).filter(t => !def.floors.includes(t.target));
  // The closed gate to the next floor for floor index `i`. `nexts` (one [x,y] per floor, null on the
  // last) wins over a single uniform `next`; both are the enable:false next-floor portals from
  // volamcm/scenes.json. Thiên Quan uses a uniform next; Doanh Trại/Tàng Kinh Các vary by floor.
  const nextAt = (def, i) => def.nexts ? (Array.isArray(def.nexts[i]) ? { x: def.nexts[i][0], y: def.nexts[i][1] } : null) : (def.next || null);
  // Every next-floor gate of floor `i`: the catalogued one first, then any other portal of the floor
  // scene that leads to the next floor (Mê Cung floors carry a second one at (116,28)). The client
  // treats an unannounced portal as open, so each of them must be announced and must work.
  function gates(def, i) {
    const main = nextAt(def, i), to = def.floors[i + 1];
    if (!main || to === undefined) return [];
    const extra = (scenes.get(def.floors[i])?.trans || []).filter(t => t.target === to && !near(t, main.x, main.y, 1));
    return [main, ...extra.map(t => ({ x: t.x, y: t.y }))];
  }
  // Players arrive two tiles clear of the floor's portals, next to the way out.
  function arrival(def, sceneId, nextPoint) {
    const portals = [...(scenes.get(sceneId)?.trans || []), ...(nextPoint ? [nextPoint] : [])];
    const scene = scenes.get(sceneId), origin = exits(def, sceneId)[0] || { x: Math.floor((scene?.w || 2) / 2), y: Math.floor((scene?.h || 2) / 2) };
    return walkable(sceneId, origin, portals, 2);
  }
  const npcHome = () => ({ scene: npc.scene, ...walkable(npc.scene, scenes.get(npc.scene)?.npcs?.find(n => n.id === npc.id) || { x: 0, y: 0 }, [], 0) });

  // ── Borrowed floors (LOCAL rule, see `floorMonsters` in instances.json) ──────────────────────────
  // A floor the verified data leaves empty takes the monster mix of another floor: `from` is either a
  // floor of the same chain (verified or itself borrowed) or, for a chain with no data at all, a
  // verified scene in the same level band. Only cfgId/name/model and the mix come from the source
  // (via the verified gameplay/monsters.cjs pipeline); counts follow the walkable area, positions are
  // a BFS over the target floor's own VMAP, and the difficulty ramp is local.
  const borrowSpecs = new Map();
  for (const d of defs) for (const [scene, spec] of Object.entries(d.floorMonsters || {}))
    if (spec?.source === 'local-borrowed' && d.floors.includes(Number(scene))) borrowSpecs.set(Number(scene), { def: d, spec });
  const walkCache = new Map(), borrowCache = new Map();
  function walkArea(sceneId) {
    if (!walkCache.has(sceneId)) {
      const g = collision?.maps?.get(sceneId); let n = 0;
      if (g) for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) if (!g.solid(x, y)) n++;
      walkCache.set(sceneId, n);
    }
    return walkCache.get(sceneId);
  }
  // `ramp` on the dungeon wins over the shared `borrowRamp`; 0 / null / false turns it off.
  const rampOf = def => { const r = def.ramp !== undefined ? def.ramp : data.borrowRamp; return r && typeof r === 'object' ? r : null; };
  // The source's mix: one template per distinct verified monster, with how many the source spawns.
  function mixOf(rows) {
    const mix = new Map();
    for (const r of rows) {
      if (!r.cfgId || GUARDS.has(r.cfgId) || !r.model || !(r.maxHp > 0)) continue;
      const key = [r.cfgId, r.name, r.model, r.level, r.maxHp].join('|');
      if (mix.has(key)) mix.get(key).count++;
      else mix.set(key, { row: { cfgId: r.cfgId, name: r.name, model: r.model, level: r.level ?? 0, maxHp: r.maxHp, direction: 0 }, count: 1 });
    }
    return [...mix.values()];
  }
  // { mix, steps, root, from } for a borrowed floor, before the ramp. `steps` counts the floors walked
  // forward from an EARLIER source floor (a later source or another chain adds none).
  function lineage(sceneId, seen = new Set()) {
    const entry = borrowSpecs.get(sceneId);
    if (!entry || seen.has(sceneId)) return null;
    seen.add(sceneId);
    const { def, spec } = entry, from = Number(spec.from);
    let base;
    if (borrowSpecs.has(from)) base = lineage(from, seen);
    else {
      const grid = collision?.maps?.get(from);
      base = grid ? { mix: mixOf(require('./monsters.cjs').spawns(from, grid)), steps: 0, root: from } : null;
    }
    if (!base?.mix.length || !walkArea(sceneId) || !walkArea(from)) return null;
    const i = def.floors.indexOf(sceneId), j = def.floors.indexOf(from);
    const area = data.borrowArea || {}, ratio = walkArea(sceneId) / walkArea(from);
    const scale = Math.min(area.maxScale ?? 2, Math.max(area.minScale ?? 0.5, ratio));
    return { mix: base.mix.map(m => ({ row: m.row, count: Math.max(1, Math.round(m.count * scale)) })),
      steps: base.steps + (j >= 0 && j < i ? i - j : 0), root: base.root, from };
  }
  // Reachable ground of the target floor, the way monsters.cjs places local-walkable spawns: BFS
  // with canStep from the arrival point, three tiles in from the edge, five clear of every portal,
  // NPC and the next-floor gate, eight clear of where players arrive.
  function borrowGround(def, sceneId) {
    const grid = collision.maps.get(sceneId), scene = scenes.get(sceneId), index = def.floors.indexOf(sceneId);
    const next = nextAt(def, index), entry = arrival(def, sceneId, next);
    const anchors = [...(scene.trans || []), ...(scene.npcs || []), ...(next ? [next] : [])];
    if (grid.solid(entry.x, entry.y)) return [];
    const queue = [entry], seen = new Set([entry.y * grid.w + entry.x]), result = [];
    for (let k = 0; k < queue.length; k++) {
      const p = queue[k];
      if (p.x > 2 && p.y > 2 && p.x < grid.w - 3 && p.y < grid.h - 3 && !near(p, entry.x, entry.y, 7)
        && !anchors.some(t => near(p, t.x, t.y, 4))) result.push(p);
      for (const [dx, dy] of [[0, 1], [1, 0], [0, -1], [-1, 0]]) {
        const x = p.x + dx, y = p.y + dy, key = y * grid.w + x;
        if (!seen.has(key) && grid.canStep(p.x, p.y, x, y)) { seen.add(key); queue.push({ x, y }); }
      }
    }
    return result;
  }
  function borrowRows(sceneId) {
    const entry = borrowSpecs.get(sceneId), info = entry && lineage(sceneId);
    if (!info || !collision?.maps?.get(sceneId) || !scenes.get(sceneId)) return null;
    const ramp = rampOf(entry.def), n = ramp ? Math.min(info.steps, ramp.maxFloors ?? Infinity) : 0;
    const rewards = require('./monsters.cjs').rewards;
    const wanted = info.mix.map(m => ({
      row: { ...m.row, level: m.row.level > 0 ? m.row.level + Math.round((ramp?.levelsPerFloor || 0) * n) : m.row.level,
        maxHp: Math.round(m.row.maxHp * (1 + (ramp?.hpPerFloor || 0) * n)) },
      count: m.count + Math.round((ramp?.countPerFloor || 0) * n) }));
    const positions = borrowGround(entry.def, sceneId), totalWanted = wanted.reduce((s, m) => s + m.count, 0), result = [];
    if (!positions.length) return null;
    // Spread across the reachable component (same stepping as monsters.cjs), three tiles apart.
    let step = Math.max(1, Math.floor(positions.length / Math.max(1, totalWanted)));
    const gcd = (a, b) => b ? gcd(b, a % b) : a;
    while (gcd(step, positions.length) !== 1) step++;
    let cursor = 0;
    for (const m of wanted) {
      let missing = m.count;
      for (let attempts = 0; missing > 0 && attempts < positions.length; attempts++) {
        const p = positions[(cursor++ * step) % positions.length];
        if (result.some(r => near(r, p.x, p.y, 2))) continue;
        result.push(rewards({ ...m.row, x: p.x, y: p.y, id: 10000000 + sceneId * 1000 + result.length,
          placement: 'local-borrowed', borrowedFrom: info.from, borrowedRoot: info.root, rampSteps: n }));
        missing--;
      }
    }
    return result.length ? result : null;
  }
  // Fresh rows for one copy of a borrowed floor, or null when the floor keeps its verified spawns.
  function spawns(sceneId) {
    if (!borrowSpecs.has(sceneId)) return null;
    if (!borrowCache.has(sceneId)) borrowCache.set(sceneId, borrowRows(sceneId));
    return borrowCache.get(sceneId)?.map(r => ({ ...r })) || null;
  }

  function warp(ws, scene, point, place) {
    stop(ws);
    if (ws.entity) world.remove(ws.entity);
    ws.entity = null; ws.itemShop = null; ws.place = place; ws.placeAnnounced = false;
    const from = ws.role.scene;
    Object.assign(ws.role, { scene, x: point.x, y: point.y });
    events.emit('scene', ws, { from, to: scene, via: 'instance', place: place?.key });
    ws.ready = false;
    send(ws, 102, w => w.i32(scene).i16(point.x).i16(point.y).u8(0));
    save();
  }
  function floor(run, index) {
    let f = run.floors[index];
    if (!f) {
      const scene = run.def.floors[index];
      f = run.floors[index] = { index, scene, place: { scene, key: `${scene}#${run.id}`, run: run.id, floor: index }, total: null, killed: 0, cleared: false };
    }
    return f;
  }
  function total(f) {
    if (f.total === null) {
      const list = actors(f.place.key);
      if (!list) return 0;
      f.total = [...list.values()].filter(d => d.cfgId && !GUARDS.has(d.cfgId)).length;
      if (!f.total) f.cleared = true;
    }
    return f.total;
  }
  function state(ws) {
    const run = runs.get(ws.place?.run);
    if (!run) { send(ws, S.state, w => w.i32(0)); return; }
    const f = floor(run, ws.place.floor), last = f.index === run.def.floors.length - 1;
    const goal = run.done ? 'Đã vượt ải! Ra cổng để rời phó bản.'
      : f.cleared ? (last ? 'Đã vượt ải!' : 'Tầng đã sạch quái, đi vào cổng để sang tầng sau.')
      : 'Tiêu diệt toàn bộ quái trong phó bản.';
    const multi = run.def.floors.length > 1;
    send(ws, S.state, w => w.i32(run.def.id).str(run.def.name).i32(Math.min(now() - run.start, run.life))
      .i32(run.life).u8(run.done ? 1 : 0).u16(multi ? f.index + 1 : 0).u16(multi ? run.def.floors.length : 0)
      .i32(f.killed).i32(total(f)).str(goal).str(''));
  }
  function ports(ws) {
    const run = runs.get(ws.place?.run);
    if (!run || ws.place.floor >= run.def.floors.length - 1) return;
    const f = floor(run, ws.place.floor), list = gates(run.def, f.index);
    if (!list.length) return;
    const to = scenes.get(run.def.floors[f.index + 1]);
    send(ws, S.ports, w => {
      w.i32(f.scene).u8(list.length);
      list.forEach((g, k) => w.i32(f.scene * 10 + 1 + k).i16(g.x).i16(g.y).str(to?.name || '').u8(f.cleared ? 1 : 0));
    });
  }
  const inside = run => [...run.members].map(online).filter(ws => ws?.place?.run === run.id);
  const onFloor = (run, index) => inside(run).filter(ws => ws.place.floor === index);

  function leave(ws, home = true, text) {
    const r = ws.role, record = r.dungeon, run = runs.get(ws.place?.run);
    run?.members.delete(r.id);
    delete r.dungeon;
    send(ws, S.state, w => w.i32(0));
    if (text) notice(ws, text);
    if (home) { const to = record?.home || npcHome(); warp(ws, to.scene, to, null); }
    else ws.place = null;
    save();
  }
  function destroy(run) {
    runs.delete(run.id);
    for (const ws of inside(run)) leave(ws, true);
    for (const f of run.floors) if (f) drop(f.place.key);
  }
  // `run`: the copy being joined. Going back into a copy the role already entered costs no entry.
  function problem(ws, def, run) {
    const r = ws.role;
    if (ws.place || r.dungeon) return 'đang ở trong phó bản.';
    if (!alive(ws)) return 'đã tử vong.';
    if ((r.level || 1) < def.levelMin) return `cần đạt cấp ${def.levelMin}.`;
    if (!run?.joined.has(r.id) && (daily(r)[def.id] || 0) >= def.daily) return 'đã hết lượt vào hôm nay.';
    return null;
  }
  function join(run, ws, index = 0) {
    const r = ws.role, counts = daily(r);
    if (!run.joined.has(r.id)) counts[run.def.id] = (counts[run.def.id] || 0) + 1;
    run.joined.add(r.id);
    r.dungeon = { run: run.id, id: run.def.id, home: { scene: r.scene, x: r.x, y: r.y } };
    run.members.add(r.id);
    const f = floor(run, index);
    warp(ws, f.scene, arrival(run.def, f.scene, nextAt(run.def, index)), f.place);
  }
  function start(def, members, teamId) {
    const run = { id: nextRun++, def, team: teamId ?? null, start: now(), life: def.lifeMinutes * 60000, floors: [], members: new Set(), joined: new Set(), away: new Map(), done: false, closeAt: 0 };
    runs.set(run.id, run);
    for (const ws of members) join(run, ws);
    return run;
  }

  function list(ws, npcId) {
    const counts = daily(ws.role);
    send(ws, S.list, w => {
      w.i32(npcId).u8(defs.length);
      for (const d of defs)
        w.i32(d.id).i32(d.floors[0]).str(d.name).str('').u32(0).u16(d.levelMin).u16(0).u8(0).u8(0)
          .u16(counts[d.id] || 0).u16(d.daily).u8(0).u8(3).str(d.openTime || 'Cả ngày').str(d.des || '').u8(0);
    });
  }
  function enter(ws, npcId, mapId, mode) {
    const r = ws.role, def = byMap.get(mapId), npcRow = scenes.get(npc.scene)?.npcs?.find(n => n.id === npc.id);
    if (!def || npcId !== npc.id || r.scene !== npc.scene || !npcRow || !near(r, npcRow.x, npcRow.y, 8)) return fail(ws, 'Hãy đến gặp Truyền Tống ở Tương Dương để vào phó bản.');
    if (mode === MODE_LENH) return fail(ws, 'Phó bản này không thể dùng Phó Bản Lệnh để vào');
    if ([...asks.values()].some(a => a.members.includes(r.id))) return fail(ws, 'Đang chờ đội xác nhận vào phó bản.');
    const t = team(ws);
    // A teammate already inside, or a copy this role was in before a reconnect or a town revive:
    // join it on the floor the team has reached (a returning member on the furthest floor opened).
    const running = [...runs.values()].find(run => run.def === def && !run.done
      && ((t && run.team === t.id && run.members.size) || run.joined.has(r.id)));
    if (running) {
      const issue = problem(ws, def, running);
      if (issue) return fail(ws, `${r.name} ${issue}`);
      const back = running.joined.has(r.id) ? running.floors.length - 1 : 0;
      return join(running, ws, Math.max(...inside(running).map(p => p.place.floor), back));
    }
    const party = t ? t.members.map(online).filter(p => p?.ready && p.role.scene === r.scene) : [ws];
    if (t && t.leader !== r.id && party.length > 1) return fail(ws, 'Ngươi không phải đội trưởng, không thể truyền tống phó bản');
    const members = [ws, ...party.filter(p => p !== ws)];
    for (const p of members) { const issue = problem(p, def); if (issue) return fail(ws, `${p.role.name} ${issue}`); }
    if (members.length === 1) return start(def, members, t?.id);
    const ask = { id: nextAsk++, def, team: t.id, leader: r.id, members: members.map(p => p.role.id),
      status: new Map(members.map(p => [p.role.id, p === ws ? 1 : 3])), until: now() + data.askSecs * 1000, go: 0 };
    asks.set(ask.id, ask);
    for (const p of members) send(p, S.ask, w => {
      w.i32(ask.id).str(def.name).u16(def.levelMin).u8(0).u8(data.askSecs).i32(r.id).u8(r.head || 0).str('').u16(def.daily).u8(members.length);
      for (const m of members) w.i32(m.role.id).str(m.role.name).u16(m.role.level || 1).u8(m.role.party || 0).u8(ask.status.get(m.role.id));
    });
  }
  function cancelAsk(ask, text) {
    asks.delete(ask.id);
    for (const id of ask.members) { const p = online(id); if (p) fail(p, text); }
  }
  function reply(ws, askId, yes) {
    const ask = asks.get(askId), id = ws.role.id;
    if (!ask || !ask.members.includes(id) || ask.go || ask.status.get(id) !== 3) return;
    ask.status.set(id, yes ? 1 : 2);
    for (const m of ask.members) { const p = online(m); if (p) send(p, S.status, w => w.i32(id).u8(yes ? 1 : 2)); }
    if (!yes) return cancelAsk(ask, `${ws.role.name} từ chối vào phó bản.`);
    if ([...ask.status.values()].every(v => v === 1)) {
      ask.go = now() + data.countdownSecs * 1000;
      for (const m of ask.members) { const p = online(m); if (p) send(p, S.countdown, w => w.i32(ask.id).u8(data.countdownSecs)); }
    }
  }
  function launch(ask) {
    asks.delete(ask.id);
    const leader = online(ask.leader);
    if (!leader?.ready) return cancelAsk(ask, 'Đội trưởng đã rời đi, hủy vào phó bản.');
    const members = ask.members.map(online).filter(p => p?.ready && p.role.scene === leader.role.scene && !problem(p, ask.def));
    if (!members.includes(leader)) return cancelAsk(ask, 'Đội trưởng không thể vào phó bản lúc này.');
    for (const id of ask.members) if (!members.some(p => p.role.id === id)) { const p = online(id); if (p) fail(p, 'Không thể vào phó bản lúc này.'); }
    start(ask.def, members, ask.team);
  }

  function advance(ws, run) {
    const f = floor(run, ws.place.floor);
    if (!f.cleared) { notice(ws, 'Cổng chưa mở. Hãy tiêu diệt hết quái trên tầng này.'); return; }
    const next = floor(run, f.index + 1);
    warp(ws, next.scene, arrival(run.def, next.scene, nextAt(run.def, next.index)), next.place);
  }
  function portal(ws, x, y) {
    const run = runs.get(ws.place.run), r = ws.role;
    if (!run || !ws.ready) return;
    const last = ws.place.floor >= run.def.floors.length - 1;
    if (!last && gates(run.def, ws.place.floor).some(g => near({ x, y }, g.x, g.y, 1) && near(r, g.x, g.y, 1))) return advance(ws, run);
    const exit = exits(run.def, r.scene).find(t => near({ x, y }, t.x, t.y, 1) && near(r, t.x, t.y, 1));
    if (exit) leave(ws, true, 'Đã rời phó bản.');
  }
  function complete(run) {
    run.done = true; run.closeAt = now() + data.closeAfterClearSecs * 1000;
    for (const ws of inside(run)) {
      const levels = reward(ws.role, run.def.reward?.exp || 0, run.def.reward?.copper || 0, 'activity');
      refresh(ws, levels);
      notice(ws, `Vượt phó bản ${run.def.name}: +${run.def.reward?.exp || 0} EXP, +${run.def.reward?.copper || 0} đồng.${levels ? ` Đạt cấp ${ws.role.level}!` : ''} Phó bản đóng sau ${data.closeAfterClearSecs} giây.`);
    }
    save();
  }
  function clear(run, f) {
    f.cleared = true;
    if (f.index === run.def.floors.length - 1) complete(run);
    for (const ws of run.done ? inside(run) : onFloor(run, f.index)) { state(ws); ports(ws); }
  }
  // gameplay calls this instead of scheduling a respawn: dungeon monsters stay dead.
  function killed(d) {
    const [, id] = String(d.dungeon).split('#'), run = runs.get(Number(id));
    const f = run?.floors.find(x => x?.place.key === d.dungeon);
    if (f && !f.cleared && d.cfgId && !GUARDS.has(d.cfgId)) {
      f.killed++;
      if (f.killed >= total(f)) clear(run, f);
      else for (const ws of onFloor(run, f.index)) state(ws);
    }
    // The client drops corpses after 3 s; leave the world the same way.
    const timer = setTimeout(() => world.remove(d.entity), 3000); timer.unref?.();
  }

  function sweep() {
    const t = now();
    for (const ask of [...asks.values()]) {
      if (ask.go && t >= ask.go) launch(ask);
      else if (!ask.go && t >= ask.until) cancelAsk(ask, 'Hết thời gian xác nhận vào phó bản.');
    }
    for (const run of [...runs.values()]) {
      for (const id of [...run.members]) {
        const ws = online(id);
        // Logged out (login() relocates) or back in town after a reconnect: the membership holds the
        // copy open for rejoinGraceSecs so the player can walk back in through the NPC.
        if (!ws || ws.place?.run !== run.id) {
          if (!run.away.has(id)) run.away.set(id, t);
          if (t - run.away.get(id) >= grace) { run.members.delete(id); run.away.delete(id); }
          continue;
        }
        run.away.delete(id);
        // Left by another route (town revive, travel, admin): keep them where they are, and keep the
        // membership for the same grace period.
        if (ws.role.scene !== ws.place.scene) { leave(ws, false); run.members.add(id); run.away.set(id, t); }
      }
      if (!run.members.size) destroy(run);
      else if (t >= run.start + run.life) { for (const ws of inside(run)) leave(ws, true, 'Hết thời gian phó bản.'); destroy(run); }
      else if (run.done && t >= run.closeAt) { for (const ws of inside(run)) leave(ws, true, 'Phó bản đã đóng.'); destroy(run); }
    }
  }
  function tick(ws) {
    if (now() - swept >= 250) { swept = now(); sweep(); }
    if (ws?.ready && ws.place && !ws.placeAnnounced && runs.has(ws.place.run)) {
      ws.placeAnnounced = true;
      const run = runs.get(ws.place.run), f = floor(run, ws.place.floor);
      // Every catalogued floor now spawns monsters (verified or borrowed), so its gate opens only when
      // they are all dead. Fallback only: a floor that still ends up with none (terrain missing,
      // placement found no ground) is clear on arrival, and on the final floor finishes the run.
      total(f);
      if (!f.resolved && f.total === 0) { f.resolved = true; clear(run, f); }
      state(ws); ports(ws);
    }
  }
  // Before the first S102 of a login: nobody wakes up inside a dungeon copy.
  function login(r) {
    const home = r.dungeon?.home || (floorScenes.has(r.scene) ? npcHome() : null);
    delete r.dungeon;
    if (home) Object.assign(r, { scene: home.scene, x: home.x, y: home.y });
  }
  function handle(ws, id, b) {
    const r = ws.role;
    if (id === OP.talk) {
      if (b.length !== 4 || b.readInt32BE(0) !== npc.id || r.scene !== npc.scene) return false;
      const row = scenes.get(npc.scene)?.npcs?.find(n => n.id === npc.id);
      if (!ws.ready || !row || !near(r, row.x, row.y, 8)) return false;
      send(ws, S.menu, w => w.i32(npc.id).i32(row.icon || 0).i32(0).u8(1).i32(npc.func).str(npc.funcName).u8(0).u8(0).u8(0).u8(1).u8(0));
      return true;
    }
    if (id === OP.list) { if (ws.ready) list(ws, b.readInt32BE(0)); return true; }
    if (id === OP.enter) { if (ws.ready) enter(ws, b.readInt32BE(0), b.readInt32BE(4), b[8]); return true; }
    if (id === OP.reply) { reply(ws, b.readInt32BE(0), b[4] === 1); return true; }
    const here = ws.place && ws.place.scene === r.scene;
    if (id === OP.portal || (id === OP.portalCore && here)) { if (here) portal(ws, b.readInt16BE(0), b.readInt16BE(2)); return true; }
    if (id === OP.travel && floorScenes.has(b.readInt32BE(0))) { notice(ws, 'Hãy vào phó bản qua Truyền Tống ở Tương Dương.'); return true; }
    return false;
  }
  return { handle, tick, sweep, login, killed, spawns, runs, asks, floorScenes, catalog: data };
};

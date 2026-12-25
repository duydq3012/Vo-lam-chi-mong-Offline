// Về thành mua thuốc: while treo máy runs in the open field (plain auto, self-play or a Trợ Chiến mode)
// and "tự uống thuốc máu / nội lực" is ticked, a bag that runs low on those potions sends the character to
// town, to the drug merchant, buys a stock and brings it back to the spot it left, where treo máy resumes.
// No original table drives this (the client only has "hết thuốc máu: về thành và dừng"), so every number
// below is LOCAL:
//   LOW            potions left (of that kind) that start a run
//   STOCK          how many to buy, limited by copper and bag room
//   MAX_UNIT       the dearest potion considered (keeps Huyết Sâm and other luxury drugs out)
//   COOLDOWN_MS    pause after a run, or after a run that could not buy anything
// Moving between maps is a scene transfer, the same LOCAL rule as Trợ Chiến's spot travel; inside town the
// character walks to the merchant (S1135) and buys after arriving or after WALK_MS.

const LOW = 10, STOCK = 100, MAX_UNIT = 2000;
const COOLDOWN_MS = 120000, FAIL_COOLDOWN_MS = 600000;
const WALK_MS = 30000, SCENE_MS = 20000, NEAR = 4;
const KINDS = [['hp', 'isSupplyHP', 'thuốc máu'], ['mp', 'isSupplyMP', 'thuốc nội lực']];

module.exports = function restock({ send, notice, auto, transfer, dead = () => false, field = () => true,
  choices, seller, buy, town, level = (r) => r.level || 1, defs, now = Date.now }) {
  const dist = (a, x, y) => Math.max(Math.abs(a.x - x), Math.abs(a.y - y));
  const stock = (r, kind) => {
    const ids = new Set(choices[kind].map(([id]) => id));
    return (r.inventory?.slots || []).reduce((n, it) => n + (it.slot >= 100 && ids.has(it.id) ? it.count : 0), 0);
  };
  // The best potion of a kind the town merchant sells that the role may use: highest restore value.
  function pick(r, kind, scene) {
    let best = null;
    for (const [id, value] of choices[kind]) {
      const s = seller(scene, id), d = defs.get(id);
      if (!s || !d || (d.limitGrade || 0) > level(r) || s.def.buyPrice > MAX_UNIT) continue;
      if (!best || value > best.value) best = { id, value, price: s.def.buyPrice, npc: s.npc, name: d.name };
    }
    return best;
  }
  function needs(ws) {
    const c = ws.role.autoConfig;
    if (!c) return [];
    return KINDS.filter(([kind, flag]) => c[flag] && stock(ws.role, kind) < LOW).map(([kind]) => kind);
  }

  function start(ws, kinds, t) {
    const r = ws.role, scene = town(r);
    const goods = kinds.map((kind) => ({ kind, item: pick(r, kind, scene) })).filter((g) => g.item);
    if (!goods.length) { ws.restockAt = t + FAIL_COOLDOWN_MS; return; }
    const cheapest = Math.min(...goods.map((g) => g.item.price));
    if ((r.copper || 0) < cheapest * LOW) {
      notice(ws, `Sắp hết ${KINDS.find(([k]) => k === goods[0].kind)[2]} nhưng không đủ đồng để về thành mua.`);
      ws.restockAt = t + FAIL_COOLDOWN_MS;
      return;
    }
    ws.restock = { phase: 'town', town: scene, goods, back: { scene: r.scene, x: r.x, y: r.y }, until: 0,
      train: !!ws.tc, fighting: !!ws.auto };
    auto.stop(ws);
    notice(ws, 'Sắp hết thuốc: về thành mua thêm rồi quay lại treo máy.');
  }
  function finish(ws, t, text) {
    const s = ws.restock;
    ws.restock = null;
    ws.restockAt = t + COOLDOWN_MS;
    if (text) notice(ws, text);
    // A Trợ Chiến mode finds its own way back to its spot; plain treo máy restarts where it was.
    if (!s.train && s.fighting && ws.role.scene === s.back.scene && !dead(ws)) auto.handle(ws, 1121, Buffer.from([1]));
  }
  function buyAll(ws) {
    const r = ws.role, s = ws.restock, bought = [];
    for (const g of s.goods) {
      const count = Math.min(STOCK, Math.floor((r.copper || 0) / g.item.price));
      if (count < 1) continue;
      let res = buy(ws, g.item.id, count);
      if (!res.ok && res.reason === 'bag') res = buy(ws, g.item.id, Math.min(count, 20));
      if (res.ok) bought.push(`${res.name} (${res.cost} đồng)`);
    }
    return bought;
  }

  function step(ws, t) {
    const s = ws.restock, r = ws.role;
    if (dead(ws)) { ws.restock = null; ws.restockAt = t + COOLDOWN_MS; return; }
    const npc = s.goods[0].item.npc;
    switch (s.phase) {
      case 'town':
        if (r.scene !== s.town && !transfer(ws, s.town)) { finish(ws, t, 'Chưa thể về thành mua thuốc lúc này.'); return; }
        s.phase = 'arrive'; s.until = t + SCENE_MS; return;
      case 'arrive':
        if (r.scene !== s.town || !ws.ready) { if (t > s.until) finish(ws, t, 'Về thành mua thuốc không thành.'); return; }
        send(ws, 1135, (w) => w.i16(npc.x).i16(npc.y));
        s.phase = 'walk'; s.until = t + WALK_MS; return;
      case 'walk': {
        if (dist(r, npc.x, npc.y) > NEAR && t < s.until) return;
        const bought = buyAll(ws);
        notice(ws, bought.length ? 'Đã mua ' + bought.join(', ') + '.' : 'Không mua được thuốc (thiếu đồng hoặc túi đầy).');
        s.phase = 'back'; return;
      }
      case 'back':
        if (r.scene !== s.back.scene && !transfer(ws, s.back.scene)) { finish(ws, t, 'Chưa thể quay lại bãi.'); return; }
        s.phase = 'return'; s.until = t + SCENE_MS; return;
      case 'return':
        if (r.scene !== s.back.scene || !ws.ready) { if (t > s.until) finish(ws, t); return; }
        send(ws, 1135, (w) => w.i16(s.back.x).i16(s.back.y));
        s.phase = 'home'; s.until = t + WALK_MS; return;
      case 'home':
        if (dist(r, s.back.x, s.back.y) > NEAR && t < s.until) return;
        finish(ws, t);
    }
  }

  function tick(ws) {
    if (!ws.ready || !ws.role) return;
    const t = now();
    if (t < (ws.restockNext || 0)) return;
    ws.restockNext = t + 1000;
    if (ws.restock) { step(ws, t); return; }
    if (t < (ws.restockAt || 0) || dead(ws) || !field(ws)) return;
    // Only while treo máy is actually running (or a Trợ Chiến mode that drives it).
    if (!(ws.auto && !ws.auto.paused) && !ws.tc) return;
    const kinds = needs(ws);
    if (kinds.length) start(ws, kinds, t);
  }
  return { tick, active: (ws) => !!ws.restock, needs, LOW, STOCK };
};

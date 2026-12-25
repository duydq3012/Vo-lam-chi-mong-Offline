const cfg = require("../../data/meridian.json");
const ledger = require("../monitoring/economy.cjs");
const branches = [0, 1].map((t) =>
  Array.from({ length: 8 }, (_, i) => {
    const nodes = cfg.nodes.filter((n) => n.tier === t && n.branch === i + 1);
    return {
      award: nodes.find((n) => n.id % 100 === 1),
      nodes: nodes.filter((n) => n.id % 100 !== 1),
    };
  }),
);
function init(r) {
  r.zhenqi ||= { now: 1000, max: 1000000 };
  r.meridian ||= {
    tier: 0,
    process: Array(8).fill(0),
    qihai: Array.from({ length: 8 }, () => ({ done: false, zhufu: 0 })),
    longChauUsed: 0,
    hoThe: false,
    nextActionAt: 0,
  };
  return r.meridian;
}
function done(m, i) {
  return m.process[i] === branches[m.tier][i].award.id;
}
function add(r) {
  const m = init(r),
    sum = Array(7).fill(0),
    apply = (n) => n.add.forEach((v, i) => (sum[i] += v));
  for (let t = 0; t <= m.tier; t++)
    for (let i = 0; i < 8; i++) {
      let b = branches[t][i],
        full = t < m.tier || done(m, i);
      for (const n of b.nodes) if (full || n.id <= m.process[i]) apply(n);
      if (full) apply(b.award);
    }
  for (let i = 0; i < 8; i++)
    if (m.qihai[i].done) {
      let q = cfg.qihai.find((q) => q.id === i + 1);
      sum[0] += q.atk;
      sum[1] += q.def;
      sum[2] += q.crit;
      sum[3] += q.dodge;
      sum[4] += q.hp;
    }
  const pct = m.longChauUsed / cfg.longChauMax;
  [0, 1, 4, 2, 3].forEach(
    (index, i) => (sum[index] += Math.floor(cfg.longChauAdd[i] * pct)),
  );
  return sum;
}
module.exports = function createMeridian({
  send,
  save,
  onChange,
  random = Math.random,
  now = Date.now,
}) {
  function qi(ws) {
    init(ws.role);
    const q = ws.role.zhenqi;
    send(ws, 751, (w) => w.i32(q.now).i32(q.max).u8(0).u16(0).u8(0));
  }
  function state(ws) {
    let r = ws.role,
      m = init(r),
      values = add(r),
      pct = Math.floor((m.longChauUsed * 100) / cfg.longChauMax);
    send(ws, 752, (w) => {
      w.u8(m.tier).u8(8);
      for (const id of m.process) w.u16(id);
      for (const v of values) w.i32(v);
      w.i32(0)
        .u8(m.tier === 1 && m.longChauUsed >= cfg.longChauMax ? 1 : 0)
        .u8(m.hoThe ? 1 : 0)
        .i32(pct);
      for (const v of cfg.longChauAdd)
        w.i32(Math.floor((v * m.longChauUsed) / cfg.longChauMax));
      w.u8(m.hoThe ? 1 : 0)
        .i32(m.longChauUsed)
        .u8(m.tier)
        .u8(8);
      for (const q of m.qihai) w.u8(q.done ? 1 : 0).i32(q.zhufu);
      w.i32(0).u16(0).u8(0);
    });
  }
  function config(ws) {
    send(ws, 750, (w) => {
      w.u8(1).u32(1).u16(cfg.nodes.length);
      for (const n of cfg.nodes) {
        w.u16(n.id).u8(n.tier).u8(n.branch).str(n.name);
        for (const v of n.add) w.i32(v);
        w.i32(n.zhenqi).u16(n.odds).i32(n.itemId).u16(n.itemCount);
      }
      w.u8(cfg.qihai.length);
      for (const q of cfg.qihai)
        w.u8(q.id)
          .str(q.name)
          .i32(q.atk)
          .i32(q.def)
          .i32(q.hp)
          .i32(q.crit)
          .i32(q.dodge)
          .i32(q.maxZhufu)
          .i32(q.zhenqi)
          .f64(q.copper)
          .u16(q.probShow);
      w.u8(cfg.luckStoneMax)
        .i32(cfg.itemLuck)
        .i32(cfg.itemLuckDragon)
        .i32(cfg.itemLongChau)
        .i32(cfg.itemHoThe)
        .i32(cfg.breakZhenqi)
        .u8(cfg.breakLongChau)
        .u16(cfg.longChauMax);
      for (const v of cfg.longChauAdd) w.i32(v);
      w.u8(cfg.items.length);
      for (const it of cfg.items) w.i32(it.id).str(it.name).i32(it.icon);
    });
  }
  function event(ws, kind, node) {
    send(ws, 753, (w) => w.u32(ws.role.id).u8(kind).u16(node).i32(0));
  }
  function result(ws, act, status, a = 0, b = 0) {
    send(ws, 758, (w) => w.u8(1).u8(act).u8(status).i32(a).i32(b));
  }
  function refuse(ws, act, text) {
    send(ws, 112, (w) => w.u8(1).str(text));
    result(ws, act, 2);
    state(ws);
    qi(ws);
  }
  function consume(r, qiCost, coins, items) {
    if (r.zhenqi.now < qiCost) return "Không đủ chân khí.";
    if (r.copper < coins) return "Không đủ tiền đồng.";
    const need = new Map();
    for (const [id, count] of items)
      if (count > 0) need.set(id, (need.get(id) || 0) + count);
    const slots = r.inventory?.slots || [];
    for (const [id, count] of need)
      if (
        slots.filter((it) => it.id === id).reduce((s, it) => s + it.count, 0) <
        count
      )
        return (
          "Không đủ " +
          (cfg.items.find((it) => it.id === id)?.name || "vật phẩm") +
          "."
        );
    r.zhenqi.now -= qiCost;
    r.copper -= coins;
    ledger.sink(r, "upgrade", coins);
    for (const [id, count] of need) {
      let left = count;
      for (const it of slots)
        if (it.id === id) {
          let n = Math.min(left, it.count);
          it.count -= n;
          left -= n;
        }
    }
    if (r.inventory) r.inventory.slots = slots.filter((it) => it.count > 0);
    return null;
  }
  function changed(ws) {
    save();
    qi(ws);
    state(ws);
    onChange(ws);
  }
  // Long Châu fed into Chân Long and the Hộ Thể activation. Both return a refusal text or null.
  function feedLongChau(r, m, count) {
    if (m.tier !== 1 || count < 1 || count > cfg.longChauMax - m.longChauUsed)
      return "Số Long Châu không hợp lệ hoặc chưa mở Chân Long.";
    const error = consume(r, 0, 0, [[cfg.itemLongChau, count]]);
    if (error) return error;
    m.longChauUsed += count;
    return null;
  }
  function activateHoThe(r, m) {
    if (m.tier !== 1 || m.longChauUsed < cfg.longChauMax || m.hoThe)
      return "Chưa đủ điều kiện kích hoạt Chân Long Hộ Thể.";
    const error = consume(r, 0, 0, [[cfg.itemHoThe, 1]]);
    if (error) return error;
    m.hoThe = true;
    return null;
  }
  // C260 use from the bag. The client never sends ops 4/5 (its panel has no button for them), so
  // using the item is the only way a player reaches Long Châu progress and Chân Long Hộ Thể. Long
  // Châu outside Chân Long is left to the generic item path: it is still break material there.
  function use(ws, item) {
    if (item?.id !== cfg.itemLongChau && item?.id !== cfg.itemHoThe) return false;
    const r = ws.role,
      m = init(r);
    if (!ws.ready) return true;
    if (item.id === cfg.itemLongChau && m.tier !== 1) return false;
    const error =
      item.id === cfg.itemLongChau ? feedLongChau(r, m, 1) : activateHoThe(r, m);
    if (error) {
      send(ws, 112, (w) => w.u8(1).str(error));
      return true;
    }
    // LOCAL text: the client has no notice for either use.
    send(ws, 112, (w) =>
      w.u8(0).str(
        item.id === cfg.itemLongChau
          ? "Chân Long hấp thu Long Châu (" + m.longChauUsed + "/" + cfg.longChauMax + ")."
          : "Đã kích hoạt Chân Long Hộ Thể.",
      ),
    );
    changed(ws);
    return true;
  }
  function handle(ws, id, b) {
    if (id === 740) {
      if (b.length !== 5) throw Error("meridian open length");
      if (b[0] !== 1) return false;
      init(ws.role);
      config(ws);
      qi(ws);
      state(ws);
      return true;
    }
    if (id !== 741) return false;
    if (b.length !== 9) throw Error("meridian action length");
    let r = ws.role,
      m = init(r),
      act = b[0],
      a = b.readInt32BE(1),
      extra = b.readInt32BE(5);
    if (!ws.ready) return true;
    if (now() < m.nextActionAt) {
      refuse(ws, act, "Đợi thao tác kinh mạch trước hoàn tất.");
      return true;
    }
    let fail = (text) => {
        refuse(ws, act, text);
        return true;
      },
      error;
    if (act === 1) {
      const n = cfg.nodes.find(
        (n) => n.tier === m.tier && n.id === a && n.id % 100 !== 1,
      );
      if (!n) return fail("Huyệt vị không hợp lệ.");
      const branch = branches[m.tier][n.branch - 1],
        expected = branch.nodes.find((n) => n.id > m.process[n.branch - 1]);
      if (done(m, n.branch - 1) || expected?.id !== a)
        return fail("Cần đả thông huyệt trước theo thứ tự.");
      if (extra < 0 || extra > cfg.luckStoneMax)
        return fail("Số Đồng Nhân không hợp lệ.");
      let items = [];
      if (m.tier === 0 && extra) items.push([cfg.itemLuck, extra]);
      if (m.tier === 1 && n.itemCount)
        items.push([n.itemId || cfg.itemLuckDragon, n.itemCount]);
      error = consume(r, n.zhenqi, 0, items);
      if (error) return fail(error);
      m.nextActionAt = now() + 500;
      event(ws, 1, a);
      if (
        random() * 10000 <
        Math.min(10000, n.odds + (m.tier === 0 ? extra * 500 : 0))
      ) {
        m.process[n.branch - 1] = a;
        if (a === branch.nodes.at(-1).id) {
          m.process[n.branch - 1] = branch.award.id;
          event(ws, 4, a);
        } else event(ws, 2, a);
        result(ws, act, 1, a);
      } else {
        event(ws, 3, a);
        result(ws, act, 0, a);
      }
      changed(ws);
      return true;
    }
    if (act === 2) {
      if (m.tier !== 0 || !branches[0].every((_, i) => done(m, i)))
        return fail("Cần thông đủ tám mạch thường trước khi đột phá.");
      error = consume(r, cfg.breakZhenqi, 0, [
        [cfg.itemLongChau, cfg.breakLongChau],
      ]);
      if (error) return fail(error);
      m.tier = 1;
      m.process = Array(8).fill(0);
      event(ws, 5, 0);
    } else if (act === 3) {
      const q = cfg.qihai.find((q) => q.id === a);
      if (!q || m.tier !== 1 || !done(m, a - 1) || m.qihai[a - 1].done)
        return fail("Cần thông mạch Chân Long tương ứng để nâng Khí Hải.");
      error = consume(r, q.zhenqi, q.copper, []);
      if (error) return fail(error);
      let s = m.qihai[a - 1];
      s.zhufu = Math.min(q.maxZhufu, s.zhufu + 1);
      s.done = s.zhufu >= q.maxZhufu || random() * 10000 < q.probShow;
      result(ws, act, s.done ? 1 : 0, a);
      m.nextActionAt = now() + 500;
      changed(ws);
      return true;
    } else if (act === 4) {
      error = feedLongChau(r, m, a || 1);
      if (error) return fail(error);
    } else if (act === 5) {
      error = activateHoThe(r, m);
      if (error) return fail(error);
    } else return fail("Thao tác kinh mạch không hợp lệ.");
    m.nextActionAt = now() + 500;
    result(ws, act, 1, a);
    changed(ws);
    return true;
  }
  return {
    init,
    add,
    handle,
    use,
    qi,
    state,
    config,
    login: (ws) => {
      qi(ws);state(ws);
      if(ws.role.meridian.completionVisualPending){
        const timer=setTimeout(()=>{if(ws.ready&&ws.readyState===1){event(ws,4,801);delete ws.role.meridian.completionVisualPending;save()}},500);
        timer.unref();
      }
    },
  };
};
module.exports.init = init;
module.exports.add = add;
// Chân Long Hộ Thể: "100% miễn dịch Đạn Chỉ Thần Thông" (58004), per the panel's Hộ Thể text.
// Read without init() so a monster stand-in role is left untouched.
const immuneToDanChi = (r) => r?.meridian?.tier === 1 && !!r.meridian.hoThe;
module.exports.immuneToDanChi = immuneToDanChi;

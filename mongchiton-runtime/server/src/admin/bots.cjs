// Central management of the load-test bots: what they hold and list, handing them stock, taking it off
// the market, and the market plan they poll. Admin and bot-process only: nothing here is sent to players.
// Bots sell for copper only, so no price here is ever in tpoint.
const { AdminError, int } = require('./actions.cjs');
const { isBot } = require('../monitoring/bot-accounts.cjs');
const { itemDefinitions, qualityOf } = require('../gameplay/inventory.cjs');
const equipQuality = require('../gameplay/equip-quality.cjs');
const { isBrokenGear } = require('../gameplay/item-rules.cjs');
const marketPlanConfig = require('../../data/bot-market.json');   // LOCAL, read at call time

const itemById = new Map(itemDefinitions.map(d => [d.id, d]));
const nameOf = id => itemById.get(id)?.name || `#${id}`;
const SEED_MAX = 10000, I32_MAX = 2147483647;
const given = v => v !== undefined && v !== null && v !== '';

// The bot process's plan request. A missing or wrong key (or none configured) looks like no such route.
function planReply(method, key, check, build) {
  if (method !== 'GET' || !check(key)) return { status: 404, body: { ok: false, error: 'unknown route' } };
  return { status: 200, body: build() };
}

function shuffle(list, random) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

function createBots({ roles, online, save, flush, init, grant, recall, refresh, ledger, random = Math.random, now = Date.now }) {
  const bots = () => roles().filter(isBot);
  const stallRows = r => r.stall?.rows || [];

  function view(r) {
    return {
      id: r.id, name: r.name, account: r.account, level: r.level || 1, online: !!online(r), scene: r.scene, copper: r.copper || 0,
      bag: (r.inventory?.slots || []).filter(it => it.slot >= 100).sort((a, b) => a.slot - b.slot)
        .map(it => ({ id: it.id, name: nameOf(it.id), count: it.count || 1, quality: qualityOf(it) || 0, bound: !!it.bind })),
      stall: {
        name: r.stall?.name || '',
        rows: stallRows(r).map(row => ({ id: row.item.id, name: nameOf(row.item.id), count: row.item.count || 1,
          quality: qualityOf(row.item) || 0, copper: row.copper, listedAt: row.at })),
      },
    };
  }

  function list() {
    const all = bots().map(view);
    const items = new Map();
    const entry = id => {
      if (!items.has(id)) items.set(id, { id, name: nameOf(id), held: 0, listings: 0, listed: 0, copper: 0, priced: 0, soldToday: 0, soldTotal: 0 });
      return items.get(id);
    };
    for (const bot of all) {
      for (const it of bot.bag) entry(it.id).held += it.count;
      for (const row of bot.stall.rows) {
        const e = entry(row.id);
        e.listings++; e.listed += row.count;
        if (row.copper > 0) { e.copper += row.copper; e.priced += row.count; }
      }
    }
    const sales = ledger.botSales();
    for (const [id, n] of Object.entries(sales.today)) entry(Number(id)).soldToday = n;
    for (const [id, n] of Object.entries(sales.total)) entry(Number(id)).soldTotal = n;
    return {
      bots: all,
      items: [...items.values()].map(({ copper, priced, ...e }) => ({ ...e, averagePrice: priced ? Math.round(copper / priced) : 0 }))
        .sort((a, b) => b.listings - a.listings || b.held - a.held || a.id - b.id),
      totals: {
        bots: all.length,
        online: all.filter(b => b.online).length,
        copper: all.reduce((n, b) => n + b.copper, 0),
        listings: all.reduce((n, b) => n + b.stall.rows.length, 0),
      },
    };
  }

  // Spreads `count` units over random bots, online ones first. A bot whose bag cannot take its share
  // is passed over for the next one.
  async function seed(b) {
    const itemId = int(b.itemId, 1, I32_MAX, 'Mã vật phẩm');
    const d = itemById.get(itemId);
    if (!d) throw new AdminError('Vật phẩm không có trong danh mục.');
    if (isBrokenGear(d)) throw new AdminError(`${d.name} bị lỗi chỉ số quá lớn, không được phát.`);
    const count = int(b.count, 1, SEED_MAX, 'Số lượng');
    const quality = given(b.quality) ? int(b.quality, 1, 4, 'Màu') : 0;
    if (quality && d.kind !== 2) throw new AdminError('Chỉ trang bị mới chọn được màu.');
    const pool = bots();
    if (!pool.length) throw new AdminError('Chưa có nhân vật bot nào.');
    const wanted = given(b.bots) ? int(b.bots, 1, SEED_MAX, 'Số bot') : 5;
    const n = Math.min(wanted, count, pool.length);
    const order = [...shuffle(pool.filter(r => online(r)), random), ...shuffle(pool.filter(r => !online(r)), random)];
    // Equipment always mints, so every piece takes a slot of its own.
    const mint = d.kind !== 2 ? null : def => quality
      ? { quality, opts: equipQuality.rollLines(def, equipQuality.linesFor(quality), random) }
      : {};
    const got = [];
    let left = count;
    for (const r of order) {
      if (!left || got.length >= n) break;
      const share = Math.ceil(left / (n - got.length));
      init(r);
      if (!grant(r, itemId, share, mint)) continue;
      got.push({ role: r, count: share });
      left -= share;
    }
    if (!got.length) throw new AdminError('Không bot nào còn đủ chỗ trong túi.');
    ledger.itemSource('seed', count - left);
    save();
    await flush();
    for (const { role } of got) { const ws = online(role); if (ws) refresh(ws); }
    return {
      itemId, name: d.name, quality, count: count - left, missing: left,
      given: got.map(({ role, count: share }) => ({ id: role.id, name: role.name, account: role.account, online: !!online(role), count: share })),
    };
  }

  // Takes bot stall rows off the market; the stock goes back to the bag, or by mail when it is full.
  async function recallStock(b) {
    const itemId = given(b.itemId) ? int(b.itemId, 1, I32_MAX, 'Mã vật phẩm') : undefined;
    const from = [];
    for (const r of bots()) {
      if (!stallRows(r).some(row => itemId === undefined || row.item.id === itemId)) continue;
      init(r);
      const items = recall(r, itemId);
      if (items.length) from.push({ id: r.id, name: r.name, items });
    }
    if (from.length) { save(); await flush(); }
    const rows = from.flatMap(v => v.items);
    return { rows: rows.length, mailed: rows.filter(v => v.via === 'mail').length, from };
  }

  // The contract the bot process codes against: change it only together with server/loadtest.
  function marketPlan() {
    const listed = {};
    for (const r of bots()) for (const row of stallRows(r)) listed[row.item.id] = (listed[row.item.id] || 0) + 1;
    return {
      paused: marketPlanConfig.paused === true,
      maxListingsPerBot: marketPlanConfig.maxListingsPerBot,
      items: marketPlanConfig.items.map(({ id, target, price, maxPerBot = 2 }) => ({ id, target, price, maxPerBot })),
      listed,
      updatedAt: now(),
    };
  }

  return { list, seed, recall: recallStock, marketPlan };
}

module.exports = { createBots, planReply };

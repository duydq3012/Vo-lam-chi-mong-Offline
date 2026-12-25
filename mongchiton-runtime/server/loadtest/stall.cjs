// What a merchant bot does with the stall (bày bán): name it, price and list spare items, restock,
// and browse the market.
//
// The bots are a market maker and must not distort the players' economy. They list at the item's value
// plus the stall tax and a small margin, so a price is about the same on every bot's stall. From a
// real player they buy only at or below that value (floor support), out of the process's shared daily
// budget (market.cjs), rarely and at most once per session. Bots never list or pay tpoint.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { S, out } = require('./protocol.cjs');
const actions = require('./actions.cjs');
const { hashed } = require('./plan.cjs');

// All fit the client's name box (18 units, where letters above U+00FF count double).
const STALL_NAMES = Object.freeze([
  'Bán đồ rẻ', 'Hàng xịn giá mềm', 'Shop Tiểu Long', 'Tạp hóa Cô Ba', 'Đồ ngon giá hời', 'Tiệm thuốc rẻ',
  'Ghé xem nha', 'Giá sinh viên', 'Thanh lý đồ cũ', 'Shop Tân Thủ', 'Mua đi chờ chi', 'Kho đồ Lão Tam',
]);
const KEEP_DRUGS = 10;        // potions of one kind a merchant keeps for itself
const LOT = [5, 10];          // potions per listing
const MAX_PRICE = 500000;     // copper, for a whole stack
const PLAYER_CHANCE = 0.05;   // share of market visits that look at a player's stall
const FAIR_FROM_BOT = 1.6;    // a bot's listing is paid up to this times the value
const MARGIN = 0.03;          // net of tax, every listing earns at least 2 % over the value
const SPREAD = 0.06;          // fixed per item, so kinds differ but one kind has one price
const JITTER = 0.01;          // fixed per bot and item
const DEFAULT_TAX = 0.05;
const TAX_REFRESH_MS = 5 * 60000;
const ROOT = path.resolve(__dirname, '../..');
const LIST_REFUSED = /khóa|giới hạn|Tổng giá|đang giao dịch/i;
const BUY_REFUSED = /đã được bán|Không đủ|không đủ chỗ|Không tìm thấy|chính mình|không thể nhận/;

// What one unit is worth in copper, from the shop's buy and sale prices; items with neither (most
// publisher drops) are valued by their level.
function unitValue(def) {
  if (def.buyPrice > 0) return Math.max(def.salePrice || 0, Math.round(def.buyPrice * 0.7));
  if (def.salePrice > 0) return def.salePrice * 2;
  return Math.max(50, (def.limitGrade || 1) * 20);
}

// Each colour above white doubles the value of a piece of equipment.
const colourFactor = (def, quality) => (def.kind === 2 ? 2 ** Math.max(0, (quality || 1) - 1) : 1);
const stackValue = (def, count, quality) => unitValue(def) * count * colourFactor(def, quality);

// The most a bot pays a player for the stack: its value, and for white goods never more than the shop
// asks, so nobody can buy from an NPC and sell to a bot at a profit.
function floorPrice(def, count, quality) {
  const value = stackValue(def, count, quality);
  return def.buyPrice > 0 && colourFactor(def, quality) === 1 ? Math.min(value, def.buyPrice * count) : value;
}

// The stall tax the server takes from a sale, as a fraction. An admin override beats the checkout's
// data file; without either it is 5 %.
function readTax(root = ROOT, env = process.env) {
  const files = [path.join(env.CONFIG_DIR || path.join(root, 'server/storage/config'), 'economy.json'), path.join(root, 'server/data/economy.json')];
  for (const file of files) {
    let tax;
    try { tax = JSON.parse(fs.readFileSync(file, 'utf8')).stallTax; }
    catch (error) {
      if (error.code !== 'ENOENT') console.error('stall tax unreadable:', error.message);
      continue;
    }
    if (typeof tax === 'number' && tax >= 0 && tax <= 1) return tax;   // a fraction: 0.05 = 5 %
  }
  return DEFAULT_TAX;
}

let cachedTax, taxReadAt = 0;
function stallTax() {
  if (cachedTax === undefined || Date.now() - taxReadAt >= TAX_REFRESH_MS) {
    cachedTax = readTax();
    taxReadAt = Date.now();
  }
  return cachedTax;
}

// A stack's asking price: after tax the seller keeps the value plus 2 to 10 %. Rounded up to three
// significant digits. 0 when the stall's price limit is too low to ask that: such a stack is not
// listed, because it would have to go below its value.
function askingPrice(def, count, { quality, account = '', tax = stallTax() } = {}) {
  const spread = hashed(`${def.id}`) * SPREAD + (hashed(`${account}:${def.id}`) * 2 - 1) * JITTER;
  const raw = (stackValue(def, count, quality) * (1 + MARGIN + spread)) / (1 - tax);
  if (raw > MAX_PRICE) return 0;
  const step = 10 ** Math.max(0, Math.floor(Math.log10(raw)) - 2);
  return Math.min(MAX_PRICE, Math.max(1, Math.ceil(raw / step) * step));
}

const isDrug = (def) => def.drugType === 16 || def.drugType === 17;

// Bag stacks the bot may put up: unbound, known, not wanted by one of its quests, and for potions only
// what is above its own reserve. A stack of a plan item (plan.cjs) is offered only while the plan has
// room for it, marked `planned`; nothing is offered while the plan is paused or the stall is full.
function listable(bot) {
  const plan = bot.coordinator?.plan;
  if (plan && (plan.paused || (bot.model.stall?.rows.length ?? 0) >= plan.maxRows)) return [];
  const needed = new Set();
  for (const q of bot.model.quests.values()) if (q.state > 0) for (const o of q.def.objectives) needed.add(o.id);
  const result = [];
  for (const it of bot.model.bag.values()) {
    const def = bot.data.item(it.id);
    if (it.bind || !def || needed.has(it.id)) continue;
    if (plan?.has(it.id)) {
      // The bot does not use plan items, so it keeps no reserve of them.
      if (plan.allows(bot, it.id)) result.push({ it, def, spare: it.count, planned: true });
      continue;
    }
    const spare = isDrug(def) ? it.count - KEEP_DRUGS : it.count;
    if (spare >= (isDrug(def) ? LOT[0] : 1) && askingPrice(def, isDrug(def) ? Math.min(spare, LOT[1]) : it.count, { quality: it.quality, account: bot.account }))
      result.push({ it, def, spare });
  }
  return result;
}

// Puts one stack up, plan items first.
async function listOne(bot, choices = listable(bot)) {
  if (!choices.length) return false;
  const wanted = choices.filter((c) => c.planned);
  const choice = bot.rng.pick(wanted.length ? wanted : choices);
  if (!choice.planned) return putUp(bot, choice, {});
  // Another bot may have taken the item's turn since the choices were made.
  const ticket = bot.coordinator.plan.claim(bot, choice.it.id);
  if (!ticket) return false;
  const outcome = { sent: false, refused: false };
  try {
    return await putUp(bot, choice, outcome);
  } finally {
    // A listing that got no answer may have gone through, so its row stays counted.
    if (outcome.sent && !outcome.refused) ticket.done();
    else ticket.release();
  }
}

async function putUp(bot, { it, def, spare, planned }, outcome) {
  let { slot, count } = it;
  // Potions, and large stacks of plan items, go up in small lots.
  if (isDrug(def) || (planned && count > LOT[1])) {
    count = Math.min(spare, bot.rng.int(...LOT));
    if (count < it.count) {
      const before = new Set(bot.model.bag.keys());
      if (!(await bot.request('stall.split', out.split(it.slot, count), (id, p) => id === S.bag && p.kind === 2, 5000))) return false;
      const made = bot.model.findItem((v) => !before.has(v.slot) && v.id === it.id);
      if (!made) return false;
      ({ slot, count } = made);
    }
  }
  await bot.think(1500); // typing the price
  // The plan may have gone or been paused meanwhile.
  if (bot.coordinator.plan?.paused) return false;
  const price = planned ? bot.coordinator.plan.price(bot.account, def.id, count)
    : askingPrice(def, count, { quality: it.quality, account: bot.account });
  if (!price) return false;
  outcome.sent = true;
  const listed = await bot.request('stall.list', out.stallList(slot, price), (id, p) => {
    if (id === S.stallMine) return true;
    outcome.refused = id === S.notice && LIST_REFUSED.test(p.text);
    return outcome.refused ? p.text : false;
  }, 6000);
  if (listed) {
    bot.progress('stallListings');
    bot.coordinator.market.listed();
    bot.log('market', { side: 'list', item: def.id, count, price, value: stackValue(def, count, it.quality), ...(planned && { plan: true }) });
  }
  return !!listed;
}

// S2143: one of the bot's listings was bought. The server repeats past sales at every login, so the
// ledger drops the ones already counted; `soldAt` is the server's time of day of the sale.
function sold(bot, p) {
  const soldAt = [p.h, p.m, p.s].map((n) => String(n).padStart(2, '0')).join(':');
  const sale = bot.coordinator.market.sale({ seller: bot.me.id, at: soldAt, buyer: p.buyer, item: p.item, copper: p.copper });
  if (sale) bot.log('market', { side: 'sell', itemName: p.item, price: p.copper, player: sale.player, counterparty: p.buyer, soldAt });
}

async function rename(bot) {
  // A stall that already carries one of these names keeps it from session to session.
  if (STALL_NAMES.includes(bot.model.stall?.name)) return true;
  return !!(await bot.request('stall.name', out.stallName(bot.rng.pick(STALL_NAMES)), (id) => id === S.stallMine, 6000));
}

// Expired stock comes back by mail, and mail with attachments is never purged: take it.
async function collectMail(bot) {
  await bot.request('mail.claim', out.mailClaimAll(), (id) => id === S.mailResult, 6000);
  await bot.think(800);
  bot.send(out.mailDeleteRead());
}

// Whether a bot would pay this S2141 row's price.
function worthBuying(bot, row, fromBot) {
  const def = bot.data.item(row.id);
  if (!def || row.gold !== 0 || row.copper <= 0 || row.copper > bot.me.copper / 2) return false;
  // Bots leave each other's plan goods on the market for players.
  if (fromBot && bot.coordinator?.plan?.has(row.id)) return false;
  return row.copper <= (fromBot ? stackValue(def, row.count, row.quality) * FAIR_FROM_BOT : floorPrice(def, row.count, row.quality));
}

async function browse(bot) {
  const marketOf = (page) => bot.request('stall.market', out.stallMarket(page), (id) => id === S.stallMarket, 6000);
  let market = await marketOf(1);
  if (market && market.pages > 1) {
    await bot.think(1200);
    market = await marketOf(bot.rng.int(1, market.pages));
  }
  if (!market) return false;
  const others = market.shops.filter((s) => s.id !== bot.me.id);
  const isBot = (s) => bot.coordinator.isBot(s.id, s.seller);
  const players = others.filter((s) => !isBot(s));
  const usePlayer = !bot.boughtFromPlayer && players.length > 0 && bot.rng.chance(PLAYER_CHANCE);
  const shops = usePlayer ? players : others.filter(isBot);
  if (!shops.length) return false;
  const shop = bot.rng.pick(shops);
  await bot.think(1500);
  const view = await bot.request('stall.view', out.stallView(shop.id), (id, p) => id === S.stallView && p.owner === shop.id, 6000);
  if (!view) return false;
  await bot.think(2500); // reading the prices
  const { market: ledger } = bot.coordinator;
  const charge = (row) => ({ player: shop.id, item: row.id, copper: row.copper });
  const offers = view.rows.filter((row) => worthBuying(bot, row, !usePlayer) && (!usePlayer || ledger.allows(charge(row))));
  if (!offers.length) return false;
  return buyRow(bot, shop, bot.rng.pick(offers), usePlayer);
}

async function buyRow(bot, shop, row, fromPlayer) {
  // Another bot may have used up the budget while this one was reading the prices.
  const ticket = fromPlayer ? bot.coordinator.market.reserve({ player: shop.id, item: row.id, copper: row.copper }) : null;
  if (fromPlayer && !ticket) return false;
  let refused = false;
  const bought = await bot.request('stall.buy', out.stallBuy(shop.id, row), (id, p) => {
    if (id !== S.notice) return false;
    if (p.text.startsWith('Đã mua')) return true;
    refused = BUY_REFUSED.test(p.text);
    return refused ? p.text : false;
  }, 6000);
  if (!bought) {
    if (refused) ticket?.release();
    return false;
  }
  const value = stackValue(bot.data.item(row.id), row.count, row.quality);
  ticket?.commit({ count: row.count, value });
  if (fromPlayer) bot.boughtFromPlayer = true;
  bot.progress('stallPurchases');
  bot.log('market', { side: 'buy', item: row.id, count: row.count, price: row.copper, value, player: fromPlayer, counterparty: shop.seller, counterpartyId: shop.id });
  return true;
}

// Gets something new to sell: a few kills for drops, or potions from the medicine shop.
async function restock(bot) {
  const { pickArea } = require('./scenarios/farmer.cjs');
  const area = bot.rng.chance(0.65) ? pickArea(bot) : null;
  if (area && (await actions.travelTo(bot, area.id))) {
    const floor = Math.min(...bot.data.spawns(area.id).map((m) => m.level));
    for (let i = bot.rng.int(3, 6); i > 0 && !bot.me.dead && bot.ready; i--) {
      await actions.hunt(bot, { maxLevel: Math.max(bot.me.level + 1, floor) });
      await bot.think(700);
    }
    return;
  }
  const npc = actions.npcsOf(bot).find((n) => n.nickname === 'Thuốc');
  const list = npc && (await actions.openShop(bot, npc));
  const drugs = bot.data.hpDrugs();
  const offer = list?.goods.filter((g) => drugs.has(g.id) && g.price > 0).sort((a, b) => a.price - b.price)[0];
  if (offer && (await actions.buy(bot, npc, offer, 20))) bot.progress('potionsBought');
}

module.exports = {
  isDrug, STALL_NAMES, MAX_PRICE, unitValue, stackValue, floorPrice, readTax, askingPrice,
  listable, listOne, sold, rename, collectMail, worthBuying, browse, restock,
};

// What a bot does with the things it owns: which drops it may pick up, what to wear, what to sell to
// a merchant and what to put on its stall.
'use strict';
const { S, out } = require('./protocol.cjs');
const { protectMs } = require('../data/drop-rules.json');

const COLOURED = 2;        // S241 quality: 0/1 white, then blue, green, purple
const TU_DON = 12;         // drugType of the EXP pills
const UPGRADE = 1.05;      // how much better a piece must be before it is worn

// The server lets others take a drop only after its protect window; drop packets carry no owner, so
// the model marks the ones that came out of the bot's own kill.
const canPickUp = (drop, now = Date.now()) => drop.mine === true || now - drop.seenAt > protectMs + 500;

const wearRules = () => require('../src/gameplay/inventory.cjs');
const isGear = (def) => def?.kind === 2 && wearRules().bodyPosition(def.position);

// Items of the operator's market plan (plan.cjs) are kept for the stall: never sold, worn or used.
const reserved = (bot, id) => !!bot.coordinator?.plan?.holds(id);

function score(def, quality = 0) {
  if (!def) return 0;
  const stats = (def.attack || 0) + (def.defence || 0) + (def.hp || 0) / 8 + (def.crit || 0) + (def.dodge || 0);
  // Many catalog rows carry no stats; their required level still ranks them.
  return (stats + (def.limitGrade || 1)) * (1 + 0.15 * Math.max(0, quality - 1));
}

// Some catalog rows carry stats in the trillions. The server sends a character's totals as 32-bit
// numbers, so wearing one overflows and closes every later login: a bot never puts such a piece on.
const MAX_STAT = 1_000_000;
const unsafe = (def) => ['attack', 'defence', 'hp', 'crit', 'dodge', 'mp', 'sp'].some((k) => (def[k] || 0) >= MAX_STAT);

// The first bag piece that beats what is worn in its place, or null.
function upgrade(bot) {
  const me = bot.me;
  const role = { level: me.level, party: me.party, sex: me.party >= 3 ? 1 : 0 };
  const tried = bot.equipTried || (bot.equipTried = new Set());
  for (const item of bot.model.bag.values()) {
    const def = bot.data.item(item.id);
    if (reserved(bot, item.id) || !isGear(def) || unsafe(def) || !wearRules().fits(def, role) || tried.has(`${item.id}:${item.quality}`)) continue;
    const worn = bot.model.worn.get(def.position);
    if (!worn || score(def, item.quality) > score(bot.data.item(worn.id), worn.quality) * UPGRADE) return item;
  }
  return null;
}

// Wears better pieces and eats EXP pills.
async function upkeep(bot) {
  for (let i = 0; i < 3 && !bot.me.dead && bot.ready; i++) {
    const item = upgrade(bot);
    if (!item) break;
    bot.equipTried.add(`${item.id}:${item.quality}`);
    if (bot.equipTried.size > 200) bot.equipTried.clear();
    await bot.think(1200);
    await bot.request('item.equip', out.equip(item.slot), (id, p) =>
      (id === S.bag && p.kind === 1) || (id === S.notice && p.type === 1 ? p.text : false), 5000);
  }
  const pill = bot.model.findItem((it) => bot.data.item(it.id)?.drugType === TU_DON && it.id !== 2007 && !reserved(bot, it.id));
  if (pill && !bot.me.dead && Date.now() >= (bot.pillAt || 0)) {
    bot.pillAt = Date.now() + 10000;
    await bot.think(800);
    await bot.request('pill.use', out.use(pill.id, pill.slot), (id, p) =>
      (id === S.bag && p.kind === 2) || (id === S.notice && p.type === 1 && /EXP/.test(p.text)), 4000);
  }
}

// What players actually want, so what goes on the stall: blue-or-better gear, skill books, and the drop
// pools' forging materials and gems, buff drugs (drugType 53-56), Tẩy Tủy Đơn and the dungeon Lệnh.
// White gear, plain potions and the rest are junk: sold to a merchant, never listed.
const shoutWorthy = (def, quality) => !!def && ((isGear(def) && quality >= COLOURED) || def.kind === 5);
let wantedIds;
function wanted(def) {
  if (!wantedIds) {
    const tables = require('../data/drop-tables.json'), rules = require('../data/drop-rules.json');
    wantedIds = new Set([1017]);
    for (const pool of [...rules.pools, ...tables.bands.flatMap((b) => b.pools), ...tables.boss.bonus])
      if (pool.category === 'material' || pool.category === 'other') for (const e of pool.items) wantedIds.add(e.id);
  }
  return !!def && def.kind !== 2 && (wantedIds.has(def.id) || def.kind === 5 || (def.drugType >= 53 && def.drugType <= 56));
}
// Hồi Thành Phù and Hoa Hồng Đỏ sit in the 'other' pools too but are everyday consumables.
const EVERYDAY = new Set(['Hồi Thành Phù', 'Hoa Hồng Đỏ']);
const forStall = (bot, item) => {
  const def = bot.data.item(item.id);
  return !item.bind && !EVERYDAY.has(def?.name) && (shoutWorthy(def, item.quality) || wanted(def));
};

// Bag stacks to sell to a merchant: what the server buys, minus potions, quest items, stall goods.
// With the bag crowded (the stall shows only a few rows), spare materials go to the merchant too; gear
// and books are always kept for the stall.
const CROWDED = 22;
function junk(bot) {
  const crowded = bot.model.bag.size >= CROWDED;
  const needed = new Set();
  for (const q of bot.model.quests.values()) for (const o of q.def.objectives) needed.add(o.id);
  return [...bot.model.bag.values()].filter((item) => {
    const def = bot.data.item(item.id);
    if (!def || needed.has(item.id) || reserved(bot, item.id) || (def.drugType && !wanted(def))) return false;
    if (forStall(bot, item) && !(crowded && !shoutWorthy(def, item.quality))) return false;
    return !!((def.flags ?? (def.salePrice ? 3 : 0)) & 1);
  });
}

module.exports = { canPickUp, upgrade, upkeep, score, junk, forStall, shoutWorthy, wanted, isGear, reserved };

// LOCAL item economy rules (this server's own, not from the original game). The numbers live in
// server/data/economy.json and are read at call time, so admin edits apply at once.
const rules = require('../../data/economy.json');

const IRON_ID = 9318;   // Đĩnh Sắt, sold to an NPC for copper
// Every unit a system hands out (rewards, drops, admin and bot grants) is bound. Trade and stall move
// existing instances and do not change them.
const ALWAYS_BOUND = new Set([IRON_ID]);
const STAT_KEYS = ['attack', 'defence', 'hp', 'mp', 'sp', 'crit', 'dodge'];

// NPC sale price of one unbound unit: the local override when there is one, else the catalog's.
function salePriceOf(d) { return rules.salePriceOverrides?.[d.id] ?? d.salePrice ?? 0; }

// Catalog descriptions quote the original price ("nhận được 88 vạn đồng"); an overridden item quotes
// the local one instead. A bound unit sells for half.
function saleDesc(id, desc) {
  const price = rules.salePriceOverrides?.[id];
  if (price === undefined || !desc) return desc;
  const vn = n => n.toLocaleString('vi-VN');
  return desc.replace(/nhận được [\d.,]+ vạn đồng/, `nhận được ${vn(Math.floor(price / 2))} đồng (vật phẩm khóa) hoặc ${vn(price)} đồng (không khóa)`);
}

// Equipment with a base stat at or past the limit is captured test gear that breaks the balance.
function isBrokenGear(d) {
  const max = rules.maxItemStat;
  return d?.kind === 2 && max > 0 && STAT_KEYS.some(k => d[k] >= max);
}

module.exports = { IRON_ID, isAlwaysBound: id => ALWAYS_BOUND.has(id), salePriceOf, saleDesc, isBrokenGear };

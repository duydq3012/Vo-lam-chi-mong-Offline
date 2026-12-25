// The ledger of the bots' trade with real players, one per bot process: the daily copper budget for
// buying players' stock, its per-player and per-item caps, and the day's figures for the operator.
// With a `file`, it survives a restart, so restarting the bots does not hand out a second budget.
'use strict';
const fs = require('node:fs');

const BUDGET = 200000;      // copper a day
const PLAYER_SHARE = 0.25;  // of the budget, at most to one player
const ITEM_SHARE = 0.2;     // of the budget, at most for one kind of item
const SALES_KEPT = 20;      // the server replays a stall's last 20 sales at every login
const VN_OFFSET_MS = 7 * 3600000;

const dayOf = (ms) => new Date(ms + VN_OFFSET_MS).toISOString().slice(0, 10);
const round = (n) => Math.round(n * 100) / 100;

const emptyDay = (day) => ({
  day, used: 0, spent: 0, purchases: 0, items: 0, ratioSum: 0, players: {}, goods: {},
  listings: 0, sales: { player: { count: 0, copper: 0 }, bot: { count: 0, copper: 0 } },
});

function createMarket({ file = null, budget = BUDGET, playerCap, itemCap, now = Date.now } = {}) {
  playerCap ??= Math.floor(budget * PLAYER_SHARE);
  itemCap ??= Math.floor(budget * ITEM_SHARE);
  let state = { today: emptyDay(dayOf(now())), bots: {}, seen: {} };
  let failed = false;
  if (file) {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (saved?.today?.sales && saved.bots && saved.seen) state = saved;
      else console.error('market ledger ignored: unexpected content in', file);
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('market ledger unreadable:', error.message);
    }
  }

  function save() {
    if (!file) return;
    try {
      fs.writeFileSync(file + '.tmp', JSON.stringify(state));
      fs.renameSync(file + '.tmp', file);
      failed = false;
    } catch (error) {
      if (!failed) console.error('market ledger not saved:', error.code || error.message);
      failed = true;
    }
  }

  function today() {
    const day = dayOf(now());
    if (state.today.day !== day) state.today = emptyDay(day);
    return state.today;
  }

  // Whether this much may still be paid to this player for this item today.
  function allows({ player, item, copper }) {
    const d = today();
    return Number.isSafeInteger(copper) && copper > 0 && d.used + copper <= budget
      && (d.players[player] || 0) + copper <= playerCap && (d.goods[item] || 0) + copper <= itemCap;
  }

  function charge(d, player, item, copper) {
    d.used += copper;
    d.players[player] = (d.players[player] || 0) + copper;
    d.goods[item] = (d.goods[item] || 0) + copper;
  }

  return {
    allows,
    // Takes the money out of the day's budget before the buy is sent, so two bots cannot both spend
    // the last of it. `commit` once the server confirms; `release` only when it refused: a buy that
    // got no answer may have gone through, so its share stays used.
    reserve({ player, item, copper }) {
      if (!allows({ player, item, copper })) return null;
      const d = today();
      charge(d, player, item, copper);
      save();
      return {
        commit({ count, value }) {
          const t = today();
          t.spent += copper;
          t.purchases++;
          t.items += count;
          t.ratioSum += copper / value;
          save();
        },
        release() {
          if (today() !== d) return;
          charge(d, player, item, -copper);
          save();
        },
      };
    },
    listed() { today().listings++; save(); },
    // A sale the server reported to the bot `seller`. Returns null for one already counted.
    sale({ seller, at, buyer, item, copper }) {
      const key = [at, buyer, item, copper].join('|');
      const seen = (state.seen[seller] ||= []);
      if (seen.includes(key)) return null;
      seen.push(key);
      if (seen.length > SALES_KEPT) seen.splice(0, seen.length - SALES_KEPT);
      const player = !Object.values(state.bots).includes(buyer);
      const total = today().sales[player ? 'player' : 'bot'];
      total.count++;
      total.copper += copper;
      save();
      return { player };
    },
    // Bot characters of earlier runs, so their stalls and purchases are not taken for a player's.
    remember(id, name) {
      if (state.bots[id] === name) return;
      state.bots[id] = name;
      save();
    },
    // Both must match: after a server reset an old bot id can belong to a player.
    knows: (id, name) => name !== undefined && state.bots[id] === name,
    summary() {
      const d = today();
      return {
        day: d.day, budget, playerCap, itemCap, budgetUsed: d.used,
        spentOnPlayers: d.spent, purchasesFromPlayers: d.purchases, itemsBoughtFromPlayers: d.items,
        avgPriceRatio: d.purchases ? round(d.ratioSum / d.purchases) : null,
        listings: d.listings, soldToPlayers: { ...d.sales.player }, soldToBots: { ...d.sales.bot },
      };
    },
  };
}

module.exports = { createMarket, dayOf, BUDGET, PLAYER_SHARE, ITEM_SHARE };

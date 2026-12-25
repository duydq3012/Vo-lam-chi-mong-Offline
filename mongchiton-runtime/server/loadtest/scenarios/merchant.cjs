// Merchant: keeps a stall open in town, restocks it and now and then shops at other stalls.
'use strict';
const actions = require('../actions.cjs');
const stall = require('../stall.cjs');
const gear = require('../gear.cjs');

// Plan items, potion lots and what players want (gear.forStall); junk is never put up.
const wares = (bot) => stall.listable(bot).filter((c) => c.planned || stall.isDrug(c.def) || gear.forStall(bot, c.it));

const RESTOCK_MS = 90000;

module.exports = {
  name: 'merchant',
  async run(bot) {
    await bot.think(2500);
    bot.boughtFromPlayer = false;
    await stall.collectMail(bot);
    const rows = bot.rng.int(3, 8);
    let named = false, restockAt = 0;
    while (bot.online) {
      if (bot.me.dead || !bot.ready || bot.trade) { await bot.sleep(500); continue; }
      const low = (bot.model.stall?.rows.length ?? 0) < rows;
      const roll = bot.rng.next();
      if (!named) {
        bot.step('merchant', 'open');
        const town = actions.townFor(bot);
        if (await actions.travelTo(bot, town)) await actions.wander(bot, 10);
        named = await stall.rename(bot);
      } else if (roll < 0.3) {
        bot.step('merchant', 'browse');
        await stall.browse(bot);
      } else if (low && wares(bot).length) {
        bot.step('merchant', 'list');
        await stall.listOne(bot, wares(bot));
      } else if (low && Date.now() >= restockAt) {
        bot.step('merchant', 'restock');
        await stall.restock(bot);
        restockAt = Date.now() + RESTOCK_MS;
        await actions.travelTo(bot, actions.townFor(bot));
      } else {
        bot.step('merchant', 'stroll');
        await actions.wander(bot, 5);
      }
      await bot.think(4000);
    }
  },
};

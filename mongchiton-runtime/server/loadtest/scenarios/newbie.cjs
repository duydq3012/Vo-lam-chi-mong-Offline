// New player: follows the main quest chain and grinds nearby monsters when the chain waits.
'use strict';
const actions = require('../actions.cjs');
const { questStep } = require('../quests.cjs');

module.exports = {
  name: 'newbie',
  async run(bot) {
    await bot.think(4000); // looking around after the first login
    while (bot.online) {
      if (bot.me.dead || !bot.ready) { await bot.sleep(500); continue; }
      await actions.drinkIfLow(bot);
      if (!(await questStep(bot))) {
        bot.step('newbie', 'grind');
        if (!(await actions.hunt(bot, { maxLevel: bot.me.level + 2 }))) {
          // Nothing to kill on this map: go back to the starter map.
          if (!bot.data.spawns(bot.me.scene).length) await actions.travelTo(bot, actions.VILLAGE);
          await bot.think(2000);
        }
      }
      await bot.think(bot.rng.chance(0.05) ? 12000 : 900); // now and then a longer pause
    }
  },
};

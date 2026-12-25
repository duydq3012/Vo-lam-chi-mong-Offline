// Short sessions: log in, play 1 to 5 minutes, log out, come back. Exercises the login path.
'use strict';
const actions = require('../actions.cjs');
const social = require('../social.cjs');

module.exports = {
  name: 'churn',
  // Time offline before the next login, ms (scaled by --pace).
  offline: (bot) => bot.rng.int(5000, 30000) * bot.config.pace,
  async run(bot) {
    const until = Date.now() + bot.rng.int(60000, 300000) * bot.config.pace;
    bot.step('churn', 'session');
    await bot.think(2000);
    while (bot.online && Date.now() < until) {
      if (bot.me.dead || !bot.ready) { await bot.sleep(500); continue; }
      const roll = bot.rng.next();
      if (roll < 0.45) await actions.hunt(bot, { maxLevel: bot.me.level + 2 });
      else if (roll < 0.75) await actions.wander(bot, 12);
      else if (roll < 0.9) await social.openPanel(bot);
      else await social.chat(bot);
      await bot.think(1500);
    }
  },
};

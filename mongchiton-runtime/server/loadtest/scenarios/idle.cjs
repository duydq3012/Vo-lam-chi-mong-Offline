// AFK player: stands in town. The connection keeps answering pings and sending heartbeats.
'use strict';
const actions = require('../actions.cjs');
const social = require('../social.cjs');

module.exports = {
  name: 'idle',
  async run(bot) {
    await bot.think(3000);
    await actions.travelTo(bot, actions.townFor(bot));
    while (bot.online) {
      bot.step('idle', 'afk');
      await bot.think(60000, 0.6);
      if (bot.me.dead || !bot.ready) continue;
      if (bot.rng.chance(0.4)) await actions.wander(bot, 3);
      else if (bot.rng.chance(0.3)) await social.openPanel(bot);
    }
  },
};

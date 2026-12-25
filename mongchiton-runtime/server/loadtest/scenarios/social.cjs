// Social player: chats, adds friends, forms teams and trades with other bots.
'use strict';
const actions = require('../actions.cjs');
const social = require('../social.cjs');

module.exports = {
  name: 'social',
  async run(bot) {
    await bot.think(3000);
    while (bot.online) {
      if (bot.me.dead || !bot.ready || bot.trade) { await bot.sleep(500); continue; }
      if (bot.meeting) { bot.step('social', 'meet'); await social.attendMeeting(bot); continue; }
      const roll = bot.rng.next();
      if (roll < 0.35) { bot.step('social', 'chat'); await social.chat(bot); }
      else if (roll < 0.5) { bot.step('social', 'team'); await social.teamUp(bot); }
      else if (roll < 0.62) { bot.step('social', 'trade'); await social.arrangeTrade(bot); }
      else if (roll < 0.7) { bot.step('social', 'friend'); await social.addFriend(bot); }
      else if (roll < 0.82) { bot.step('social', 'panel'); await social.openPanel(bot); }
      else { bot.step('social', 'stroll'); await actions.wander(bot, 8); }
      await bot.think(4000);
    }
  },
};

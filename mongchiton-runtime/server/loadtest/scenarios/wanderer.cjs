// Explorer: moves between maps through portals, talks to NPCs and opens panels.
'use strict';
const actions = require('../actions.cjs');
const social = require('../social.cjs');

module.exports = {
  name: 'wanderer',
  async run(bot) {
    await bot.think(3000);
    while (bot.online) {
      if (bot.me.dead || !bot.ready) { await bot.sleep(500); continue; }
      const roll = bot.rng.next();
      const npcs = actions.npcsOf(bot);
      const portals = (bot.data.scene(bot.me.scene)?.trans || [])
        .filter((p) => bot.data.levelLimit(p.target) <= bot.me.level && bot.data.scene(p.target));
      if (roll < 0.3 && portals.length) {
        const portal = bot.rng.pick(portals);
        bot.step('wanderer', 'portal:' + portal.target);
        if (await actions.usePortal(bot, portal)) bot.progress('mapChanges');
      } else if (roll < 0.55 && npcs.length) {
        const npc = bot.rng.pick(npcs);
        bot.step('wanderer', 'npc:' + npc.id);
        if (await actions.talkTo(bot, npc)) bot.progress('npcTalks');
        await bot.think(3500);
      } else if (roll < 0.8) {
        bot.step('wanderer', 'panel');
        await social.openPanel(bot);
        bot.progress('panels');
      } else {
        bot.step('wanderer', 'stroll');
        await actions.wander(bot, 15);
      }
      await bot.think(1500);
    }
  },
};

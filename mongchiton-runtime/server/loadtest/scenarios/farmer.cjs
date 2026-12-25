// Grinder: goes to a monster area fit for its level, kills and loots, and returns to town for
// potions from time to time.
'use strict';
const actions = require('../actions.cjs');
const { sceneRoute } = require('../pathfinding.cjs');

const RESTOCK_EVERY = 25; // kills
const MIN_POTIONS = 3;

// The nearest map with monsters between level - 6 and level + 1; the weakest reachable one otherwise.
function pickArea(bot) {
  const level = bot.me.level;
  let fit = null, weakest = null;
  for (const id of bot.data.sceneIds) {
    if (bot.data.levelLimit(id) > level || bot.data.isDungeon(id)) continue;
    const route = sceneRoute(bot.data.scene, bot.me.scene, id, level, bot.data.levelLimit);
    if (!route || route.length > 4) continue;
    const spawns = bot.data.spawns(id);
    if (!spawns.length) continue;
    const suitable = spawns.filter((m) => m.level <= level + 1 && m.level >= level - 6).length;
    if (suitable >= 3 && (!fit || route.length < fit.hops)) fit = { id, hops: route.length };
    const low = Math.min(...spawns.map((m) => m.level));
    if (!weakest || low < weakest.low) weakest = { id, low };
  }
  return fit || weakest;
}

module.exports = {
  name: 'farmer',
  pickArea,
  async run(bot) {
    await bot.think(2500);
    let kills = 0, misses = 0, area = null, pickedAt = 0;
    while (bot.online) {
      if (bot.me.dead || !bot.ready) { await bot.sleep(500); continue; }
      if (!area || bot.me.level >= pickedAt + 3 || misses > 10) {
        area = pickArea(bot);
        pickedAt = bot.me.level;
        misses = 0;
        bot.step('farmer', 'area:' + area?.id);
      }
      if (!area) { await actions.wander(bot); await bot.think(3000); continue; }
      const low = actions.potions(bot) < MIN_POTIONS && bot.me.copper >= 500 && Date.now() >= (bot.restockAt || 0);
      if (low || kills >= RESTOCK_EVERY) {
        bot.step('farmer', 'restock');
        bot.restockAt = Date.now() + 120000;
        kills = 0;
        await actions.shopForPotions(bot);
        await bot.think(1500);
      }
      if (!(await actions.travelTo(bot, area.id))) { misses++; await bot.think(3000); continue; }
      const floor = Math.min(...bot.data.spawns(area.id).map((m) => m.level));
      if (await actions.hunt(bot, { maxLevel: Math.max(bot.me.level + 1, floor) })) { kills++; misses = 0; } else misses++;
      await bot.think(bot.rng.chance(0.04) ? 15000 : 700);
    }
  },
};

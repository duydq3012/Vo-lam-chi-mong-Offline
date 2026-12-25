// A character's life: the quest chain first; hunting while the next story quest waits for a level;
// and once the story is over, training for loot and selling it. The phase is read off the character
// at every step, so it carries over restarts and sessions.
'use strict';
const actions = require('../actions.cjs');
const social = require('../social.cjs');
const chat = require('../chat.cjs');
const stall = require('../stall.cjs');
const gear = require('../gear.cjs');
const { questStep, choose, blockState, MAIN } = require('../quests.cjs');
const { pickArea } = require('./farmer.cjs');

const BAG_FULL = 22;          // stacks in the bag that call for a trip to town
const TRIP_KILLS = 30;        // a trainer also goes back after this many kills
const TRIP_GAP_MS = 4 * 60000;
const STALL_ROWS = 8;
const DETOUR = 0.1;

// 'quest' while the log offers something to do, 'grind' while the story waits for a level,
// 'train' once no story quest is left or the one left cannot be done.
function decidePhase({ level, action, mainQuests, isForever, mainLevels }) {
  if (action) return 'quest';
  if (mainQuests.some((q) => !isForever(q))) return 'grind';
  if (mainQuests.length) return 'train';
  return mainLevels.some((needed) => needed > level) ? 'grind' : 'train';
}

function phaseOf(bot) {
  return decidePhase({
    level: bot.me.level,
    action: choose(bot),
    mainQuests: [...bot.model.quests.values()].filter((q) => q.def.type === MAIN),
    isForever: (q) => blockState(bot, q) === 'forever',
    mainLevels: bot.data.mainLevels(),
  });
}

async function townTrip(bot) {
  bot.step('lifecycle', 'town');
  if (!(await actions.travelTo(bot, actions.townFor(bot)))) return;
  const wares = () => stall.listable(bot).filter((c) => c.planned || gear.forStall(bot, c.it));
  if (wares().length) {
    await stall.collectMail(bot);
    if (await stall.rename(bot))
      for (let i = 0; i < 4 && wares().length && (bot.model.stall?.rows.length ?? 0) < STALL_ROWS; i++)
        if (!(await stall.listOne(bot, wares()))) break;
  }
  // Sells the junk and buys potions at the medicine shop.
  await actions.shopForPotions(bot);
  bot.progress('townTrips');
}

async function huntStep(bot) {
  if (actions.hpRatio(bot) < 0.4 && !actions.potions(bot)) {
    // No potion and badly hurt: buy some, or catch one's breath.
    if (bot.me.copper >= 500) await actions.shopForPotions(bot);
    else await bot.think(8000);
  }
  if (!bot.area || bot.me.level >= bot.area.level + 3 || bot.area.misses > 10) {
    const found = pickArea(bot);
    bot.area = found && { id: found.id, level: bot.me.level, misses: 0 };
  }
  const area = bot.area;
  if (!area || !(await actions.travelTo(bot, area.id))) {
    if (area) area.misses++;
    await actions.wander(bot);
    return false;
  }
  const floor = Math.min(...bot.data.spawns(area.id).map((m) => m.level));
  const killed = await actions.hunt(bot, { maxLevel: Math.max(bot.me.level + 1, floor) });
  area.misses = killed ? 0 : area.misses + 1;
  return killed;
}

// A short break from the work, the way players drift off now and then.
async function detour(bot) {
  const roll = bot.rng.next();
  bot.step('lifecycle', 'detour');
  if (roll < 0.3) await actions.wander(bot, 12);
  else if (roll < 0.55) await social.openPanel(bot);
  else if (roll < 0.7) {
    const npcs = actions.npcsOf(bot);
    if (npcs.length) await actions.talkTo(bot, bot.rng.pick(npcs));
  } else if (roll < 0.8) await social.teamUp(bot);
  else if (roll < 0.87) await social.addFriend(bot);
  else await chat.say(bot, bot.rng.pick(['map', 'party', 'boss']));
}

module.exports = {
  name: 'lifecycle',
  decidePhase,
  phaseOf,
  async run(bot) {
    await bot.think(2500);
    let kills = 0;
    while (bot.online) {
      if (bot.me.dead || !bot.ready || bot.trade) { await bot.sleep(500); continue; }
      if (bot.meeting) { await social.attendMeeting(bot); continue; }
      await actions.drinkIfLow(bot, 0.6);
      await gear.upkeep(bot);
      if (bot.rng.chance(DETOUR)) await detour(bot);
      const phase = phaseOf(bot);
      if (phase !== bot.phase) {
        bot.phase = phase;
        bot.log('phase', { phase, level: bot.me.level });
      }
      const due = bot.model.bag.size >= BAG_FULL || (phase === 'train' && kills >= TRIP_KILLS);
      if (due && Date.now() >= (bot.tripAt || 0)) {
        bot.tripAt = Date.now() + TRIP_GAP_MS;
        kills = 0;
        await townTrip(bot);
      } else if (phase === 'quest') await questStep(bot);
      else if (await huntStep(bot)) kills++;
      await bot.think(bot.rng.chance(0.04) ? 12000 : 800);
    }
  },
};

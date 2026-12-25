// What the bots of one run know about each other: who is online (partners for teams and trades)
// and when each one sent a walk, so another bot seeing it measures how long the broadcast took.
'use strict';
const { createMarket } = require('./market.cjs');
const { createPlan } = require('./plan.cjs');

function createCoordinator(recorder, rng, { market = createMarket(), plan = createPlan() } = {}) {
  const online = new Map();   // role id -> bot
  const walks = new Map();    // role id -> { at, x, y, seen }

  const seen = new Set();     // role ids of every bot that has played in this process

  return {
    market,   // what the bots trade with players, shared by all of them
    plan,     // what the operator wants on their stalls
    join(bot) {
      online.set(bot.me.id, bot);
      seen.add(bot.me.id);
      if (bot.me.name) market.remember(bot.me.id, bot.me.name);
    },
    // Also true for a bot that is offline now; its stall stays on the market.
    isBot: (id, name) => seen.has(id) || market.knows(id, name),
    leave(bot) { if (online.get(bot.me.id) === bot) online.delete(bot.me.id); walks.delete(bot.me.id); },
    online: () => online.size,
    has: (id) => online.has(id),
    pick(bot, filter = () => true) {
      const list = [...online.values()].filter((b) => b !== bot && b.online && b.ready && filter(b));
      return list.length ? rng.pick(list) : null;
    },
    walked(id, start) { walks.set(id, { at: performance.now(), x: start.x, y: start.y, seen: false }); },
    // First observer only: one sample per walk packet.
    observed(p) {
      const walk = walks.get(p.id);
      if (!walk || walk.seen || walk.x !== p.x0 || walk.y !== p.y0) return;
      walk.seen = true;
      recorder.latency('move.observed', performance.now() - walk.at);
    },
  };
}

module.exports = { createCoordinator };

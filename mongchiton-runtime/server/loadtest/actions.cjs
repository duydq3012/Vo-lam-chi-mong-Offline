// What a player does with the world: walk, change maps, fight, loot, drink, talk and shop.
'use strict';
const { S, out, directionOf } = require('./protocol.cjs');
const { findPath, directions, sceneRoute, stepMs, chebyshev } = require('./pathfinding.cjs');
const gear = require('./gear.cjs');

const CHUNK = 120;        // tiles per Walk packet, as the client sends them
const REFILL = 10;        // the client sends the next chunk this many tiles before the end
const TOWN = 20002;       // Tương Dương (level 10)
const VILLAGE = 20001;    // starter map

const townFor = (bot) => (bot.me.level >= bot.data.levelLimit(TOWN) ? TOWN : VILLAGE);

// Walks towards (x, y) until within `within` tiles. `stopWhen` is checked at every step and halts the
// character like a player releasing the route. False when there is no path or the walk was broken off.
async function walkTo(bot, x, y, { within = 0, stopWhen = null, retries = 2 } = {}) {
  const me = bot.me;
  const grid = bot.data.grid(me.scene);
  if (!grid || me.dead || !bot.ready) return false;
  if (chebyshev(me, { x, y }) <= within) return true;
  const path = findPath(grid, { x: me.x, y: me.y }, { x, y }, within);
  bot.noPath = !path;
  if (!path) {
    // Remembered, so the same unreachable spot is not picked again.
    const bad = bot.badGoals || (bot.badGoals = new Set());
    if (bad.size > 300) bad.clear();
    bad.add(`${me.scene}:${x},${y}`);
    bot.result('walk', false, { reason: 'no path', scene: me.scene, to: [x, y] });
    return false;
  }
  const scene = bot.sceneEpoch, moved = bot.moveEpoch;
  const broken = () => bot.sceneEpoch !== scene || bot.moveEpoch !== moved || me.dead;
  let sent = 0;
  for (let i = 1; i < path.length; i++) {
    // Top up the route the server has, starting on the last tile of the previous chunk.
    if (sent < path.length - 1 && i > sent - REFILL) {
      const chunk = path.slice(sent, sent + CHUNK + 1);
      bot.coordinator.walked(me.id, chunk[0]);
      bot.send(out.walk(chunk[0].x, chunk[0].y, directions(chunk)));
      sent += chunk.length - 1;
    }
    const dx = path[i].x - path[i - 1].x, dy = path[i].y - path[i - 1].y;
    await bot.sleep(stepMs(dx, dy, me.speed));
    if (broken()) {
      // Put back on the server's tile by a reposition or knockback: take a fresh route from there.
      if (retries > 0 && !me.dead && bot.sceneEpoch === scene) return walkTo(bot, x, y, { within, stopWhen, retries: retries - 1 });
      return false;
    }
    me.x = path[i].x;
    me.y = path[i].y;
    if (stopWhen && i < sent && stopWhen()) {
      bot.send(out.stop(me.x, me.y, directionOf(dx, dy)));
      bot.result('walk', true, { tiles: i, halted: true });
      return false;
    }
  }
  bot.result('walk', true, { tiles: path.length - 1 });
  return true;
}

function nearestWalkable(grid, x, y, radius = 4) {
  for (let r = 0; r <= radius; r++)
    for (let dy = -r; dy <= r; dy++)
      for (let dx = -r; dx <= r; dx++)
        if (!grid.solid(x + dx, y + dy)) return { x: x + dx, y: y + dy };
  return null;
}

// A short stroll around the current spot.
async function wander(bot, radius = 8) {
  const grid = bot.data.grid(bot.me.scene);
  if (!grid) return false;
  const spot = nearestWalkable(grid, bot.me.x + bot.rng.int(-radius, radius), bot.me.y + bot.rng.int(-radius, radius));
  return spot ? walkTo(bot, spot.x, spot.y) : false;
}

async function usePortal(bot, portal) {
  if (!(await walkTo(bot, portal.x, portal.y, { within: 1 }))) return false;
  await bot.think(400);
  const got = await bot.request('portal', out.portal(portal.x, portal.y), (id, p) => {
    if (id === S.enterScene) return true;
    return id === S.notice && p.type === 1 && /cấp \d+/.test(p.text) ? p.text : false;
  });
  if (!got) return false;
  await bot.wait(() => bot.ready, 15000);
  return bot.ready;
}

// Goes to another map through portals.
async function travelTo(bot, sceneId) {
  for (let hops = 0; hops < 12; hops++) {
    if (bot.me.scene === sceneId) return true;
    if (bot.me.dead || !bot.ready) return false;
    const route = sceneRoute(bot.data.scene, bot.me.scene, sceneId, bot.me.level, bot.data.levelLimit);
    if (!route) { bot.result('travel', false, { reason: 'no route', from: bot.me.scene, to: sceneId }); return false; }
    if (!(await usePortal(bot, route[0]))) return false;
    await bot.think(700);
  }
  return bot.me.scene === sceneId;
}

const canReach = (bot, sceneId) =>
  !!sceneRoute(bot.data.scene, bot.me.scene, sceneId, bot.me.level, bot.data.levelLimit);

const hpRatio = (bot) => (bot.me.maxHp ? bot.me.hp / bot.me.maxHp : 1);
const potions = (bot) => {
  const drugs = bot.data.hpDrugs();
  let n = 0;
  for (const it of bot.model.bag.values()) if (drugs.has(it.id) && !gear.reserved(bot, it.id)) n += it.count;
  return n;
};

async function drinkIfLow(bot, below = 0.5) {
  if (bot.me.dead || hpRatio(bot) >= below || Date.now() < (bot.drinkAt || 0)) return;
  const drugs = bot.data.hpDrugs();
  const item = bot.model.findItem((it) => drugs.has(it.id) && !gear.reserved(bot, it.id));
  if (!item) return;
  bot.drinkAt = Date.now() + 2000;
  await bot.request('potion.use', out.use(item.id, item.slot), (id, p) => (id === S.bag && p.kind === 2) || (id === S.notice && p.type === 1 ? p.text : false), 4000);
}

function monsters(bot, filter = () => true) {
  // Wild horses arrive as monsters but cannot be attacked.
  return [...bot.model.entities.values()].filter((e) => e.type === 'monster' && !e.dead && e.hp > 0 && e.cfgId
    && !bot.data.horseId(bot.me.scene, e.cfgId) && filter(e));
}

function nearest(bot, list) {
  let best = null, bestDistance = Infinity;
  for (const e of list) {
    const d = chebyshev(bot.me, e);
    if (d < bestDistance) { best = e; bestDistance = d; }
  }
  return best;
}

function attackSkill(bot) {
  // The sect's first attack (510x1) when known, else the plain attack every character has.
  const own = bot.model.skills.get(51001 + bot.me.party * 10);
  return own || bot.model.skills.get(50000) || { id: 50000, cooldown: 800 };
}

// Attacks one monster until it dies, the bot dies, or it cannot be reached.
async function fight(bot, target) {
  const scene = bot.sceneEpoch;
  const skill = attackSkill(bot);
  const deadline = Date.now() + 60000;
  let fails = 0;
  await bot.think(350, 0.35); // reaction before engaging
  while (Date.now() < deadline) {
    if (bot.me.dead) return 'died';
    if (bot.sceneEpoch !== scene) return 'lost';
    const e = bot.model.entities.get(target.id);
    if (!e) return 'lost';
    if (e.dead || e.hp <= 0) return 'killed';
    await drinkIfLow(bot);
    if (chebyshev(bot.me, e) > 3) {
      const goal = { x: e.x, y: e.y };
      const arrived = await walkTo(bot, goal.x, goal.y, { within: 2, stopWhen: () => e.dead || chebyshev(bot.me, e) <= 2 });
      if (!arrived && bot.noPath) return 'unreachable';
      if (!arrived && chebyshev(bot.me, e) > 3 && ++fails > 3) return 'unreachable';
      continue;
    }
    // Drinking takes a round trip: someone else may have finished the monster meanwhile.
    if (bot.model.entities.get(e.id) !== e || e.dead || e.hp <= 0) continue;
    let cooldown = skill.cooldown || 800, gone = false;
    const got = await bot.request('cast.damage', out.cast(skill.id, e.id), (id, p) => {
      if (id === S.cooldown && p.skill === skill.id) cooldown = p.ms;
      if (id === S.attack) return p.attacker === bot.me.id && p.target === e.id;
      if (id === S.castFail && p.skill === skill.id) return 'cast refused ' + p.reason;
      if (id === S.notice && /quá xa|quái còn sống|trong phạm vi|đang chờ/i.test(p.text)) {
        gone = /quái còn sống/i.test(p.text);
        return p.text;
      }
      return false;
    }, 3000);
    // The server says it is not a living target: forget it and take another.
    if (gone) { bot.model.entities.delete(e.id); return 'lost'; }
    if (!got && ++fails > 6) return 'unreachable';
    // Cooldown plus the delay of a finger on a key.
    await bot.sleep(cooldown + bot.rng.logNormal(180, 0.5) * bot.config.pace);
  }
  return 'timeout';
}

// Picks up the bot's own drops and nearby ones whose protection has run out.
async function loot(bot, radius = 8) {
  await bot.think(500, 0.4);
  const tried = bot.skipDrops || (bot.skipDrops = new Set());
  if (tried.size > 200) tried.clear();
  for (let i = 0; i < 6; i++) {
    const drop = nearest(bot, [...bot.model.drops.values()]
      .filter((d) => !tried.has(d.id) && gear.canPickUp(d) && chebyshev(bot.me, d) <= radius));
    if (!drop || bot.me.dead) return;
    tried.add(drop.id);
    const gone = () => !bot.model.drops.has(drop.id);
    if (!(await walkTo(bot, drop.x, drop.y, { stopWhen: gone })) || gone()) continue;
    await bot.think(250, 0.3);
    if (gone()) continue;
    bot.send(out.stop(bot.me.x, bot.me.y, 0));
    const got = await bot.request('pickup', out.pickup(drop.id), (id, p) => {
      // The drop's removal is sent before the gain, so it says nothing about who got it.
      if (id === S.gain) return true;
      return id === S.notice && p.type === 1 && /bảo hộ|quá xa|đầy|biến mất/.test(p.text) ? p.text : false;
    }, 4000);
    if (!got) continue;
    bot.progress('pickups');
    // Blue-or-better gear and skill books are shouted on the world channel and offered for sale.
    const def = bot.data.item(drop.item);
    if (bot.config.live && gear.shoutWorthy(def, drop.quality)) require('./chat.cjs').announceLoot(bot, def, drop.quality);
  }
}

// A few field monsters are elite copies of an ordinary one with several times its HP. Grinding passes
// them over; a quest names its target and takes whichever is there.
function isElite(bot, monster) {
  const same = bot.data.spawns(bot.me.scene).filter((m) => m.cfgId === monster.cfgId);
  return same.length > 0 && monster.maxHp >= 3 * Math.min(...same.map((m) => m.maxHp));
}

// Kills one suitable monster near the bot and loots it. `spot` is where to look when none is in view.
async function hunt(bot, { cfgIds = null, maxLevel = Infinity, spot = null } = {}) {
  const wanted = (e) => (cfgIds ? cfgIds.has(e.cfgId) : e.level <= maxLevel && !isElite(bot, e));
  const blocked = bot.ignored || (bot.ignored = new Set());
  if (bot.me.dead || !bot.ready) return false;
  const inView = () => nearest(bot, monsters(bot, (e) => wanted(e) && !blocked.has(e.id)));
  let target = inView();
  if (!target || chebyshev(bot.me, target) > 30) {
    const spots = bot.data.spawns(bot.me.scene)
      .filter((m) => wanted(m) && !bot.badGoals?.has(`${bot.me.scene}:${m.x},${m.y}`));
    const goal = spot || bot.rng.pick(spots.sort((a, b) => chebyshev(bot.me, a) - chebyshev(bot.me, b)).slice(0, 8));
    if (!goal) return false;
    // Stop only for a monster worth turning to: one already in view but far away must not end the walk.
    const close = () => { const e = inView(); return !!e && chebyshev(bot.me, e) <= 30; };
    await walkTo(bot, goal.x, goal.y, { within: 3, stopWhen: close });
    target = inView();
    if (!target) { await wander(bot, 10); return false; }
  }
  const outcome = await fight(bot, target);
  bot.result('fight', outcome === 'killed', outcome === 'killed' ? {} : { reason: outcome });
  if (outcome === 'unreachable' || outcome === 'timeout') {
    blocked.add(target.id);
    if (blocked.size > 30) blocked.clear();
  }
  if (outcome !== 'killed') return false;
  await loot(bot);
  return true;
}

const npcsOf = (bot, sceneId = bot.me.scene) => bot.data.scene(sceneId)?.npcs || [];

async function talkTo(bot, npc) {
  if (!(await walkTo(bot, npc.x, npc.y, { within: 3 }))) return false;
  await bot.think(600, 0.4);
  // Tells the server where the character really stands before it checks the distance.
  bot.send(out.stop(bot.me.x, bot.me.y, 0));
  const got = await bot.request('npc.talk', out.talk(npc.id), (id, p) => id === S.menu && p.npc === npc.id, 5000);
  return !!got;
}

async function openShop(bot, npc) {
  if (!(await talkTo(bot, npc))) return null;
  await bot.think(800);
  const list = await bot.request('shop.open', out.openShop(npc.id), (id) => id === S.shopList, 6000);
  if (list) await bot.think(1500);
  return list;
}

async function buy(bot, npc, offer, want) {
  const count = offer.price > 0 ? Math.min(want, Math.floor(bot.me.copper / offer.price)) : 0;
  if (count < 1) return false;
  const bought = await bot.request('shop.buy', out.buy(npc.id, offer.id, count), (id, p) =>
    (id === S.shopDone && p.kind === 1) || (id === S.notice && p.type === 1 ? p.text : false), 5000);
  return bought ? count : false;
}

// Buys one particular item from whichever merchant of this map sells it (quest "buy" objectives).
async function buyItem(bot, itemId, want = 1) {
  const merchants = npcsOf(bot).filter((n) => n.type === 3)
    .sort((a, b) => chebyshev(bot.me, a) - chebyshev(bot.me, b));
  for (const npc of merchants) {
    const list = await openShop(bot, npc);
    const offer = list?.goods.find((g) => g.id === itemId);
    if (offer) return !!(await buy(bot, npc, offer, want));
  }
  return false;
}

// Buys potions from a medicine shop, and sells loose equipment there.
async function shopForPotions(bot, want = 20) {
  const findShop = () => npcsOf(bot).find((n) => n.nickname === 'Thuốc');
  if (!findShop()) {
    const town = townFor(bot);
    if (!(await travelTo(bot, town))) return false;
  }
  const npc = findShop();
  const list = npc && (await openShop(bot, npc));
  if (!list) return false;
  const drugs = bot.data.hpDrugs();
  for (const it of gear.junk(bot).slice(0, 15)) {
    await bot.request('shop.sell', out.sell(npc.id, it.id, it.count, it.slot), (id, p) =>
      (id === S.shopDone && p.kind === 2) || (id === S.notice && p.type === 1 ? p.text : false), 5000);
    await bot.think(500);
  }
  // A potion the bot holds for its stall is no use to drink.
  const offer = list.goods.filter((g) => drugs.has(g.id) && g.price > 0 && !gear.reserved(bot, g.id)).sort((a, b) => a.price - b.price)[0];
  const count = offer ? await buy(bot, npc, offer, want) : false;
  if (count) bot.progress('potionsBought', count);
  return !!count;
}

module.exports = {
  walkTo, wander, travelTo, canReach, usePortal, fight, hunt, loot, drinkIfLow, talkTo, shopForPotions, buyItem, monsters,
  nearest, npcsOf, potions, hpRatio, townFor, nearestWalkable, openShop, buy, TOWN, VILLAGE,
};

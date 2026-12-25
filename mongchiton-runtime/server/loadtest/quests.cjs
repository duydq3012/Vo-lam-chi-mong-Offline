// Follows the quest chain the way a player does: hand in what is done, work on what is open, accept
// the next one. Driven by the task packets (S321 definitions, S322 progress). A quest that gets
// nowhere is abandoned or set aside, so no bot repeats one forever.
'use strict';
const { S, out } = require('./protocol.cjs');
const actions = require('./actions.cjs');

// Objective kinds (server/src/gameplay/tasks.cjs): kill, talk, collect, catch a wild horse, buy,
// reach a place. Kind 51 (recharge money) cannot be done at all.
const CAN_DO = new Set([1, 2, 3, 8, 9, 52, 53]);
const MAIN = 1;
const MAX_FAILS = 3;
const RETRY_LEVELS = 3;   // a set-aside quest is tried again this many levels later
const MAX_ROUNDS = 2;     // and is given up for good after this many rounds
const MAX_SIDE = 4;       // side quests in the log at once
const TOO_STRONG = 4;     // levels above the bot at which a target is left for later
const STUCK_MS = 6 * 60000; // time spent working on a quest without its progress moving

const blockedSet = (bot) => bot.blockedQuests || (bot.blockedQuests = new Map());

function note(bot, quest, reason) {
  bot.log?.('questSkip', { quest: quest.def.id, name: quest.def.name, reason, level: bot.me.level });
  bot.progress?.('questsSetAside');
}

function failed(bot, quest, reason = 'failed') {
  const blocked = blockedSet(bot);
  const entry = blocked.get(quest.def.id) || { fails: 0, level: 0, rounds: 0 };
  blocked.set(quest.def.id, entry);
  if (++entry.fails === MAX_FAILS) { entry.level = bot.me.level; note(bot, quest, reason); }
}

function setAside(bot, quest, reason) {
  blockedSet(bot).set(quest.def.id, { fails: MAX_FAILS - 1, level: 0, rounds: blockedSet(bot).get(quest.def.id)?.rounds || 0 });
  failed(bot, quest, reason);
}

// 'no', 'retry' (set aside until a later level) or 'forever'.
function blockState(bot, quest) {
  const impossible = quest.def.objectives.find((o) => !CAN_DO.has(o.kind));
  if (impossible) {
    const logged = bot.impossibleQuests || (bot.impossibleQuests = new Set());
    if (!logged.has(quest.def.id)) { logged.add(quest.def.id); note(bot, quest, 'objective kind ' + impossible.kind); }
    return 'forever';
  }
  const entry = blockedSet(bot).get(quest.def.id);
  if (!entry || entry.fails < MAX_FAILS) return 'no';
  if (entry.rounds >= MAX_ROUNDS) return 'forever';
  if (bot.me.level < entry.level + RETRY_LEVELS) return 'retry';
  entry.fails = 0;
  entry.rounds++;
  return 'no';
}

function candidates(bot) {
  return [...bot.model.quests.values()]
    .filter((q) => blockState(bot, q) === 'no')
    // Main chain first, then by level.
    .sort((a, b) => (a.def.type === MAIN ? 0 : 1) - (b.def.type === MAIN ? 0 : 1) || a.def.level - b.def.level || a.def.id - b.def.id)
    .filter((q) => q.state > 0 || bot.me.level >= q.def.level);
}

const unmet = (quest) => quest.def.objectives.findIndex((o, i) => (quest.counts[i] || 0) < o.need);

function targetsOf(bot, objective) {
  if (objective.kind === 1) return new Set([objective.id]);
  return objective.kind === 3 ? bot.data.monstersDropping(objective.id) : new Set();
}

// A field target well above the bot is left until it has grown.
function tooStrong(bot, objective) {
  const cfgIds = targetsOf(bot, objective);
  if (!cfgIds.size) return false;
  const levels = bot.data.spawns(objective.sceneId || bot.me.scene).filter((m) => cfgIds.has(m.cfgId)).map((m) => m.level);
  return levels.length > 0 && Math.min(...levels) > bot.me.level + TOO_STRONG;
}

// The next thing to do, or null when the quest log offers nothing right now.
function choose(bot) {
  const list = candidates(bot);
  const reachable = (place) => !place.sceneId || actions.canReach(bot, place.sceneId);
  const handIn = list.find((q) => q.state === 2 && bot.me.level >= q.def.endLevel && reachable(q.def.endNpc));
  if (handIn) return { kind: 'handIn', quest: handIn };
  for (const quest of list.filter((q) => q.state === 1)) {
    const index = unmet(quest);
    if (index < 0) continue;
    const objective = quest.def.objectives[index];
    if (reachable(objective) && !tooStrong(bot, objective)) return { kind: 'objective', quest, objective, index };
  }
  const sides = [...bot.model.quests.values()].filter((q) => q.state > 0 && q.def.type !== MAIN && blockState(bot, q) === 'no').length;
  const next = list.find((q) => q.state === 0 && (q.def.type === MAIN || sides < MAX_SIDE) && reachable(q.def.acceptNpc));
  return next ? { kind: 'accept', quest: next } : null;
}

async function goToNpc(bot, ref) {
  if (ref.sceneId && !(await actions.travelTo(bot, ref.sceneId))) return null;
  const npc = actions.npcsOf(bot).find((n) => n.id === ref.id) || (ref.x ? ref : null);
  if (!npc || !(await actions.talkTo(bot, npc))) return null;
  return npc;
}

const taskReply = (quest, act) => (id, p) => {
  if (id !== S.taskResult || p.task !== quest.def.id || p.act !== act) return false;
  return p.ok ? true : 'refused';
};

// Reading the dialog before answering.
const read = (bot, quest, type) => bot.think(1500 * Math.max(1, quest.def.pages[type] || 1), 0.4);

async function accept(bot, quest) {
  const npc = await goToNpc(bot, quest.def.acceptNpc);
  if (!npc) return failed(bot, quest, 'accept npc unreachable');
  await read(bot, quest, 1);
  const got = await bot.request('quest.accept', out.accept(npc.id, quest.def.id), taskReply(quest, 1));
  if (!got) failed(bot, quest, 'accept refused');
}

async function handIn(bot, quest) {
  const npc = await goToNpc(bot, quest.def.endNpc);
  if (!npc) return failed(bot, quest, 'hand-in npc unreachable');
  await read(bot, quest, 2);
  const got = await bot.request('quest.handin', out.complete(npc.id, quest.def.id), taskReply(quest, 3));
  if (!got) return failed(bot, quest, 'hand-in refused');
  bot.progress('quests');
}

// Catches the wild horse an objective asks for: walk up, start the capture, finish it after 3 s.
async function catchHorse(bot, quest, objective) {
  const find = () => actions.nearest(bot, [...bot.model.entities.values()]
    .filter((e) => e.type === 'monster' && bot.data.horseId(bot.me.scene, e.cfgId) === objective.id));
  let horse = find();
  if (!horse) {
    await actions.walkTo(bot, objective.x, objective.y, { within: 3, stopWhen: () => !!find() });
    horse = find();
    if (!horse) return failed(bot, quest, 'no such horse in sight');
  }
  if (!(await actions.walkTo(bot, horse.x, horse.y, { within: 3 }))) return failed(bot, quest, 'horse unreachable');
  bot.send(out.stop(bot.me.x, bot.me.y, 0));
  await bot.think(600);
  const started = await bot.request('horse.catch', out.catchStart(horse.id), (id, p) =>
    id === S.capture || (id === S.notice && /bắt thú/i.test(p.text) ? p.text : false), 5000);
  if (!started) return failed(bot, quest, 'capture refused');
  await bot.sleep(3300);
  bot.send(out.catchEnd());
  await bot.think(1500);
}

async function work(bot, { quest, objective }) {
  if (objective.kind === 2) {
    const npc = await goToNpc(bot, { ...objective, id: objective.id });
    if (!npc) return failed(bot, quest, 'talk npc unreachable');
    await read(bot, quest, 3);
    if (!(await bot.request('quest.talk', out.taskTalk(objective.id, quest.def.id), taskReply(quest, 2)))) failed(bot, quest, 'talk refused');
    return;
  }
  if (objective.sceneId && !(await actions.travelTo(bot, objective.sceneId))) return failed(bot, quest, 'map unreachable');
  if (objective.kind === 8) return catchHorse(bot, quest, objective);
  if (objective.kind === 52 || objective.kind === 53) {
    // The server counts it when the character stands there.
    if (!(await actions.walkTo(bot, objective.x, objective.y, { within: 1 }))) return failed(bot, quest, 'place unreachable');
    await bot.think(2000);
    if (unmet(quest) >= 0 && quest.def.objectives[unmet(quest)] === objective) failed(bot, quest, 'place not counted');
    return;
  }
  const cfgIds = targetsOf(bot, objective);
  // Bought objectives, and collect items no monster drops, come from a shop.
  if (!cfgIds.size) {
    if (!(await actions.buyItem(bot, objective.id, objective.need))) failed(bot, quest, 'nobody sells the item');
    return;
  }
  const spots = bot.data.spawns(bot.me.scene).filter((m) => cfgIds.has(m.cfgId));
  // Without a known spawn, walk to the objective point: the server places quest monsters there.
  const spot = spots.length ? null : objective.x ? { x: objective.x, y: objective.y } : null;
  const deaths = bot.deaths || 0;
  const killed = await actions.hunt(bot, { cfgIds, spot });
  if ((bot.deaths || 0) > deaths) return failed(bot, quest, 'died on this target');
  if (killed) { bot.questMisses = 0; return; }
  if (++bot.questMisses > 8) { bot.questMisses = 0; failed(bot, quest, 'target not found'); }
}

// Adds the time just spent on a quest; true when it has gone too long without any progress.
function stuck(bot, quest, spentMs) {
  const signature = quest.state + ':' + quest.counts.join(',');
  const clocks = bot.questClocks || (bot.questClocks = new Map());
  let clock = clocks.get(quest.def.id);
  if (!clock || clock.signature !== signature) clocks.set(quest.def.id, (clock = { signature, spent: 0 }));
  clock.spent += spentMs;
  if (clock.spent < STUCK_MS) return false;
  clocks.delete(quest.def.id);
  return true;
}

async function giveUp(bot, quest) {
  if (quest.state > 0 && quest.def.canAbandon)
    await bot.request('quest.abandon', out.abandon(quest.def.id), taskReply(quest, 4));
  setAside(bot, quest, 'no progress');
}

// One quest action. False when there is nothing to do.
async function questStep(bot) {
  bot.questMisses ||= 0;
  const next = choose(bot);
  if (!next) return false;
  bot.step(bot.scenario, `quest.${next.kind}:${next.quest.def.id}`);
  const t0 = Date.now();
  if (next.kind === 'handIn') await handIn(bot, next.quest);
  else if (next.kind === 'accept') await accept(bot, next.quest);
  else {
    await work(bot, next);
    if (bot.model.quests.has(next.quest.def.id) && stuck(bot, next.quest, Date.now() - t0)) await giveUp(bot, next.quest);
  }
  return true;
}

module.exports = { questStep, choose, blockState, failed, setAside, stuck, STUCK_MS, CAN_DO, MAIN };

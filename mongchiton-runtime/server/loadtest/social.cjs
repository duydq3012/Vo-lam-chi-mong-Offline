// Chat, friends, teams, trades between bots and the information panels.
'use strict';
const { S, out } = require('./protocol.cjs');
const actions = require('./actions.cjs');

const talk = require('./chat.cjs');

const WHISPER = 2, TEAM = 3;
const PUBLIC = ['greet', 'party', 'trade', 'map', 'boss'];
// Meeting point for trades: beside the village head on the starter map, which every level may enter.
const MEETING = { scene: actions.VILLAGE, x: 125, y: 99 }; // the 5x5 around it is open ground
const MEETING_MS = 90000;

async function chat(bot) {
  if (!talk.mayTalk(bot)) return; // whispers and team lines share the quiet time of public ones
  const roll = bot.rng.next();
  await bot.think(1800, 0.6); // typing
  const text = talk.line('reply', bot.rng);
  if (roll < 0.2) {
    // Whispers only ever go to another bot.
    const other = bot.coordinator.pick(bot);
    if (!other) return;
    talk.spoke(bot);
    await bot.request('chat.whisper', out.chat2(WHISPER, other.me.name, text), (id, p) => {
      if (id === S.chat2) return p.from === bot.me.id && p.channel === WHISPER;
      return id === S.notice && /trực tuyến|từ chối|chính mình/.test(p.text) ? p.text : false;
    }, 6000);
  } else if (roll < 0.35 && bot.model.team.members.length > 1) {
    talk.spoke(bot);
    await bot.request('chat.team', out.chat2(TEAM, '', text), (id, p) => id === S.chat2 && p.from === bot.me.id && p.channel === TEAM, 6000);
  } else {
    await talk.say(bot, bot.rng.pick(PUBLIC), roll < 0.65 ? talk.WORLD : talk.NEAR);
  }
}

async function addFriend(bot) {
  const other = bot.coordinator.pick(bot, (b) => !bot.friends?.has(b.me.id));
  if (!other) return;
  (bot.friends ||= new Set()).add(other.me.id);
  await bot.think(1500);
  bot.send(out.friendAdd(other.me.id));
  bot.result('friend.request', true);
}

async function teamUp(bot) {
  if (bot.model.team.members.length > 1) {
    // Now and then leave, so teams keep forming.
    if (bot.rng.chance(0.25)) {
      await bot.request('team.leave', out.teamLeave(), (id) => id === S.teamInfo, 5000);
    }
    return;
  }
  const other = bot.coordinator.pick(bot, (b) => b.model.team.members.length < 2);
  if (!other) return;
  await bot.think(1200);
  const got = await bot.request('team.invite', out.teamInvite(other.me.id), (id, p) => {
    if (id !== S.notice) return false;
    return p.text.startsWith('Đã gửi lời mời') ? true : /tổ đội|trực tuyến|đội/.test(p.text) ? p.text : false;
  }, 6000);
  if (!got) return;
  const joined = await bot.wait((id, p) => id === S.teamInfo && p.members.length > 1, 12000);
  bot.result('team.joined', !!joined, joined ? {} : { reason: 'not accepted' });
  if (joined) bot.progress('teams');
}

async function goToMeeting(bot) {
  if (!(await actions.travelTo(bot, MEETING.scene))) return false;
  return actions.walkTo(bot, MEETING.x + bot.rng.int(-2, 2), MEETING.y + bot.rng.int(-2, 2), { within: 1 });
}

// The invited side of a meeting: walk there and stay until the trade is over.
async function attendMeeting(bot) {
  const meeting = bot.meeting;
  if (!(await goToMeeting(bot))) { bot.meeting = null; return; }
  while (bot.meeting === meeting && Date.now() < meeting.until) await bot.sleep(1000);
  if (bot.meeting === meeting) bot.meeting = null;
}

async function arrangeTrade(bot) {
  const other = bot.coordinator.pick(bot, (b) => !b.meeting && !b.trade && b.scenario === 'social');
  if (!other) return false;
  const meeting = { until: Date.now() + MEETING_MS, with: bot.me.id };
  other.meeting = meeting;
  bot.meeting = { until: meeting.until, with: other.me.id };
  try {
    if (!(await goToMeeting(bot))) return false;
    const close = () => {
      const e = bot.model.entities.get(other.me.id);
      return e && Math.max(Math.abs(e.x - bot.me.x), Math.abs(e.y - bot.me.y)) <= 8;
    };
    // A partner who gave up clears its side of the meeting.
    while (!close() && Date.now() < meeting.until && other.online && other.meeting === meeting) await bot.sleep(1000);
    if (!close() || !bot.meeting) { bot.result('trade.meet', false, { reason: 'partner did not arrive' }); return false; }
    bot.result('trade.meet', true);
    await bot.think(1200);
    const opened = await bot.request('trade.open', out.tradeRequest(other.me.id), (id, p) => {
      if (id === S.tradeOpen) return true;
      return id === S.notice && /giao dịch|trực tuyến/.test(p.text) && !p.text.startsWith('Đã gửi') ? p.text : false;
    }, 12000);
    if (!opened) return false;
    while (bot.trade && Date.now() < meeting.until) await bot.sleep(500);
    return true;
  } finally {
    bot.meeting = null;
    other.meeting = null;
  }
}

// Both sides run this once S872 opens the window: offer, lock, confirm.
async function carryOutTrade(bot) {
  const trade = bot.trade;
  const active = () => bot.trade === trade;
  // Never hand anything to a real player, however the window came to be open.
  if (!bot.coordinator.has(trade.peer)) { bot.send(out.tradeCancel()); return; }
  await bot.think(1800);
  if (!active()) return;
  const copper = Math.min(Math.floor(bot.me.copper), bot.rng.int(1, 50));
  if (copper > 0) bot.send(out.tradeCopper(copper));
  if (bot.rng.chance(0.5)) {
    const drugs = bot.data.hpDrugs();
    const item = bot.model.findItem((it) => drugs.has(it.id) && !it.bind && !bot.coordinator.plan?.holds(it.id));
    if (item) { await bot.think(1000); if (active()) bot.send(out.tradeAddItem(item.slot)); }
  }
  await bot.think(2000);
  if (!active()) return;
  bot.send(out.tradeLock());
  const deadline = Date.now() + 30000;
  while (active() && !trade.peerLocked && Date.now() < deadline) await bot.sleep(300);
  if (!active()) return;
  if (!trade.peerLocked) { bot.send(out.tradeCancel()); return; }
  await bot.think(900);
  if (active()) bot.send(out.tradeConfirm());
  while (active() && Date.now() < deadline) await bot.sleep(300);
  if (active()) {
    bot.send(out.tradeCancel());
    bot.trade = null;
    bot.result('trade.complete', false, { reason: 'timeout' });
  }
}

const PANELS = {
  sheet: [() => out.sheet(), S.sheet],
  team: [() => out.teamInfo(), S.teamInfo],
  teamList: [() => out.teamList(), S.teamList],
  friends: [() => out.friendList(), S.friendRows],
  ranking: [() => out.rankList(), S.rankList],
  myRank: [() => out.rankOwn(), S.rankOwn],
  mall: [(bot) => out.mall(bot.rng.int(1, 4)), S.mall],
};

async function openPanel(bot, name = bot.rng.pick([...Object.keys(PANELS), 'look', 'look'])) {
  if (name === 'look') {
    const players = [...bot.model.entities.values()].filter((e) => e.type === 'player');
    const target = players.length ? bot.rng.pick(players).id : bot.coordinator.pick(bot)?.me.id;
    if (!target) return;
    await bot.request('panel.look', out.look(target), (id) => id === S.look1510, 6000);
  } else {
    const [packet, answer] = PANELS[name];
    await bot.request('panel.' + name, packet(bot), (id) => id === answer, 6000);
  }
  await bot.think(2500); // reading it
}

module.exports = { chat, addFriend, teamUp, arrangeTrade, attendMeeting, carryOutTrade, openPanel, PANELS, MEETING };

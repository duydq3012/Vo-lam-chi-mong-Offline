// What bots say and how often. In live mode each bot has its own long quiet time between lines, so
// the channel reads like a handful of players and not like a machine.
'use strict';
const { S, out } = require('./protocol.cjs');

const NEAR = 0, WORLD = 1;
const QUIET_MS = 20 * 60000; // median time between two lines of one bot

const LINES = {
  greet: ['chào cả nhà', 'hi mọi người', 'chào ae', 'hello map', 'có ai không', 'mọi người khỏe không', 'ghé ngang chút', 'alo alo', 'chào các đại hiệp', 'mới vào, chào nha'],
  levelup: ['lên cấp {level} rồi hehe', 'ding {level}', 'yeah cấp {level}', 'cuối cùng cũng lên {level}', 'lên {level} rồi ae ơi', '{level} rồi, cày tiếp', 'lên cấp nhanh phết', 'được cấp {level} =))'],
  party: ['có ai đi chung không', 'tìm đội train {map}', 'ai train chung ko', 'thiếu 1 slot, ai đi k', 'cần người đi chung cho vui', 'lập đội đi ae', 'ai rảnh đi cùng mình với', 'đánh một mình buồn quá'],
  trade: ['ai bán thuốc không', 'thuốc ở shop hơi mắc nha', 'hết thuốc rồi huhu', 'ai dư đồ cho xin với', 'túi đầy quá', 'về bán đồ cái đã', 'kiếm đồng khó ghê', 'đồ này bán được nhiêu ta'],
  map: ['{map} đông ghê', 'quái {map} trâu quá', 'đường đi {map} xa thật', 'cảnh {map} đẹp phết', 'ai biết NPC nhiệm vụ ở đâu ko', 'lạc đường rồi =))', 'quái hồi nhanh ghê', 'mới qua {map}, hơi ngợp'],
  boss: ['nghe nói có boss quanh đây', 'boss ra chưa ae', 'gặp boss là chạy thôi', 'ai thấy boss hú mình nha', 'đánh boss không, mình yếu lắm', 'boss rớt gì ngon không nhỉ'],
  morning: ['chào buổi sáng', 'sáng sớm cày tí', 'ăn sáng chưa mọi người', 'sáng nay mát ghê', 'làm ly cafe rồi train'],
  noon: ['trưa rồi ăn gì đây', 'tranh thủ nghỉ trưa chơi tí', 'buồn ngủ quá', 'đi ăn cơm đã', 'trưa nóng thật'],
  evening: ['tối nay đông vui nhỉ', 'đi làm về mệt quá', 'ăn tối xong lên cày', 'tối nay quyết lên vài cấp', 'có ai cày đêm không'],
  night: ['khuya rồi còn ai thức không', 'mất ngủ nên cày', 'đêm vắng ghê', 'thức khuya mai lại than', 'train tí rồi ngủ'],
  bye: ['bb mọi người', 'mình off đây', 'đi ngủ đây', 'out nha ae', 'mai gặp lại', 'g9 cả nhà', 'đi tí mình quay lại', 'off đây, mai cày tiếp'],
  reply: ['ok', 'uh', 'uhm', '=))', 'haha', 'hihi', 'chuẩn', 'thật á', 'oke luôn', 'kkk', ':v', 'ừ đúng rồi', 'vậy hả', 'hay đó'],
};

const recent = []; // the last lines said by any bot, so they are not repeated right away

function line(context, rng, values = {}) {
  const pool = LINES[context];
  let text = rng.pick(pool);
  for (let i = 0; i < 5 && recent.includes(text); i++) text = rng.pick(pool);
  recent.push(text);
  if (recent.length > 25) recent.shift();
  return text.replace('{level}', values.level ?? '').replace('{map}', values.map || 'map này');
}

function timeOfDay(hour) {
  if (hour >= 5 && hour < 11) return 'morning';
  if (hour >= 11 && hour < 14) return 'noon';
  if (hour >= 17 && hour < 23) return 'evening';
  if (hour >= 23 || hour < 5) return 'night';
  return null;
}

const quietFor = (bot, median = QUIET_MS) => bot.rng.logNormal(median * (bot.talkGap ||= bot.rng.logNormal(1, 0.5)), 0.6) / bot.config.timeScale;
const mayTalk = (bot) => !bot.config.live || Date.now() >= (bot.talkAt || 0);
// Starts the quiet time after a line on any channel.
const spoke = (bot) => { if (bot.config.live) bot.talkAt = Date.now() + quietFor(bot); };

// Says one line of `context`. Returns false when the bot keeps quiet.
async function say(bot, context, channel = bot.rng.chance(0.6) ? WORLD : NEAR) {
  if (!bot.ready || bot.me.dead || !mayTalk(bot)) return false;
  spoke(bot);
  const text = line(context, bot.rng, { level: bot.me.level, map: bot.data.scene(bot.me.scene)?.name });
  const got = await bot.request(channel === WORLD ? 'chat.world' : 'chat.near', out.chat(channel, text),
    (id, p) => id === S.chat && p.from === bot.me.id, 6000);
  if (got) bot.progress('chats');
  return !!got;
}

function ambientContext(bot) {
  const roll = bot.rng.next();
  const time = timeOfDay(bot.config.hour?.() ?? 12);
  if (roll < 0.3 && time) return time;
  if (roll < 0.5) return 'party';
  if (roll < 0.65) return 'trade';
  if (roll < 0.72) return 'boss';
  return 'map';
}

// Runs beside the scenario of a live session: an opening greeting now and then, then rare remarks.
async function ambient(bot) {
  // A new session does not start by talking.
  bot.talkAt = Math.max(bot.talkAt || 0, Date.now() + quietFor(bot, QUIET_MS / 10));
  let greeted = false;
  while (!bot.leaving && !bot.stopping) {
    await bot.sleep(Math.max(500, 60000 / bot.config.timeScale));
    if (!bot.online || !bot.ready || !mayTalk(bot) || !bot.rng.chance(0.25)) continue;
    await say(bot, greeted || bot.rng.chance(0.6) ? ambientContext(bot) : 'greet');
    greeted = true;
  }
}

// Reactions in live mode: a brag on level up, sometimes a short answer to another bot's line.
function react(bot, context) {
  const chance = context === 'levelup' ? 0.35 : 0.03;
  if (!mayTalk(bot) || !bot.rng.chance(chance)) return;
  bot.later(bot.rng.logNormal(5000, 0.5), () => say(bot, context));
}

// Loot shouts: every bot that picks up blue-or-better gear or a skill book says so on the world channel
// and offers it for sale. They skip the quiet time of ordinary talk, but one bot shouts at most once a
// LOOT_GAP: pieces found meanwhile wait and go out together in the next line, so none is left out.
const LOOT_GAP_MS = 60000;
const COLOUR = { 2: 'Lam', 3: 'Lục', 4: 'Tím' };
const LOOT_LINES = [
  'vừa nhặt được {items}, ai cần pm mình nha',
  'bán {items}, ghé sạp mình ở {town}',
  'rớt {items} nè, ai lấy không',
  'có {items}, giá mềm, ai cần ib',
  'ngon, ra {items}. ai mua không ae',
  '{items} mới nhặt, để lại cho ai cần',
];
// "Tên (Lục)" for gear, "Bí kíp Tên" for a book.
const lootName = (def, quality) => (def.kind === 5 ? `bí kíp ${def.name}` : `${def.name} (${COLOUR[quality] || 'Lam'})`);

function announceLoot(bot, def, quality) {
  (bot.lootPending ||= []).push(lootName(def, quality));
  if (bot.lootTimer) return;
  const wait = Math.max(0, (bot.lootAt || 0) - Date.now()) + bot.rng.logNormal(3000, 0.4);
  bot.lootTimer = true;
  bot.later(wait, async () => {
    bot.lootTimer = false;
    const names = bot.lootPending.splice(0);
    if (!names.length || !bot.ready || bot.me.dead) { if (names.length) bot.lootPending.unshift(...names); return; }
    bot.lootAt = Date.now() + LOOT_GAP_MS;
    const shown = names.length > 3 ? `${names.slice(0, 3).join(', ')} và ${names.length - 3} món nữa` : names.join(', ');
    const text = bot.rng.pick(LOOT_LINES).replace('{items}', shown).replace('{town}', bot.data.scene(20002)?.name || 'Tương Dương');
    spoke(bot);
    const got = await bot.request('chat.loot', out.chat(WORLD, text), (id, p) => id === S.chat && p.from === bot.me.id, 6000);
    if (got) bot.progress('lootShouts');
    else bot.lootPending.unshift(...names);
  });
}

module.exports = { LINES, LOOT_LINES, mayTalk, spoke, say, ambient, react, line, timeOfDay, announceLoot, lootName, NEAR, WORLD };

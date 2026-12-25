// Live mode: the bots keep a world populated for days. Each one alternates play sessions and breaks,
// and the number online follows the time of day in Vietnam.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { Bot } = require('./bot.cjs');
const { createRecorder } = require('./recorder.cjs');
const { createWorldData } = require('./world-data.cjs');
const { createCoordinator } = require('./coordinator.cjs');
const { createMarket } = require('./market.cjs');
const { createPlan } = require('./plan.cjs');
const { createRng } = require('./rng.cjs');
const { scenarios } = require('./scenarios/index.cjs');
const { life } = require('./session.cjs');
const chat = require('./chat.cjs');

// Mostly characters living their life (quests, then training and selling; strolls and socialising are
// short detours inside it), a few stall keepers and a few AFK in town.
const LIVE_MIX = 'lifecycle:85,merchant:10,idle:5';
const VN_OFFSET_MS = 7 * 3600000; // Asia/Ho_Chi_Minh, no daylight saving
const MINUTE = 60000;

// [hour, share of the peak]; linear in between.
const CURVE = [[0, 0.55], [1, 0.4], [2, 0.25], [4, 0.2], [6, 0.22], [7, 0.3], [9, 0.5], [12, 0.65], [14, 0.55], [17, 0.65], [19, 0.95], [20, 1], [22, 1], [23, 0.85], [24, 0.55]];

const vnHour = (ms) => ((ms + VN_OFFSET_MS) % 86400000) / 3600000;

function dailyShare(hour) {
  const h = ((hour % 24) + 24) % 24;
  const i = CURVE.findIndex(([at]) => at > h);
  const [a, x] = CURVE[i - 1], [b, y] = CURVE[i];
  return x + ((y - x) * (h - a)) / (b - a);
}

const targetOnline = (peak, hour) => Math.max(1, Math.round(peak * dailyShare(hour)));

const clip = (v, min, max) => Math.min(max, Math.max(min, v));
const sessionMs = (rng) => clip(rng.logNormal(50 * MINUTE, 0.5), 20 * MINUTE, 120 * MINUTE);
const breakMs = (rng) => clip(rng.logNormal(35 * MINUTE, 0.9), 10 * MINUTE, 240 * MINUTE);

function weighted(mix, rng) {
  let roll = rng.next() * mix.reduce((n, m) => n + m.weight, 0);
  for (const m of mix) if ((roll -= m.weight) < 0) return m.name;
  return mix[mix.length - 1].name;
}

const sleep = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) return resolve();
  const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
  const timer = setTimeout(done, ms);
  signal?.addEventListener('abort', done, { once: true });
});

// Settles when `promise` does, or after `ms`.
async function within(promise, ms) {
  let timer;
  await Promise.race([promise, new Promise((resolve) => { timer = setTimeout(resolve, ms); })]);
  clearTimeout(timer);
}

async function runLive(config, { signal, print = console.log } = {}) {
  const recorder = createRecorder({
    out: config.out, logPackets: config.logPackets, rolling: true, maxSamples: 5000, maxBuckets: 360,
    meta: { base: config.base, count: config.count, pool: config.accounts.length, seed: config.seed, mix: config.mix, pace: config.pace, auth: config.auth, live: true },
  });
  const plan = createPlan({ base: config.base, key: config.loadtestKey, rng: createRng(config.seed + ':plan'), log: (fields) => recorder.log('-', 'market.plan', fields) });
  const coordinator = createCoordinator(recorder, createRng(config.seed + ':coordinator'),
    { market: createMarket({ ...config.market, file: path.join(config.out, 'market.json') }), plan });
  const data = createWorldData();
  recorder.setOnline(() => coordinator.online());

  // The clock of the daily rhythm; --time-scale and --clock-hour exist to try a day out quickly.
  const realStart = Date.now();
  const start = config.clockHour === null ? realStart : realStart + (config.clockHour - vnHour(realStart)) * 3600000;
  const now = () => start + (Date.now() - realStart) * config.timeScale;
  config.hour = () => vnHour(now());

  const schedule = createRng(config.seed + ':schedule');
  const bots = config.accounts.map((account) => Object.assign(
    new Bot({ account, config, data, recorder, rng: createRng(`${config.seed}:${account}`), coordinator }),
    { session: null, restUntil: 0 },
  ));
  const running = new Set();
  const stopping = new AbortController();
  const stop = () => stopping.abort();
  signal?.addEventListener('abort', stop, { once: true });
  if (signal?.aborted) stop();

  async function play(bot, length) {
    const session = { until: Date.now() + length, end: new AbortController() };
    bot.session = session;
    bot.leaving = false;
    bot.scenario = weighted(config.mix, bot.rng);
    bot.abort = new AbortController();
    recorder.setScenario(bot.account, bot.scenario);
    recorder.log(bot.account, 'session', { phase: 'start', minutes: Math.round((length * config.timeScale) / MINUTE) });
    try {
      const lived = life(bot, scenarios[bot.scenario]);
      const talking = talkWhileOnline(bot);
      while (!stopping.signal.aborted && Date.now() < session.until)
        await sleep(Math.min(1000, Math.max(50, session.until - Date.now())), stopping.signal);
      if (!stopping.signal.aborted && bot.online && bot.rng.chance(0.15)) {
        bot.talkAt = 0;
        await chat.say(bot, 'bye').catch(ignoreInterrupted);
      }
      bot.leaving = true;
      bot.abort.abort();
      await within(Promise.all([lived, talking]), 8000);
      bot.abort = new AbortController();
      await bot.logout();
    } catch (error) {
      recorder.error(bot.account, 'session', error.stack || error.message);
    } finally {
      bot.drop();
      bot.session = null;
      bot.restUntil = Date.now() + breakMs(bot.rng) / config.timeScale;
      recorder.log(bot.account, 'session', { phase: 'end' });
    }
  }

  function ignoreInterrupted(error) { if (error.name !== 'Interrupted') throw error; }

  // Restarted after every reconnect, since a disconnect interrupts it.
  async function talkWhileOnline(bot) {
    while (!bot.leaving && !stopping.signal.aborted) {
      try {
        if (bot.online && bot.ready) await chat.ambient(bot);
      } catch (error) {
        if (error.name !== 'Interrupted') recorder.error(bot.account, 'chat', error.message);
      }
      await sleep(1000, stopping.signal);
    }
  }

  // One login or one early logout per turn, so arrivals and departures are spread out.
  function turn() {
    const target = targetOnline(config.count, config.hour());
    const active = bots.filter((b) => b.session);
    if (active.length < target) {
      const rested = bots.filter((b) => !b.session && Date.now() >= b.restUntil);
      if (!rested.length) return;
      const bot = schedule.pick(rested);
      // The first logins join "mid-session", so they do not all leave together later.
      const share = Date.now() - realStart < (config.ramp * 1000) / config.timeScale ? 0.25 + 0.75 * schedule.next() : 1;
      const run = play(bot, (sessionMs(bot.rng) * share) / config.timeScale);
      running.add(run);
      run.finally(() => running.delete(run));
    } else if (active.length > target) {
      const leaving = active.filter((b) => b.session.until > Date.now()).sort((a, b) => a.session.until - b.session.until);
      // Sessions already ending are on their way out and no longer count.
      if (leaving.length > target) leaving[0].session.until = Date.now();
    }
  }

  function report() {
    try {
      const s = recorder.status();
      const memory = process.memoryUsage();
      const state = {
        at: new Date().toISOString(), vnHour: Math.round(config.hour() * 10) / 10,
        online: coordinator.online(), sessions: bots.filter((b) => b.session).length, target: targetOnline(config.count, config.hour()),
        actionsPerSecond: s.actionsPerSecond, errors: s.errors, inPerSecond: s.inPerSecond, outPerSecond: s.outPerSecond,
        rssMB: Math.round(memory.rss / 1048576), heapMB: Math.round(memory.heapUsed / 1048576), logBytes: recorder.logBytes(),
      };
      print(Object.entries(state).map(([k, v]) => `${k}=${v}`).join(' '));
      const market = coordinator.market.summary();
      recorder.log('-', 'status', { ...state, market });
      fs.writeFileSync(path.join(config.out, 'status.json'), JSON.stringify({ ...state, market, summary: recorder.summary({ timeline: false }) }, null, 2));
    } catch (error) {
      console.error('status failed:', error.message);
    }
  }

  plan.start();
  const sampler = setInterval(() => recorder.sample(), 1000);
  const reporter = setInterval(report, config.statusEvery * MINUTE);
  const gap = (config.ramp * 1000) / config.count / config.timeScale;
  while (!stopping.signal.aborted) {
    try { turn(); }
    catch (error) { recorder.error('-', 'schedule', error.stack || error.message); }
    await sleep(Math.max(100, gap * (0.5 + schedule.next())), stopping.signal);
  }

  print(`stopping: logging out ${coordinator.online()} bots`);
  clearInterval(reporter);
  plan.stop();
  await within(Promise.all([...running]), 20000);
  for (const bot of bots) { bot.stop(); bot.drop(); }
  clearInterval(sampler);
  signal?.removeEventListener('abort', stop);
  report();
  return recorder.close();
}

module.exports = { runLive, dailyShare, targetOnline, vnHour, sessionMs, breakMs, weighted, LIVE_MIX };

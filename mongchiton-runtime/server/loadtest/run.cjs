#!/usr/bin/env node
// Load-test bots. Usage: node server/loadtest/run.cjs --help
// Secrets come from the environment only: LOADTEST_PASSWORD (bot accounts) and LOADTEST_KEY
// (sent as X-Loadtest-Key). Neither is printed or logged.
'use strict';
const path = require('node:path');
const { parseArgs } = require('node:util');
const { Bot } = require('./bot.cjs');
const { createRecorder } = require('./recorder.cjs');
const { createWorldData } = require('./world-data.cjs');
const { createCoordinator } = require('./coordinator.cjs');
const { createMarket, BUDGET } = require('./market.cjs');
const { createPlan } = require('./plan.cjs');
const { createRng } = require('./rng.cjs');
const { scenarios, parseMix, assign, DEFAULT_MIX } = require('./scenarios/index.cjs');
const { life } = require('./session.cjs');
const { runLive, LIVE_MIX } = require('./live.cjs');
const { createNames } = require('./names.cjs');

const HELP = `node server/loadtest/run.cjs [options]
  --base <url>          server origin (default http://127.0.0.1:3100)
  --count <n>           bots (default 10)
  --prefix <text>       account and character prefix, lt -> lt001 (default lt)
  --first <n>           number of the first bot (default 1)
  --password <text>     bot password; prefer the LOADTEST_PASSWORD environment variable
  --auth <portal|open>  portal = register/login/ticket like a player (default); open = OPEN_LOGIN=1 servers
  --ramp <s>            spread logins over this many seconds (default 30)
  --duration <s>        run time including the ramp (default 300); Ctrl+C ends earlier
  --mix <list>          scenario weights (default ${DEFAULT_MIX})
  --seed <n>            random seed (default 1)
  --pace <x>            multiplier on human pauses, below 1 is busier (default 1)
  --out <dir>           log directory (default loadtest-logs/<timestamp>)
  --log-packets <mode>  all | important | none (default important)
  --names <mode>        account = name characters after the account; realistic = player-like names
  --market-budget <n>   copper a day all bots together may pay real players for stall stock (default ${BUDGET};
                        0 = never buy from players; env LOADTEST_MARKET_BUDGET)
  --market-player-cap <n>  of that, at most to one player (default a quarter; env LOADTEST_MARKET_PLAYER_CAP)
  --market-item-cap <n>    of that, at most for one item (default a fifth; env LOADTEST_MARKET_ITEM_CAP)

Live mode (--live or --duration 0): runs until SIGTERM/Ctrl+C. --count is the number online at the
evening peak (default 40); defaults become prefix ltbot, ramp 600, pace 1.5, log-packets none,
realistic names, mix ${LIVE_MIX}.
  --pool <n>            accounts that take turns (default twice --count)
  --status-every <min>  minutes between status lines (default 5)
  --time-scale <x>      testing: run sessions, breaks and the daily clock x times faster
  --clock-hour <h>      testing: start the daily clock at this Vietnam hour`;

function readConfig(argv, env = process.env) {
  const { values } = parseArgs({
    args: argv,
    options: {
      base: { type: 'string', default: 'http://127.0.0.1:3100' }, count: { type: 'string' },
      prefix: { type: 'string' }, first: { type: 'string', default: '1' }, password: { type: 'string' },
      auth: { type: 'string', default: 'portal' }, ramp: { type: 'string' }, duration: { type: 'string', default: '300' },
      mix: { type: 'string' }, seed: { type: 'string', default: '1' }, pace: { type: 'string' },
      out: { type: 'string' }, 'log-packets': { type: 'string' }, help: { type: 'boolean', default: false },
      live: { type: 'boolean', default: false }, names: { type: 'string' }, pool: { type: 'string' },
      'status-every': { type: 'string', default: '5' }, 'time-scale': { type: 'string', default: '1' }, 'clock-hour': { type: 'string' },
      'market-budget': { type: 'string' }, 'market-player-cap': { type: 'string' }, 'market-item-cap': { type: 'string' },
    },
  });
  if (values.help) return { help: true };
  const live = values.live || Number(values.duration) === 0;
  const defaults = live
    ? { count: '40', prefix: 'ltbot', ramp: '600', mix: LIVE_MIX, pace: '1.5', 'log-packets': 'none', names: 'realistic' }
    : { count: '10', prefix: 'lt', ramp: '30', mix: DEFAULT_MIX, pace: '1', 'log-packets': 'important', names: 'account' };
  for (const [name, value] of Object.entries(defaults)) values[name] ??= value;
  if (!['account', 'realistic'].includes(values.names)) throw new Error('--names must be account or realistic');
  const number = (name, min, max) => {
    const v = Number(values[name]);
    if (!Number.isFinite(v) || v < min || v > max) throw new Error(`--${name} must be between ${min} and ${max}`);
    return v;
  };
  const base = new URL(values.base);
  if (!['http:', 'https:'].includes(base.protocol)) throw new Error('--base must be an http or https URL');
  if (!['portal', 'open'].includes(values.auth)) throw new Error('--auth must be portal or open');
  if (!['all', 'important', 'none'].includes(values['log-packets'])) throw new Error('--log-packets must be all, important or none');
  if (!/^[a-z0-9_]{1,20}$/.test(values.prefix)) throw new Error('--prefix must be 1-20 characters of a-z, 0-9, _');
  const count = Math.floor(number('count', 1, 1000)), first = Math.floor(number('first', 0, 100000));
  values.pool ??= String(live ? count * 2 : count);
  const pool = live ? Math.floor(number('pool', count, 2000)) : count;
  const accounts = Array.from({ length: pool }, (_, i) => values.prefix + String(first + i).padStart(3, '0'));
  if (accounts.some((a) => a.length < 4)) throw new Error('account names need at least 4 characters: use a longer prefix');
  const password = values.password || env.LOADTEST_PASSWORD || '';
  if (values.auth === 'portal') {
    if (password.length < 6 || password.length > 128) throw new Error('set LOADTEST_PASSWORD (6 to 128 characters)');
    if (accounts.some((a) => password.toLowerCase().includes(a))) throw new Error('the password must not contain an account name');
  }
  // Flag, then environment, then the ledger's own default (undefined).
  const copper = (name, envName) => {
    values[name] ??= env[envName] || undefined;
    return values[name] === undefined ? undefined : Math.floor(number(name, 0, 2 ** 31 - 1));
  };
  const market = {
    budget: copper('market-budget', 'LOADTEST_MARKET_BUDGET'),
    playerCap: copper('market-player-cap', 'LOADTEST_MARKET_PLAYER_CAP'),
    itemCap: copper('market-item-cap', 'LOADTEST_MARKET_ITEM_CAP'),
  };
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const seed = Math.floor(number('seed', 0, 2 ** 31));
  return {
    base: base.origin, count, accounts, password, auth: values.auth, loadtestKey: env.LOADTEST_KEY || '',
    ramp: number('ramp', 0, 3600), duration: live ? 0 : number('duration', 1, 86400), mix: parseMix(values.mix),
    seed, pace: number('pace', 0.05, 20), logPackets: values['log-packets'],
    live, names: values.names === 'realistic' ? createNames(seed, accounts) : null,
    timeScale: live ? number('time-scale', 1, 1000) : 1, statusEvery: number('status-every', 0.05, 1440),
    clockHour: values['clock-hour'] === undefined ? null : number('clock-hour', 0, 24),
    out: path.resolve(values.out || path.join('loadtest-logs', live ? 'live' : stamp)), market,
  };
}

async function run(config, { signal, print = console.log } = {}) {
  const recorder = createRecorder({
    out: config.out, logPackets: config.logPackets,
    meta: { base: config.base, count: config.count, seed: config.seed, mix: config.mix, ramp: config.ramp, pace: config.pace, auth: config.auth },
  });
  const plan = createPlan({ base: config.base, key: config.loadtestKey, rng: createRng(config.seed + ':plan'), log: (fields) => recorder.log('-', 'market.plan', fields) });
  const coordinator = createCoordinator(recorder, createRng(config.seed + ':coordinator'),
    { market: createMarket({ ...config.market, file: path.join(config.out, 'market.json') }), plan });
  plan.start();
  const data = createWorldData();
  recorder.setOnline(() => coordinator.online());
  const assigned = assign(config.mix, config.count, createRng(config.seed + ':mix'));
  const bots = [], lives = [], starts = [];
  let finish;
  const finished = new Promise((resolve) => { finish = resolve; });

  config.accounts.forEach((account, i) => {
    const rng = createRng(`${config.seed}:${account}`);
    const bot = new Bot({ account, config, data, recorder, rng, coordinator });
    bot.scenario = assigned[i];
    bots.push(bot);
    starts.push(setTimeout(() => {
      recorder.setScenario(account, bot.scenario);
      lives.push(life(bot, scenarios[bot.scenario]));
    }, (i * config.ramp * 1000) / config.count));
  });

  const sampler = setInterval(() => recorder.sample(), 1000);
  const report = setInterval(() => {
    const s = recorder.status();
    print(`t=${s.seconds}s online=${coordinator.online()}/${config.count} actions/s=${s.actionsPerSecond} errors=${s.errors} in/s=${s.inPerSecond} out/s=${s.outPerSecond}`);
  }, 10000);
  const deadline = setTimeout(() => finish('duration'), config.duration * 1000);
  const onAbort = () => finish('stopped');
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) finish('stopped');

  const why = await finished;
  print(`stopping (${why}): logging out ${coordinator.online()} bots`);
  starts.forEach(clearTimeout);
  clearTimeout(deadline);
  clearInterval(report);
  plan.stop();
  signal?.removeEventListener('abort', onAbort);
  for (const bot of bots) bot.stop();
  await Promise.all(bots.map((bot) => bot.logout().catch((error) => recorder.error(bot.account, 'logout', error.message))));
  let guard;
  await Promise.race([Promise.all(lives), new Promise((resolve) => { guard = setTimeout(resolve, 10000); })]);
  clearTimeout(guard);
  for (const bot of bots) bot.drop();
  clearInterval(sampler);
  return recorder.close();
}

async function main() {
  let config;
  try { config = readConfig(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exit(2); }
  if (config.help) return console.log(HELP);
  const stop = new AbortController();
  const interrupt = () => {
    if (stop.signal.aborted) process.exit(130);
    console.log('interrupt: logging out, press again to quit at once');
    stop.abort();
  };
  process.on('SIGINT', interrupt);
  process.on('SIGBREAK', interrupt);
  process.on('SIGTERM', interrupt);
  // A fault in one bot's background work is reported and the others keep playing.
  process.on('unhandledRejection', (error) => console.error('unhandled:', error?.stack || error));
  console.log(config.live
    ? `live: up to ${config.count} of ${config.accounts.length} bots -> ${config.base}, seed ${config.seed}, logs ${config.out}`
    : `${config.count} bots -> ${config.base}, ${config.duration}s, ramp ${config.ramp}s, seed ${config.seed}, logs ${config.out}`);
  const summary = await (config.live ? runLive : run)(config, { signal: stop.signal });
  console.log(`done: protocol errors ${summary.protocolErrors}, summary in ${path.join(config.out, 'summary.md')}`);
  // A request still in flight must not hold the stop back.
  setTimeout(() => process.exit(0), 2000).unref();
}

if (require.main === module) main().catch((error) => { console.error(error.stack || error.message); process.exit(1); });

module.exports = { run, readConfig };

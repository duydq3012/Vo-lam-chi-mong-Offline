// Keeps one bot playing: connect, run its scenario, and reconnect with exponential backoff and jitter
// after a dropped connection, a refused login or a server restart.
'use strict';

const MAX_BACKOFF_MS = 60000;
const STABLE_MS = 30000; // a connection that lasted this long resets the backoff

// A wait while offline, ended early by stop or by the end of the session.
function idle(bot, ms) {
  bot.abort = new AbortController();
  return bot.sleep(ms);
}

async function life(bot, scenario) {
  let failures = 0;
  const over = () => bot.stopping || bot.leaving;
  while (!over()) {
    let connected = false, since = 0;
    try {
      connected = await bot.connect();
      if (connected) {
        since = Date.now();
        await scenario.run(bot);
      }
    } catch (error) {
      if (error.name !== 'Interrupted') bot.recorder.error(bot.account, 'bot', error.message);
      if (!connected && !over())
        bot.result('login', false, { reason: error.name === 'Interrupted' ? 'connection closed: ' + (bot.kicked || '') : error.message });
    }
    if (over()) break;
    if (connected && Date.now() - since >= STABLE_MS) failures = 0;
    try {
      if (connected && bot.online) {
        await bot.logout();
        await idle(bot, scenario.offline?.(bot) ?? 5000);
      } else {
        // After a lost connection the client reconnects with the token it has. A takeover by another
        // login waits longest.
        const token = connected && !bot.kicked ? bot.token : null;
        bot.drop();
        bot.token = token;
        const backoff = /nơi khác/.test(bot.kicked || '') ? MAX_BACKOFF_MS : Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.min(failures++, 16));
        await idle(bot, backoff * (0.5 + bot.rng.next()));
      }
    } catch (error) {
      if (error.name !== 'Interrupted') bot.recorder.error(bot.account, 'bot', error.message);
    }
  }
}

module.exports = { life };

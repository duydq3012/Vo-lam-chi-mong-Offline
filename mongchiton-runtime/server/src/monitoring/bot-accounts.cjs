// Which characters belong to load-test bots: the account is a configured prefix followed by its number
// (ltbot001). Operator information only: nothing player-facing may depend on showing it.
const rules = require('../../data/economy.json');   // botAccountPrefixes, read at call time

function isBot(r) {
  const account = String(r?.account || '').toLowerCase();
  return (rules.botAccountPrefixes || []).some(p => account.startsWith(p) && /^\d{3,}$/.test(account.slice(p.length)));
}

module.exports = { isBot };

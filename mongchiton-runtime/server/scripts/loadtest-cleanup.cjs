// Removes load-test accounts and their characters from the JSON state. The server must be stopped:
// a running server keeps the state in memory and would write the removed rows back.
//
//   node server/scripts/loadtest-cleanup.cjs                      dry run (prefix "lt"), changes nothing
//   node server/scripts/loadtest-cleanup.cjs --prefix lt --yes    back up STATE_FILE, then remove
//   --state <file>   another state file (default: env STATE_FILE, else server/storage/state.json)
//
// Every account whose name starts with the prefix is removed, so read the dry run first: a player
// account that happens to start with it is listed with a warning.
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_PREFIX = 'lt';
const lower = (value) => String(value || '').toLowerCase();

// Drops every reference to the removed role ids from one remaining role.
function unlink(role, gone) {
  const keep = (list) => list.filter((id) => !gone.has(id));
  for (const key of ['friends', 'blacklist', 'pkPursue']) if (Array.isArray(role[key])) role[key] = keep(role[key]);
  for (const id of Object.keys(role.pkEnemies || {})) if (gone.has(Number(id))) delete role.pkEnemies[id];
  if (gone.has(role.cishaTarget)) delete role.cishaTarget;
  if (gone.has(role.soloPartner)) delete role.soloPartner;
  const mentor = role.mentor;
  if (mentor) {
    if (gone.has(mentor.master)) mentor.master = 0;
    if (Array.isArray(mentor.disciples)) mentor.disciples = mentor.disciples.filter((d) => !gone.has(d.id));
  }
  const wedding = role.wedding;
  if (wedding) {
    // The same fields a divorce resets (wedding.cjs).
    if (gone.has(wedding.spouse))
      Object.assign(wedding, { spouse: 0, spouseName: '', jade: 0, at: 0, husband: '', wife: '', favor: 0, whispers: [], divorceFrom: 0, swap: 0 });
    else if (gone.has(wedding.divorceFrom)) wedding.divorceFrom = 0;
  }
}

// A guild is stored on its leader's role (guild.cjs): removed members leave it, and a removed leader
// hands it to the highest ranking, longest serving member who stays. No member left = guild gone.
function fixGuilds(db, gone, remaining) {
  const byId = new Map(remaining.map((r) => [r.id, r]));
  const changes = { disbanded: [], handedOver: [] };
  for (const holder of db.roles) {
    const guild = holder.guildData;
    if (!guild) continue;
    guild.applies = (guild.applies || []).filter((a) => !gone.has(a.id));
    const leaderGone = guild.members.some((m) => m.rank === 1 && gone.has(m.id));
    guild.members = guild.members.filter((m) => !gone.has(m.id));
    if (!gone.has(holder.id) && !leaderGone) continue;
    const rank = (m) => m.rank || Number.MAX_SAFE_INTEGER;
    const heirs = guild.members
      .filter((m) => byId.has(m.id) && (!byId.get(m.id).guildData || byId.get(m.id).guildData === guild))
      .sort((a, b) => rank(a) - rank(b) || (a.at || 0) - (b.at || 0));
    delete holder.guildData;
    if (!heirs.length) { changes.disbanded.push(guild.name); continue; }
    heirs[0].rank = 1;
    byId.get(heirs[0].id).guildData = guild;
    changes.handedOver.push({ guild: guild.name, leader: byId.get(heirs[0].id).name });
  }
  return changes;
}

// Changes `db` in place and returns what was removed.
function cleanup(db, prefix = DEFAULT_PREFIX) {
  const match = (name) => lower(name).startsWith(lower(prefix));
  const accounts = Object.keys(db.accounts || {}).filter(match);
  const roles = (db.roles || []).filter((r) => match(r.account));
  const gone = new Set(roles.map((r) => r.id));
  const remaining = (db.roles || []).filter((r) => !gone.has(r.id));
  const guilds = fixGuilds(db, gone, remaining);
  for (const role of remaining) unlink(role, gone);
  db.roles = remaining;
  for (const name of accounts) delete db.accounts[name];
  return { accounts, roles: roles.map((r) => ({ id: r.id, name: r.name, account: r.account, level: r.level })), ...guilds };
}

function parseArgs(argv) {
  const args = { prefix: null, yes: false, state: null };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split(/=(.*)/s);
    if (flag === '--yes') args.yes = true;
    else if (flag === '--prefix' || flag === '--state') {
      const value = inline ?? argv[++i];
      if (!value || value.startsWith('--')) throw Error(flag + ' needs a value');
      args[flag.slice(2)] = value;
    } else throw Error('unknown argument ' + argv[i]);
  }
  if (args.yes && args.prefix === null) throw Error('--yes also needs an explicit --prefix');
  args.prefix ??= DEFAULT_PREFIX;
  if (!/^[a-z0-9_]{2,}$/i.test(args.prefix)) throw Error('prefix must be at least 2 characters of a-z, 0-9, _');
  return args;
}

function run(argv = process.argv.slice(2), env = process.env, log = console.log) {
  const args = parseArgs(argv);
  if (env.MYSQL_URL) throw Error('MYSQL_URL is set: MySQL is authoritative and this script only edits the JSON state');
  const file = path.resolve(args.state || env.STATE_FILE || path.join(__dirname, '../storage/state.json'));
  const raw = fs.readFileSync(file);
  const db = JSON.parse(raw);
  const result = cleanup(db, args.prefix);
  const numbered = new RegExp('^' + args.prefix + '\\d+$', 'i');
  const odd = [...new Set([...result.accounts, ...result.roles.map((r) => r.account)])].filter((name) => !numbered.test(name));

  log(`State file: ${file}`);
  log(`Prefix "${args.prefix}": ${result.accounts.length} account(s), ${result.roles.length} character(s).`);
  for (const name of result.accounts) log('  account ' + name);
  for (const r of result.roles) log(`  character #${r.id} ${r.name} (account ${r.account}, level ${r.level})`);
  for (const h of result.handedOver) log(`  guild "${h.guild}" goes to ${h.leader}`);
  for (const name of result.disbanded) log(`  guild "${name}" has no member left and is removed`);
  if (odd.length) log(`WARNING: not "${args.prefix}" + digits, check these are not real players: ${odd.join(', ')}`);

  if (!args.yes) { log(`Dry run, nothing changed. To remove: --prefix ${args.prefix} --yes (stop the server first).`); return { ...result, applied: false }; }
  if (!result.accounts.length && !result.roles.length) { log('Nothing to remove.'); return { ...result, applied: false }; }

  const backup = `${file}.backup-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  fs.writeFileSync(backup, raw, { flag: 'wx', mode: 0o600 });
  const temp = file + '.cleanup-tmp';
  const handle = fs.openSync(temp, 'w', 0o600);
  try { fs.writeFileSync(handle, JSON.stringify(db)); fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
  fs.renameSync(temp, file);
  log(`Removed. Backup: ${backup}`);
  return { ...result, applied: true, backup };
}

if (require.main === module) {
  try { run(); } catch (error) { console.error('loadtest-cleanup:', error.message); process.exitCode = 1; }
}

module.exports = { cleanup, run, parseArgs, DEFAULT_PREFIX };

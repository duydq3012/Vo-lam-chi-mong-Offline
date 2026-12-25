// Server settings that the admin panel can edit (drop rates, Sóc Báu, welfare, giftcodes, ...).
//
// The defaults stay in server/data/*.json (tracked in git). An admin edit is written as an override to
// <config dir>/<name>.json, which lives under server/storage (not tracked), so a `git pull` never
// overwrites it and deleting the override restores the default.
//
// Every module keeps reading the object that `require()` returned for the default file. Applying an
// override replaces that object's content IN PLACE, so code that reads fields at call time sees the
// change at once; code that derives caches from it registers `onChange(name, fn)` to rebuild them.
// Configs marked `live: false` are read into constants at load time and need a restart.
//
// `init()` must run before the game modules are loaded (server/index.cjs), so a restart-only config
// is already overridden when its module reads it. Tests never call init(), so they see the defaults.
const fs = require('node:fs');
const path = require('node:path');
const registry = require('./registry.cjs');
const { validate, ANY_ITEM } = require('./validate.cjs');

const DATA = path.join(__dirname, '../../data');
let dir = null;
const listeners = new Map();

const defaultFile = name => path.join(DATA, `${name}.json`);
function entry(name) {
  const e = registry.byName.get(name);
  if (!e) throw new Error(`Không có cấu hình "${name}".`);
  return e;
}
// The live object every module shares (the cached result of require()).
function get(name) { entry(name); return require(defaultFile(name)); }
// A fresh copy of the default as it is in git, ignoring any override.
function defaults(name) { entry(name); return JSON.parse(fs.readFileSync(defaultFile(name), 'utf8')); }
const overrideFile = name => dir && path.join(dir, `${name}.json`);
const overridden = name => !!dir && fs.existsSync(overrideFile(name));

function replaceInPlace(target, value) {
  if (Array.isArray(target)) { target.length = 0; target.push(...value); return; }
  for (const k of Object.keys(target)) delete target[k];
  Object.assign(target, value);
}
function notify(name) { for (const fn of listeners.get(name) || []) fn(get(name)); }
// Applies a value in place and rebuilds the derived caches. If a rebuild throws, the previous value
// is put back (and the caches rebuilt from it) before the error is rethrown, so a bad value never
// stays live half-applied.
function apply(name, value) {
  const live = get(name), before = structuredClone(live);
  replaceInPlace(live, structuredClone(value));
  try { notify(name); } catch (error) {
    replaceInPlace(live, before);
    try { notify(name); } catch (again) { console.error(`[config] ${name}: rebuild of the previous value failed`, again); }
    throw new Error(`Không áp dụng được cấu hình "${name}", đã giữ bản cũ: ${error.message}`);
  }
}
function onChange(name, fn) {
  entry(name);
  if (!listeners.has(name)) listeners.set(name, new Set());
  listeners.get(name).add(fn);
  return () => listeners.get(name).delete(fn);
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}
function audit(row) {
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, 'audit.log'), JSON.stringify(row) + '\n');
}
// Keeps the value that is being replaced, so the admin can roll back to it.
function keepHistory(name, at, value) {
  const file = path.join(dir, 'history', `${name}-${at}.json`);
  writeAtomic(file, JSON.stringify(value, null, 2));
}

// Reads every override in `configDir` into the shared objects. Called once at startup.
// An override is checked against the current default first (a `git pull` may have added a key that
// an older override lacks); one that fails is skipped, so it cannot stop the server from booting.
// The item catalog is not loaded this early, so item ids are not checked here.
function init(configDir) {
  dir = configDir;
  const loaded = [];
  for (const { name, fillMissing } of registry.list) {
    if (!overridden(name)) continue;
    try {
      const saved = JSON.parse(fs.readFileSync(overrideFile(name), 'utf8'));
      const { errors, value } = validate(name, fillMissing ? { ...defaults(name), ...saved } : saved, defaults(name), { items: ANY_ITEM });
      if (errors.length) throw new Error(errors.slice(0, 5).join(' '));
      apply(name, value); loaded.push(name);
    } catch (error) { console.error(`[config] ${name}: override ignored, default kept`, error.message); }
  }
  return loaded;
}

function requireDir() { if (!dir) throw new Error('Kho cấu hình chưa được khởi tạo.'); }
// Saves an already validated value as the override and applies it. The value is applied first: if a
// module cannot rebuild from it, nothing is written and the error reaches the caller.
function set(name, value, who = '') {
  requireDir(); entry(name);
  const at = Date.now(), previous = structuredClone(get(name));
  apply(name, value);
  keepHistory(name, at, previous);
  writeAtomic(overrideFile(name), JSON.stringify(value, null, 2) + '\n');
  audit({ at, who, name, action: 'set' });
  return at;
}
// Drops the override: the default from git applies again.
function reset(name, who = '') {
  requireDir(); entry(name);
  const at = Date.now(), previous = structuredClone(get(name));
  apply(name, defaults(name));
  if (overridden(name)) { keepHistory(name, at, previous); fs.rmSync(overrideFile(name)); }
  audit({ at, who, name, action: 'reset' });
  return at;
}
function history(name) {
  entry(name);
  if (!dir) return [];
  const folder = path.join(dir, 'history'), prefix = `${name}-`;
  if (!fs.existsSync(folder)) return [];
  return fs.readdirSync(folder)
    .filter(f => f.startsWith(prefix) && /^\d+\.json$/.test(f.slice(prefix.length)))
    .map(f => Number(f.slice(prefix.length, -5))).sort((a, b) => b - a);
}
function version(name, at) {
  entry(name); requireDir();
  if (!history(name).includes(Number(at))) throw new Error('Không có bản lưu này.');
  return JSON.parse(fs.readFileSync(path.join(dir, 'history', `${name}-${Number(at)}.json`), 'utf8'));
}
function lastChange(name) {
  if (!dir) return null;
  const file = path.join(dir, 'audit.log');
  if (!fs.existsSync(file)) return null;
  const rows = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } });
  return rows.reverse().find(r => r?.name === name) || null;
}

// Default override dir: next to the state file, so an isolated instance (STATE_FILE=/tmp/...) never
// picks up the main server's settings.
function defaultDir(env = process.env) {
  if (env.CONFIG_DIR) return path.resolve(env.CONFIG_DIR);
  const state = env.STATE_FILE || path.join(__dirname, '../../storage/state.json');
  return path.join(path.dirname(path.resolve(state)), 'config');
}

module.exports = { init, get, defaults, overridden, set, reset, history, version, lastChange, onChange, defaultDir, registry };

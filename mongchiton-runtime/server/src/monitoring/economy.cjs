// LOCAL: copper ledger for the operator ("Kinh tế" admin page). It is always on, unlike the optional
// event log: game modules call it where copper changes, it adds up in memory per server-local day and a
// timer writes it to <state dir>/economy-ledger.json. The calls themselves never do I/O.
//
// Money that changes without a call is still counted: sweep() compares every role's holdings (bag +
// depot) with what the calls explain and books the difference as "other".
//
// Call source/sink/transfer/escrow/release AFTER the role object was changed.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const rules = require('../../data/economy.json');

const DAYS_KEPT = 30, LARGE_KEPT = 100, HOUR = 3600000, MINUTE = 60000, FLUSH_MS = 30000;
const holding = r => (r.copper || 0) + (r.depot?.copper || 0);
const pad = n => String(n).padStart(2, '0');
const dayKey = at => { const d = new Date(at); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const bump = (map, key, n) => { map[key] = (map[key] || 0) + n; };

// Tax on a player-to-player payment: floor(amount * rate), so the receiver gets the rest.
function taxOf(amount, rate) {
  if (!(amount > 0) || !(rate > 0)) return 0;
  return Math.floor(amount * Math.min(1, rate) + 1e-9);
}
const percent = rate => `${Math.round(Math.min(1, Math.max(0, rate || 0)) * 1000) / 10}%`;

function createLedger({ now = Date.now, settings = rules, onError = e => console.error('economy ledger', e.code || e.message) } = {}) {
  let days = {}, large = [], watched = [], sold = {}, roles = () => [], file = '', timer = null, dirty = false, chain = Promise.resolve();
  const seen = new Map();    // role id -> holdings the ledger can explain
  const gains = new Map();   // role id -> [[minute, copper received]]

  function bucket() {
    const key = dayKey(now());
    if (!days[key]) {
      days[key] = { created: {}, destroyed: {}, transfers: {} };
      for (const old of Object.keys(days).sort().slice(0, -DAYS_KEPT)) delete days[old];
    }
    dirty = true;
    return days[key];
  }
  // A role the ledger has not seen yet is left alone: sweep() takes its holdings as the baseline.
  function adjust(role, delta) { if (seen.has(role?.id)) seen.set(role.id, seen.get(role.id) + delta); }
  function gain(role, amount) {
    if (role?.id === undefined || !(amount > 0)) return;
    const minute = Math.floor(now() / MINUTE), list = gains.get(role.id) || [];
    const last = list[list.length - 1];
    if (last && last[0] === minute) last[1] += amount; else list.push([minute, amount]);
    while (list.length && list[0][0] <= minute - HOUR / MINUTE) list.shift();
    gains.set(role.id, list);
  }
  function noteLarge(kind, from, to, amount) {
    const threshold = settings.alerts?.transferCopper;
    if (!(threshold > 0) || amount < threshold) return;
    large.push({ at: now(), kind, from: from?.id, fromName: from?.name || '', to: to?.id, toName: to?.name || '', amount });
    if (large.length > LARGE_KEPT) large.splice(0, large.length - LARGE_KEPT);
    dirty = true;
  }
  function traffic(kind, amount, tax) {
    const t = bucket().transfers[kind] ||= { count: 0, volume: 0, tax: 0 };
    t.count++; t.volume += amount; t.tax += tax;
  }

  // Copper created by the game and paid to `role`.
  function source(role, name, amount) {
    if (!(amount > 0)) return;
    bump(bucket().created, name, amount);
    adjust(role, amount);
    if (name !== 'admin') gain(role, amount);   // an operator's grant is not a suspicious gain
  }
  // Copper `role` paid to the game, gone from the economy.
  function sink(role, name, amount) {
    if (!(amount > 0)) return;
    bump(bucket().destroyed, name, amount);
    adjust(role, -amount);
  }
  // `from` paid `amount`; `to` received amount - tax; the tax is destroyed.
  function transfer(kind, from, to, amount, tax = 0) {
    if (!(amount > 0)) return;
    traffic(kind, amount, tax);
    if (tax > 0) bump(bucket().destroyed, 'tax', tax);
    adjust(from, -amount);
    adjust(to, amount - tax);
    gain(to, amount - tax);
    noteLarge(kind, from, to, amount);
  }
  // A player-to-player payment the receiver claims later (wedding red packets): escrow() when it
  // leaves the payer, release() when the receiver takes it. `lost` is the part nobody can claim.
  function escrow(kind, from, to, amount, lost = 0, name = 'other') {
    if (!(amount > 0)) return;
    traffic(kind, amount, 0);
    if (lost > 0) bump(bucket().destroyed, name, lost);
    adjust(from, -amount);
    noteLarge(kind, from, to, amount);
  }
  function release(role, amount) {
    if (!(amount > 0)) return;
    adjust(role, amount);
    gain(role, amount);
  }

  // `to` got Đĩnh Sắt and/or tpoint from another player: each is listed for the operator.
  function received(kind, from, to, { iron = 0, tpoint = 0 } = {}) {
    for (const [what, amount] of [['iron', iron], ['tpoint', tpoint]]) {
      if (!(amount > 0)) continue;
      watched.push({ at: now(), kind, what, from: from?.id, fromName: from?.name || '', to: to?.id, toName: to?.name || '', amount });
      dirty = true;
    }
    if (watched.length > LARGE_KEPT) watched.splice(0, watched.length - LARGE_KEPT);
  }

  // Item units the game or the operator put into the economy, per day and source.
  function itemSource(name, count) {
    if (!(count > 0)) return;
    bump(bucket().items ||= {}, name, count);
  }
  // Units real players bought from bot stalls: per day, and a running total that outlives the days kept.
  function botSale(itemId, count) {
    if (!(count > 0)) return;
    bump(bucket().botSales ||= {}, itemId, count);
    bump(sold, itemId, count);
  }
  const botSales = () => ({ today: { ...days[dayKey(now())]?.botSales }, total: { ...sold } });

  function sweep() {
    const present = new Set();
    for (const r of roles()) {
      present.add(r.id);
      const has = holding(r), known = seen.get(r.id);
      seen.set(r.id, has);
      if (known === undefined || has === known) continue;
      if (has > known) { bump(bucket().created, 'other', has - known); gain(r, has - known); }
      else bump(bucket().destroyed, 'other', known - has);
    }
    for (const [id, had] of seen) {
      if (present.has(id)) continue;
      if (had > 0) bump(bucket().destroyed, 'removed', had);
      seen.delete(id);
      gains.delete(id);
    }
  }

  // Copper each role received in the last hour: [{ roleId, gained }].
  function hourly() {
    const from = Math.floor(now() / MINUTE) - HOUR / MINUTE;
    return [...gains].map(([roleId, list]) => ({ roleId, gained: list.reduce((n, [m, v]) => n + (m > from ? v : 0), 0) }))
      .filter(v => v.gained > 0);
  }
  const total = map => Object.values(map).reduce((a, b) => a + b, 0);
  function summary() {
    return {
      days: Object.keys(days).sort().reverse().map(date => ({
        date, ...structuredClone(days[date]), createdTotal: total(days[date].created), destroyedTotal: total(days[date].destroyed),
      })),
      large: large.slice().reverse(),
      watched: watched.slice().reverse(),
      hourly: hourly(),
    };
  }

  function load() {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') onError(error); return; }
    try {
      const data = JSON.parse(text);
      for (const [date, d] of Object.entries(data.days || {}))
        if (/^\d{4}-\d{2}-\d{2}$/.test(date) && d?.created && d.destroyed && d.transfers) days[date] = d;
      if (Array.isArray(data.large)) large = data.large.slice(-LARGE_KEPT);
      if (Array.isArray(data.watched)) watched = data.watched.slice(-LARGE_KEPT);
      if (data.sold && typeof data.sold === 'object') sold = { ...data.sold };
    } catch (error) {
      // Keep the unreadable file for the operator instead of overwriting it with an empty ledger.
      onError(error);
      try { fs.renameSync(file, `${file}.corrupt`); } catch (again) { onError(again); }
    }
  }
  function flush() {
    if (!file || !dirty) return chain;
    dirty = false;
    const target = file, tmp = `${target}.${process.pid}.tmp`, text = JSON.stringify({ version: 1, days, large, watched, sold });
    chain = chain.then(async () => {
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await fsp.writeFile(tmp, text);
      await fsp.rename(tmp, target);
    }).catch(error => { dirty = true; onError(error); });
    return chain;
  }
  // Takes the current holdings of `list()` as the baseline; call once the roles are loaded.
  function watch(list) {
    roles = list;
    seen.clear();
    for (const r of roles()) seen.set(r.id, holding(r));
  }
  function start(options) {
    file = options.file ? path.resolve(options.file) : '';
    if (file) load();
    watch(options.roles);
    timer = setInterval(() => { try { sweep(); flush(); } catch (error) { onError(error); } }, options.flushMs || FLUSH_MS);
    timer.unref();
  }
  async function close() {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
    sweep();
    await flush();
  }

  return { source, sink, transfer, escrow, release, received, itemSource, botSale, botSales, sweep, summary, watch, start, flush, close };
}

// The process-wide ledger. Until start() (unit tests) it only counts in memory.
module.exports = createLedger();
Object.assign(module.exports, { createLedger, taxOf, percent, holding, ledgerFile: stateFile => path.join(path.dirname(path.resolve(stateFile)), 'economy-ledger.json') });

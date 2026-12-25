// The operator's market plan: which goods the bots keep on the market, how many rows of each and at
// what price per unit. One per bot process, polled from the server and shared by all bots. Without a
// plan (no key, no endpoint, a failed fetch) the bots list by their own rules (stall.cjs).
//
// Players must not be able to tell that the stalls are coordinated: listings of one item are spread
// out in time, each bot asks its own price, and no two bots ask the same price per unit.
'use strict';
const { createRng } = require('./rng.cjs');

const ROUTE = '/lapi/loadtest/market-plan';
const POLL_MS = 2 * 60000;
const POLL_JITTER = 0.2;
const TIMEOUT_MS = 10000;
const GAP_MS = [45000, 90000];    // between two listings of one item, over all bots
const JITTER = [0.03, 0.06];      // a bot's distance from the plan price, up or down
const BAND = 0.07;                // rounding never takes a price further than this from the plan price
const PRICES_KEPT = 500;          // per item
const MAX_COPPER = 2 ** 31 - 1;   // the wire carries an i32

// A number in [0, 1) that depends on the text only (FNV-1a).
function hashed(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0) / 2 ** 32;
}

const natural = (v) => Number.isSafeInteger(v) && v >= 0;

// The server's answer as a plan, or null when it does not have the expected shape. A malformed item
// is dropped on its own.
function parsePlan(data) {
  if (!data || typeof data.paused !== 'boolean' || !natural(data.maxListingsPerBot) || !Array.isArray(data.items)
    || !data.listed || typeof data.listed !== 'object') return null;
  const items = new Map(), listed = new Map();
  for (const row of data.items) {
    if (!row || !natural(row.id) || row.id === 0 || !natural(row.target) || !natural(row.maxPerBot)) continue;
    if (!Number.isFinite(row.price) || row.price < 1 || row.price > MAX_COPPER) continue;
    items.set(row.id, { id: row.id, target: row.target, price: row.price, maxPerBot: row.maxPerBot });
  }
  for (const [id, n] of Object.entries(data.listed)) if (natural(n)) listed.set(Number(id), n);
  return { paused: data.paused, maxRows: data.maxListingsPerBot, items, listed };
}

// The multiples of a `digits`-significant-digit step around `value`, nearest first.
function roundings(value, digits) {
  const step = Math.max(1, 10 ** (Math.floor(Math.log10(value)) - digits + 1));
  const near = Math.round(value / step);
  const reach = Math.min(50, Math.ceil((value * BAND * 2) / step) + 1);
  const list = [near * step];
  for (let k = 1; k <= reach; k++) list.push((near + k) * step, (near - k) * step);
  return list.sort((a, b) => Math.abs(a - value) - Math.abs(b - value));
}

function createPlan({ base = '', key = '', fetch = globalThis.fetch, log = () => {}, now = Date.now, rng = createRng('plan') } = {}) {
  let plan = null;
  let known = new Set();            // item ids of the last plan received: held back even while a fetch fails
  let claims = [];                  // rows bots are putting up or have put up since `listed` was counted
  let seq = 0;                      // orders finished claims against fetches
  let timer = null, stopped = false;
  const gates = new Map();          // item id -> earliest time of its next listing
  const prices = new Map();         // item id -> Map(price per unit -> account)

  const gap = () => GAP_MS[0] + rng.next() * (GAP_MS[1] - GAP_MS[0]);
  const rowsOf = (bot) => bot.model.stall?.rows ?? [];

  async function refresh() {
    if (!key) return false;
    const fetchSeq = ++seq;
    let next = null, status = 0;
    try {
      const response = await fetch(base + ROUTE, { headers: { 'x-loadtest-key': key }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      status = response.status;
      if (status === 200) next = parsePlan(await response.json());
    } catch {
      // Unreachable or not JSON: handled as a failed fetch below.
    }
    if (stopped) return false;
    plan = next;
    if (!next) {
      log({ ok: false, status });
      return false;
    }
    known = new Set(next.items.keys());
    // A row finished before this fetch began is already in `listed`.
    claims = claims.filter((c) => c.doneSeq === null || c.doneSeq > fetchSeq);
    log({ ok: true, items: next.items.size, paused: next.paused });
    return true;
  }

  function schedule() {
    if (stopped) return;
    timer = setTimeout(poll, POLL_MS * (1 + (rng.next() * 2 - 1) * POLL_JITTER));
    timer.unref?.();
  }
  async function poll() {
    try { await refresh(); }
    catch (error) { console.error('market plan:', error.message); }
    schedule();
  }

  // Whether this bot may put up one more row of a plan item now.
  function allows(bot, id) {
    const item = plan?.items.get(id);
    if (!item || plan.paused || now() < (gates.get(id) || 0)) return false;
    const rows = rowsOf(bot);
    if (rows.length >= plan.maxRows || rows.filter((r) => r.id === id).length >= item.maxPerBot) return false;
    return (plan.listed.get(id) || 0) + claims.filter((c) => c.id === id).length < item.target;
  }

  return {
    refresh,
    allows,
    start() {
      if (!key || timer) return;
      stopped = false;
      timer = true;
      poll();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      timer = null;
    },
    get paused() { return !!plan?.paused; },
    // Rows a bot's stall may have in all; no limit without a plan.
    get maxRows() { return plan ? plan.maxRows : Infinity; },
    has: (id) => !!plan?.items.has(id),
    // A plan item is kept for the stall: never sold to a merchant, worn or used.
    holds: (id) => known.has(id),
    // Takes one row of the item's target before the listing is sent, so two bots cannot both take the
    // last one. `done` once it may have gone through; `release` when it certainly did not.
    claim(bot, id) {
      if (!allows(bot, id)) return null;
      const entry = { id, doneSeq: null };
      claims.push(entry);
      gates.set(id, now() + gap());
      return {
        done() {
          entry.doneSeq = ++seq;
          gates.set(id, now() + gap());
        },
        release() { claims = claims.filter((c) => c !== entry); },
      };
    },
    // The asking price of `count` units for this bot: the plan price a few percent up or down, rounded
    // as a person would, and a price per unit no other bot has asked. 0 when there is none.
    price(account, id, count) {
      const item = plan?.items.get(id);
      if (!item) return 0;
      const fair = item.price * count;
      const side = hashed(`side:${account}:${id}`) < 0.5 ? -1 : 1;
      const desired = fair * (1 + side * (JITTER[0] + hashed(`size:${account}:${id}`) * (JITTER[1] - JITTER[0])));
      let used = prices.get(id);
      if (!used) prices.set(id, (used = new Map()));
      const free = (p) => p >= 1 && Math.abs(p - fair) <= fair * BAND && (used.get(p / count) ?? account) === account;
      let price;
      for (let digits = 2; digits <= 5 && price === undefined; digits++) price = roundings(desired, digits).find(free);
      // Goods worth a few copper have too few prices for every bot to differ.
      price ??= Math.max(1, Math.round(desired));
      if (price > MAX_COPPER) return 0;
      used.set(price / count, account);
      if (used.size > PRICES_KEPT) used.delete(used.keys().next().value);
      return price;
    },
  };
}

module.exports = { createPlan, parsePlan, hashed, ROUTE, POLL_MS, GAP_MS, JITTER, BAND };

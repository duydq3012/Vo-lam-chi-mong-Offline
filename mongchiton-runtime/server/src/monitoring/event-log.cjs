// Optional gameplay / server event log: one JSON object per line, for load tests and balance analysis.
// Off unless EVENT_LOG=<path.jsonl> is set; every call is then a no-op. Lines are buffered in memory and
// appended asynchronously, so a game handler never waits for the disk. Schema: docs/LOAD-TEST.md.
const fsp = require('node:fs/promises');
const path = require('node:path');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const { metrics: serverMetrics } = require('./metrics.cjs');

// Lines held while the disk is slow or failing; beyond this new lines are dropped and counted.
const MAX_BUFFERED_LINES = 100000;
const TOP_PACKETS = 10;
const round = (n) => Math.round(n * 100) / 100;

function createEventLog({ file = '', maxBytes = 200 * 1024 * 1024, flushMs = 1000, sampleMs = 5000,
  metrics = serverMetrics, now = Date.now, onError = (e) => console.error('event log', e.code || e.message) } = {}) {
  const enabled = !!file;
  const target = enabled ? path.resolve(file) : '';
  let buffer = [], dropped = 0, size = null, closed = false, failing = false;
  let chain = Promise.resolve(), flushTimer = null, sampleTimer = null, lag = null;
  // Sampler window.
  let tickCount = 0, tickSum = 0, tickMax = 0, saves = 0, saveSum = 0, saveMax = 0, serializeMax = 0;
  const windowPackets = new Map();

  // `subject` is a socket (ws.role), a role, or nothing.
  function emit(ev, subject, fields) {
    if (!enabled || closed) return;
    if (buffer.length >= MAX_BUFFERED_LINES) { dropped++; return; }
    const r = subject?.role || (subject?.id !== undefined ? subject : null);
    const who = r ? { role: r.id, name: r.name, account: r.account, scene: r.scene, x: r.x, y: r.y } : {};
    try { buffer.push(JSON.stringify({ t: now(), ev, ...who, ...fields }) + '\n'); }
    catch (error) { onError(error); }
  }

  async function write(chunk) {
    if (size === null) {
      await fsp.mkdir(path.dirname(target), { recursive: true });
      size = await fsp.stat(target).then((s) => s.size, () => 0);
    }
    const bytes = Buffer.byteLength(chunk);
    if (size > 0 && size + bytes > maxBytes) {
      await fsp.rename(target, target + '.1');
      size = 0;
    }
    await fsp.appendFile(target, chunk);
    size += bytes;
  }

  // Appends are chained, so lines keep their order and two writes never overlap.
  function flush() {
    if (!buffer.length) return chain;
    const lines = buffer;
    buffer = [];
    chain = chain.then(() => write(lines.join(''))).then(
      () => { failing = false; },
      (error) => {
        dropped += lines.length;
        size = null;
        if (!failing) { failing = true; onError(error); }
      },
    );
    return chain;
  }

  // Inbound packet counts: per socket (summarised at logout) and per sampler window.
  function packet(ws, id) {
    if (!enabled) return;
    const own = (ws.packetCounts ||= new Map());
    own.set(id, (own.get(id) || 0) + 1);
    windowPackets.set(id, (windowPackets.get(id) || 0) + 1);
  }
  function tick(ms) {
    tickCount++;
    tickSum += ms;
    if (ms > tickMax) tickMax = ms;
  }
  // One checkpoint write: total duration, and the synchronous JSON.stringify part that blocks the loop.
  function saved(ms, serializeMs) {
    saves++;
    saveSum += ms;
    if (ms > saveMax) saveMax = ms;
    if (serializeMs > serializeMax) serializeMax = serializeMs;
  }

  // Copper / tpoint have no single place where they change, so the sampler reports the net change per window.
  function money(ws) {
    const r = ws.role;
    const cur = { copper: r.copper || 0, gold: r.wallet?.gold || 0, locked: r.wallet?.locked || 0 };
    const old = ws.moneySeen;
    ws.moneySeen = cur;
    if (old && (old.copper !== cur.copper || old.gold !== cur.gold || old.locked !== cur.locked))
      emit('money', ws, { ...cur, dCopper: cur.copper - old.copper, dGold: cur.gold - old.gold, dLocked: cur.locked - old.locked });
  }

  function startSampler(clients) {
    if (!enabled || sampleTimer) return;
    lag = monitorEventLoopDelay({ resolution: 10 });
    lag.enable();
    let at = process.hrtime.bigint(), cpu = process.cpuUsage();
    let packetsIn = metrics.packetsIn, packetsOut = metrics.packetsOut;
    sampleTimer = setInterval(() => {
      const t = process.hrtime.bigint(), seconds = Number(t - at) / 1e9, used = process.cpuUsage(cpu);
      at = t;
      cpu = process.cpuUsage();
      let ready = 0;
      for (const ws of clients) if (ws.ready && ws.role) { ready++; money(ws); }
      const memory = process.memoryUsage();
      const lagMs = (ns) => (lag.count ? round(ns / 1e6) : 0);
      emit('metrics', null, {
        connections: clients.size,
        ready,
        rss: memory.rss,
        heapUsed: memory.heapUsed,
        cpuPct: round((used.user + used.system) / 1e4 / seconds),
        loopP50Ms: lagMs(lag.percentile(50)),
        loopP99Ms: lagMs(lag.percentile(99)),
        loopMaxMs: lagMs(lag.max),
        ticks: tickCount,
        tickAvgMs: tickCount ? round(tickSum / tickCount) : 0,
        tickMaxMs: round(tickMax),
        packetsInPerSec: round((metrics.packetsIn - packetsIn) / seconds),
        packetsOutPerSec: round((metrics.packetsOut - packetsOut) / seconds),
        topPackets: Object.fromEntries([...windowPackets].sort((a, b) => b[1] - a[1]).slice(0, TOP_PACKETS)),
        saves,
        saveAvgMs: saves ? round(saveSum / saves) : 0,
        saveMaxMs: round(saveMax),
        serializeMaxMs: round(serializeMax),
        packetErrors: metrics.packetErrors,
        rateLimited: metrics.rateLimited,
        backpressure: metrics.backpressure,
        dropped,
      });
      packetsIn = metrics.packetsIn;
      packetsOut = metrics.packetsOut;
      tickCount = tickSum = tickMax = saves = saveSum = saveMax = serializeMax = 0;
      windowPackets.clear();
      lag.reset();
    }, sampleMs);
    sampleTimer.unref();
  }

  async function close() {
    if (!enabled) return;
    closed = true;
    clearInterval(flushTimer);
    clearInterval(sampleTimer);
    lag?.disable();
    await flush();
  }

  if (enabled) {
    flushTimer = setInterval(flush, flushMs);
    flushTimer.unref();
  }
  return { enabled, emit, packet, tick, saved, startSampler, flush, close };
}

function fromEnv(env = process.env) {
  const positive = (value, fallback) => (Number(value) > 0 ? Number(value) : fallback);
  return createEventLog({
    file: env.EVENT_LOG || '',
    maxBytes: positive(env.EVENT_LOG_MAX_MB, 200) * 1024 * 1024,
    sampleMs: positive(env.EVENT_LOG_SAMPLE_MS, 5000),
  });
}

// The process-wide log; game modules require this and call emit().
module.exports = fromEnv();
module.exports.createEventLog = createEventLog;
module.exports.fromEnv = fromEnv;

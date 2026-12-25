// Logging and measurement: one JSONL file per bot, run-wide counters and latency samples, and
// summary.json / summary.md at the end.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const { packetName, S, C } = require('./protocol.cjs');

const BUCKET_MS = 10000;
const MAX_SAMPLES = 200000;
const LAG_RESOLUTION_MS = 10;
// Logged in 'important' mode. Broadcast traffic (other entities moving, HP, looks) is only counted.
const IMPORTANT_IN = new Set([
  S.welcome, S.enterScene, S.notice, S.kick, S.revive, S.leaveGame, S.cooldown, S.castFail, S.gain, S.shopList,
  S.shopDone, S.menu, S.taskUpdate, S.taskResult, S.chat2, S.friendRequest, S.teamInvite, S.death,
  S.tradeInvite, S.tradeOpen, S.tradeLock, S.tradeResult,
]);
const QUIET_OUT = new Set([C.pong, C.heartbeat]);
// Closes that mean the server rejected what the bot sent.
const PROTOCOL_CODES = new Set([1002, 1003, 1007, 1009]);
const PROTOCOL_REASONS = /rate limit|queue full|malformed/i;

const round = (n) => Math.round(n * 10) / 10;
const lagMs = (ns) => Math.max(0, round(ns / 1e6 - LAG_RESOLUTION_MS));

function percentiles(samples) {
  const sorted = Float64Array.from(samples).sort();
  const at = (p) => (sorted.length ? round(sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]) : null);
  return { p50: at(0.5), p95: at(0.95), p99: at(0.99) };
}

// One log for the whole process, rotated by size: bots.log, bots.log.1, ... Older files are dropped.
function createRollingLog(file, maxBytes, keep) {
  let pending = '', size = 0, failed = false;
  try { size = fs.statSync(file).size; } catch { /* first run */ }
  const rotated = (i) => (i ? `${file}.${i}` : file);
  function flush() {
    if (!pending) return;
    const chunk = pending;
    pending = '';
    try {
      if (size && size + Buffer.byteLength(chunk) > maxBytes) {
        for (let i = keep - 1; i > 0; i--)
          if (fs.existsSync(rotated(i - 1))) fs.renameSync(rotated(i - 1), rotated(i));
        if (keep === 1) fs.rmSync(file, { force: true });
        size = 0;
      }
      fs.appendFileSync(file, chunk);
      size += Buffer.byteLength(chunk);
      failed = false;
    } catch (error) {
      // A full or unwritable disk costs log lines, never the bots.
      if (!failed) console.error('log write failed:', error.code || error.message);
      failed = true;
    }
  }
  const timer = setInterval(flush, 1000);
  timer.unref();
  return {
    write(line) { pending += line; if (pending.length > 65536) flush(); },
    bytes() {
      let total = 0;
      for (let i = 0; i < keep; i++) try { total += fs.statSync(rotated(i)).size; } catch { /* not yet */ }
      return total;
    },
    close() { clearInterval(timer); flush(); },
  };
}

// Entry types a long-running process keeps; steps and HTTP calls are too chatty for days of running.
const ROLLING_SKIP = new Set(['step', 'http']);
const MAX_REASONS = 50;

// `rolling` is for live mode: one rotated log and bounded statistics.
function createRecorder({ out, logPackets = 'important', meta = {}, rolling = false, maxSamples = MAX_SAMPLES, maxBuckets = Infinity, rotateBytes = 50 * 1024 * 1024, keep = 3, now = Date.now }) {
  const botDir = path.join(out, 'bots');
  fs.mkdirSync(rolling ? out : botDir, { recursive: true });
  const log = rolling ? createRollingLog(path.join(out, 'bots.log'), rotateBytes, keep) : null;
  const started = now();
  let firstBucket = 0;
  const streams = new Map();
  const latencies = new Map(), actions = new Map(), disconnects = new Map(), errors = new Map();
  const packets = { in: new Map(), out: new Map() };
  const progress = new Map(), botScenario = new Map();
  const timeline = [];
  let protocolErrors = 0, online = () => 0, writeFailed = false;
  // Delay inside the bot process itself: when high, the latencies measured here overstate the server's.
  // The histogram holds timer intervals, so the sampling interval is taken off when reported.
  const lag = monitorEventLoopDelay({ resolution: LAG_RESOLUTION_MS });
  lag.enable();

  function bucket() {
    const index = Math.floor((now() - started) / BUCKET_MS);
    while (firstBucket + timeline.length <= index) {
      timeline.push({ t: (firstBucket + timeline.length) * (BUCKET_MS / 1000), online: online(), actions: 0, errors: 0, packetsIn: 0, packetsOut: 0 });
      if (timeline.length > maxBuckets) { timeline.shift(); firstBucket++; }
    }
    return timeline[Math.max(0, index - firstBucket)];
  }

  function line(bot, entry) {
    if (log) {
      if (!ROLLING_SKIP.has(entry.type)) log.write(JSON.stringify({ t: now(), bot, ...entry }) + '\n');
      return;
    }
    let stream = streams.get(bot);
    if (!stream) {
      stream = fs.createWriteStream(path.join(botDir, bot + '.jsonl'), { flags: 'a' });
      stream.on('error', (error) => {
        if (!writeFailed) console.error('log write failed:', error.code || error.message);
        writeFailed = true;
      });
      streams.set(bot, stream);
    }
    stream.write(JSON.stringify({ t: Date.now(), ...entry }) + '\n');
  }

  const bump = (map, key, n = 1) => map.set(key, (map.get(key) || 0) + n);

  return {
    out,
    setOnline(fn) { online = fn; },
    setScenario(bot, scenario) { botScenario.set(bot, scenario); line(bot, { type: 'scenario', scenario }); },
    log(bot, type, fields = {}) { line(bot, { type, ...fields }); },
    packet(bot, dir, id, size, decoded) {
      let stat = packets[dir].get(id);
      if (!stat) packets[dir].set(id, (stat = { count: 0, bytes: 0 }));
      stat.count++;
      stat.bytes += size;
      bucket()[dir === 'in' ? 'packetsIn' : 'packetsOut']++;
      if (logPackets === 'none') return;
      const important = dir === 'out' ? !QUIET_OUT.has(id) : IMPORTANT_IN.has(id);
      if (logPackets === 'important' && !important) return;
      line(bot, { type: 'packet', dir, id, name: packetName(dir, id), size, d: decoded || undefined });
    },
    latency(metric, ms) {
      let m = latencies.get(metric);
      if (!m) latencies.set(metric, (m = { samples: [], count: 0, max: 0, sum: 0 }));
      m.count++;
      m.sum += ms;
      if (ms > m.max) m.max = ms;
      // Past the cap, a rolling window of the latest samples.
      if (m.samples.length < maxSamples) m.samples.push(ms);
      else m.samples[m.count % maxSamples] = ms;
    },
    action(bot, name, ok, detail = {}) {
      let a = actions.get(name);
      if (!a) actions.set(name, (a = { ok: 0, fail: 0, reasons: new Map() }));
      a[ok ? 'ok' : 'fail']++;
      if (!ok && detail.reason) {
        // Notices carry names and countdowns, so distinct reasons have no natural limit.
        const reason = String(detail.reason).slice(0, 120);
        bump(a.reasons, a.reasons.has(reason) || a.reasons.size < MAX_REASONS ? reason : 'other');
      }
      const b = bucket();
      b.actions++;
      if (!ok) b.errors++;
      line(bot, { type: 'action', action: name, ok, scenario: botScenario.get(bot), ...detail });
    },
    error(bot, kind, message) {
      bump(errors, kind);
      bucket().errors++;
      if (kind === 'decode') protocolErrors++;
      line(bot, { type: 'error', kind, message: String(message).slice(0, 300) });
    },
    disconnect(bot, code, reason, expected) {
      if (!expected) {
        bump(disconnects, String(code));
        bucket().errors++;
      }
      if (PROTOCOL_CODES.has(code) || PROTOCOL_REASONS.test(reason || '')) protocolErrors++;
      line(bot, { type: 'disconnect', code, reason, expected });
    },
    progress(bot, key, n = 1) {
      const scenario = botScenario.get(bot) || 'unknown';
      if (!progress.has(scenario)) progress.set(scenario, new Map());
      bump(progress.get(scenario), key, n);
    },
    sample() { const b = bucket(); b.online = Math.max(b.online, online()); },
    // The last complete 10 s bucket, cheap enough to print during the run.
    status() {
      bucket();
      const b = timeline[timeline.length - 2] || timeline[0];
      return {
        seconds: Math.round((now() - started) / 1000), actionsPerSecond: round(b.actions / 10), errors: b.errors,
        inPerSecond: round(b.packetsIn / 10), outPerSecond: round(b.packetsOut / 10),
      };
    },
    logBytes: () => (log ? log.bytes() : 0),
    // How much the recorder holds in memory (checked by the tests).
    sizes: () => ({
      samples: Math.max(0, ...[...latencies.values()].map((m) => m.samples.length)),
      reasons: Math.max(0, ...[...actions.values()].map((a) => a.reasons.size)),
      buckets: timeline.length,
    }),
    summary({ timeline: withTimeline = true } = {}) {
      const seconds = Math.max(1, (now() - started) / 1000);
      const total = (map) => [...map.values()].reduce((a, v) => ({ count: a.count + v.count, bytes: a.bytes + v.bytes }), { count: 0, bytes: 0 });
      const table = (map, dir) => Object.fromEntries([...map].sort((a, b) => b[1].count - a[1].count)
        .map(([id, v]) => [packetName(dir, id) || String(id), v]));
      const tin = total(packets.in), tout = total(packets.out);
      return {
        ...meta,
        startedAt: new Date(started).toISOString(),
        durationSeconds: round(seconds),
        protocolErrors,
        botEventLoopDelayMs: { p50: lagMs(lag.percentile(50)), p99: lagMs(lag.percentile(99)), max: lagMs(lag.max) },
        latencyMs: Object.fromEntries([...latencies].sort().map(([k, m]) =>
          [k, { count: m.count, avg: round(m.sum / m.count), ...percentiles(m.samples), max: round(m.max) }])),
        actions: Object.fromEntries([...actions].sort().map(([k, a]) =>
          [k, { ok: a.ok, fail: a.fail, reasons: Object.fromEntries([...a.reasons].sort((x, y) => y[1] - x[1]).slice(0, 8)) }])),
        disconnects: Object.fromEntries(disconnects),
        errors: Object.fromEntries(errors),
        packets: {
          in: { ...tin, perSecond: round(tin.count / seconds), kbPerSecond: round(tin.bytes / seconds / 1024) },
          out: { ...tout, perSecond: round(tout.count / seconds), kbPerSecond: round(tout.bytes / seconds / 1024) },
          byIdIn: table(packets.in, 'in'),
          byIdOut: table(packets.out, 'out'),
        },
        scenarios: Object.fromEntries([...progress].map(([k, v]) => [k, Object.fromEntries(v)])),
        timeline: withTimeline ? timeline : undefined,
      };
    },
    async close() {
      const summary = this.summary();
      lag.disable();
      log?.close();
      fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2));
      fs.writeFileSync(path.join(out, 'summary.md'), markdown(summary));
      await Promise.all([...streams.values()].map((s) => new Promise((resolve) => (s.destroyed ? resolve() : s.end(resolve)))));
      return summary;
    },
  };
}

function markdown(s) {
  const rows = (head, list) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...list.map((r) => `| ${r.join(' | ')} |`)].join('\n');
  return [
    '# Load test summary',
    '',
    `Target: ${s.base} | bots: ${s.count} | seed: ${s.seed} | started: ${s.startedAt} | duration: ${s.durationSeconds} s`,
    '',
    `Packets: in ${s.packets.in.perSecond}/s (${s.packets.in.kbPerSecond} KB/s), out ${s.packets.out.perSecond}/s (${s.packets.out.kbPerSecond} KB/s). Protocol errors: ${s.protocolErrors}.`,
    '',
    `Bot process event loop delay (ms): p50 ${s.botEventLoopDelayMs.p50}, p99 ${s.botEventLoopDelayMs.p99}, max ${s.botEventLoopDelayMs.max}.`,
    '',
    '## Latency (ms)',
    '',
    rows(['metric', 'count', 'p50', 'p95', 'p99', 'max'], Object.entries(s.latencyMs).map(([k, m]) => [k, m.count, m.p50, m.p95, m.p99, m.max])),
    '',
    '## Actions',
    '',
    rows(['action', 'ok', 'fail', 'top failure'], Object.entries(s.actions).map(([k, a]) => [k, a.ok, a.fail, Object.keys(a.reasons)[0] || ''])),
    '',
    '## Disconnects and errors',
    '',
    rows(['kind', 'count'], [
      ...Object.entries(s.disconnects).map(([k, v]) => ['close ' + k, v]),
      ...Object.entries(s.errors).map(([k, v]) => ['error ' + k, v]),
    ]),
    '',
    '## Scenario progress',
    '',
    rows(['scenario', 'progress'], Object.entries(s.scenarios).map(([k, v]) => [k, Object.entries(v).map(([a, b]) => `${a}=${b}`).join(', ')])),
    '',
    '## Timeline (10 s)',
    '',
    rows(['t (s)', 'online', 'actions/s', 'error %', 'in/s', 'out/s'], s.timeline.map((b) =>
      [b.t, b.online, round(b.actions / 10), b.actions ? round((100 * b.errors) / b.actions) : 0, round(b.packetsIn / 10), round(b.packetsOut / 10)])),
    '',
  ].join('\n');
}

module.exports = { createRecorder, percentiles };

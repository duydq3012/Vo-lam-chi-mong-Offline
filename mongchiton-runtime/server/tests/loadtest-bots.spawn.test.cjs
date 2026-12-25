const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const PORT = 32491;

test('five bots log in through the portal, walk and kill monsters without protocol errors', { timeout: 110000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mct-loadtest-'));
  const outDir = path.join(dir, 'logs');
  let server, bots, serverLog = '', botLog = '';
  try {
    server = spawn(process.execPath, ['server/index.cjs'], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(PORT), OPEN_LOGIN: '1', OFFLINE: '1', MYSQL_URL: '', REDIS_URL: '', STATE_FILE: path.join(dir, 'state.json'), CDN_MISS_LOG: path.join(dir, 'miss.json') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    server.stdout.on('data', (d) => { serverLog += d; });
    server.stderr.on('data', (d) => { serverLog += d; });
    await once(server.stdout, 'data');
    // The walk from the spawn point to the first level-1 monsters alone takes over half a minute.
    // Five accounts stay within the portal's registrations-per-IP limit.
    bots = spawn(process.execPath, ['server/loadtest/run.cjs', '--base', `http://127.0.0.1:${PORT}`, '--count', '5',
      '--ramp', '3', '--duration', '60', '--pace', '0.3', '--mix', 'farmer:2,newbie:1,wanderer:1,social:1', '--seed', '1', '--out', outDir], {
      cwd: ROOT, env: { ...process.env, LOADTEST_PASSWORD: 'bot-test-password', LOADTEST_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    bots.stdout.on('data', (d) => { botLog += d; });
    bots.stderr.on('data', (d) => { botLog += d; });
    const [code] = await once(bots, 'exit');
    assert.equal(code, 0, botLog);

    const summary = JSON.parse(await fs.readFile(path.join(outDir, 'summary.json'), 'utf8'));
    const ok = (action) => summary.actions[action]?.ok || 0;
    const report = JSON.stringify({ actions: summary.actions, errors: summary.errors, disconnects: summary.disconnects });
    assert.equal(summary.protocolErrors, 0, report);
    assert.deepEqual(summary.disconnects, {}, report);
    assert.equal(ok('login'), 5, report);
    assert.ok(ok('walk') > 0, report);
    assert.ok(ok('cast.damage') > 0, report);
    assert.ok(ok('fight') > 0, report);
    assert.ok(summary.latencyMs['login.sceneReady'].count >= 5, report);
    assert.equal((await fs.readdir(path.join(outDir, 'bots'))).length, 5);
    assert.match(await fs.readFile(path.join(outDir, 'summary.md'), 'utf8'), /## Latency/);
    assert.doesNotMatch(botLog, /bot-test-password/);
    assert.doesNotMatch(serverLog, /^(packet|handler|auto tick) /m, serverLog);
  } finally {
    for (const child of [bots, server]) {
      if (child && child.exitCode === null) { const exit = once(child, 'exit'); child.kill(); await exit; }
    }
    await fs.rm(dir, { recursive: true, force: true });
  }
});

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { WebSocket } = require('ws');
const { createLoadtestCheck } = require('../src/auth/loadtest-key.cjs');

const KEY = 'test-loadtest-key-0123456789';
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('the key check is off without a long enough key and exact when on', () => {
  const warnings = [];
  assert.equal(createLoadtestCheck(undefined)(undefined), false);
  assert.equal(createLoadtestCheck('')(''), false);
  assert.equal(createLoadtestCheck('short', (w) => warnings.push(w))('short'), false);
  assert.equal(warnings.length, 1);
  assert.ok(!warnings[0].includes('short '), 'the key itself is not printed');
  const check = createLoadtestCheck(KEY);
  assert.equal(check(KEY), true);
  for (const wrong of [undefined, '', KEY + 'x', KEY.slice(1), [KEY]]) assert.equal(check(wrong), false);
});

function frame(id, body) {
  const b = Buffer.alloc(6 + body.length);
  b.writeUInt16BE(b.length);
  b.writeInt32BE(id, 2);
  body.copy(b, 6);
  return b;
}

// Also the end-to-end check of the event log on a real server.
test('server: the right key skips the rate limits, a wrong one does not; events are logged', { timeout: 60000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mct-loadtest-')), port = 32371;
  const log = path.join(dir, 'events.jsonl');
  const child = spawn(process.execPath, ['server/index.cjs'], {
    env: {
      ...process.env, OPEN_LOGIN: '', MYSQL_URL: '', REDIS_URL: '', PORT: String(port), STATE_FILE: path.join(dir, 'state.json'),
      LOADTEST_KEY: KEY, EVENT_LOG: log, EVENT_LOG_SAMPLE_MS: '100', CDN_MISS_LOG: path.join(dir, 'miss.log'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  const base = `http://127.0.0.1:${port}`;
  const post = async (route, body, { key, token } = {}) => {
    const headers = { 'content-type': 'application/json' };
    if (key) headers['x-loadtest-key'] = key;
    if (token) headers.authorization = 'Bearer ' + token;
    const res = await fetch(base + route, { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const rows = async () => {
    const text = await fs.readFile(log, 'utf8').catch(() => '');
    return text.split('\n').filter(Boolean).map(JSON.parse);
  };
  const untilRow = async (pick) => {
    for (let i = 0; i < 300; i++) {
      const found = (await rows()).find(pick);
      if (found) return found;
      await delay(20);
    }
    throw Error('event not logged');
  };
  let ws;
  try {
    for (let i = 0; i < 200; i++) { try { await fetch(base + '/healthz'); break; } catch { await delay(50); } }
    // Registration allows 5 per hour per IP.
    const register = (i, key) => post('/lapi/register', { account: 'lt' + String(i).padStart(3, '0'), password: 'longenough' }, { key });
    for (let i = 1; i <= 7; i++) assert.equal((await register(i, KEY)).status, 200, 'keyed register ' + i);
    for (let i = 8; i <= 12; i++) assert.equal((await register(i)).status, 200, 'keyed requests did not use up the limit');
    assert.equal((await register(13)).status, 429);
    assert.equal((await register(14, KEY + 'x')).status, 429);
    assert.equal((await register(15, KEY)).status, 200);

    // Login: 10 failures per account and IP.
    const bad = (key) => post('/lapi/login', { account: 'lt001', password: 'wrong-password' }, { key });
    for (let i = 0; i < 11; i++) assert.equal((await bad(KEY)).status, 401);
    for (let i = 0; i < 10; i++) assert.equal((await bad()).status, 401);
    assert.equal((await bad()).status, 429);
    assert.equal((await bad('not-the-key-at-all-000000')).status, 429);

    const login = await post('/lapi/login', { account: 'lt001', password: 'longenough' }, { key: KEY });
    assert.equal(login.status, 200);
    const token = login.body.session;
    // Tickets: 10 a minute per account, on the portal route and on /api/ticket.
    for (let i = 0; i < 12; i++) assert.equal((await post('/lapi/ticket', { server: 1000 }, { key: KEY, token })).status, 200);
    const game = async () => {
      const { body } = await post('/lapi/ticket', { server: 1000 }, { key: KEY, token });
      return (await post('/api/login', { ticket: body.ticket })).body.token;
    };
    const session = await game();
    for (let i = 0; i < 12; i++) assert.equal((await post('/api/ticket', { token: session }, { key: KEY })).status, 200);
    for (let i = 0; i < 10; i++) assert.equal((await post('/api/ticket', { token: session })).status, 200);
    assert.equal((await post('/api/ticket', { token: session })).status, 429);
    assert.equal((await post('/api/ticket', { token: session }, { key: KEY })).status, 200);

    const { body: { role } } = await post('/api/role/create', { token: session, name: 'lt001', party: 1, head: 10 });
    ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { 'user-agent': 'lt-bot', 'x-real-ip': '10.1.2.3' } });
    await once(ws, 'open');
    const hello = Buffer.alloc(8 + Buffer.byteLength(session));
    hello.writeUInt16BE(3);
    hello.writeUInt16BE(Buffer.byteLength(session), 2);
    hello.write(session, 4);
    hello.writeInt32BE(role.id, 4 + Buffer.byteLength(session));
    ws.send(frame(1, hello));
    await untilRow((r) => r.ev === 'login');
    const ready = Buffer.alloc(4);
    ready.writeInt32BE(20001);
    ws.send(frame(2, ready));
    const chat = Buffer.from([0, 0, 6, ...Buffer.from('secret')]);
    ws.send(frame(4, chat));
    await untilRow((r) => r.ev === 'chat');
    await untilRow((r) => r.ev === 'metrics' && r.ready === 1);
    ws.close(1000, 'bye');
    const logout = await untilRow((r) => r.ev === 'logout');

    const all = await rows();
    assert.deepEqual(all.filter((r) => r.ev === 'role_create').map((r) => r.role), [role.id]);
    const entered = all.find((r) => r.ev === 'login');
    assert.equal(entered.account, 'lt001');
    assert.equal(entered.ip, '10.1.2.3');
    assert.equal(entered.userAgent, 'lt-bot');
    assert.deepEqual([all.find((r) => r.ev === 'scene').via, all.find((r) => r.ev === 'scene').to], ['login', 20001]);
    assert.equal(all.find((r) => r.ev === 'chat').length, 6);
    assert.equal(logout.code, 1000);
    assert.equal(logout.reason, 'bye');
    assert.deepEqual(logout.packets, { 1: 1, 2: 1, 4: 1 });
    const text = await fs.readFile(log, 'utf8');
    assert.ok(!text.includes('secret'), 'chat text is not logged');
    assert.ok(!text.includes(KEY) && !output.includes(KEY), 'the key is never logged');
  } finally {
    ws?.terminate();
    if (child.exitCode === null) { const exit = once(child, 'exit'); child.kill(); await exit; }
    await fs.rm(dir, { recursive: true, force: true });
  }
});

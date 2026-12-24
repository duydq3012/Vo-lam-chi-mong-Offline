// C1140 over the real socket: the frame passes size validation and is answered with S1141.
const { test } = require('node:test'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process'), { once } = require('node:events');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { WebSocket } = require('ws');

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const frame = (id, body = Buffer.alloc(0)) => { const b = Buffer.alloc(6 + body.length); b.writeUInt16BE(b.length); b.writeInt32BE(id, 2); body.copy(b, 6); return b; };
async function until(fn) { for (let i = 0; i < 300; i++) { const v = fn(); if (v) return v; await delay(10); } throw Error('Timed out waiting for packet'); }

test('a self-play spot request is answered and keeps the socket open', { timeout: 30000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mct-spot-')), port = 43877;
  const child = spawn(process.execPath, ['server/index.cjs'], { cwd: path.join(__dirname, '../..'), stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, OPEN_LOGIN: '1', OFFLINE: '1', MYSQL_URL: '', REDIS_URL: '', PORT: String(port),
      STATE_FILE: path.join(dir, 'state.json'), CDN_MISS_LOG: path.join(dir, 'miss.json') } });
  let ws;
  try {
    await once(child.stdout, 'data');
    const api = async (route, body) => (await fetch(`http://127.0.0.1:${port}/api/${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    const { token } = await api('login', { account: 'spot' }), { role } = await api('role/create', { token, name: 'spot', party: 1, head: 10 });
    ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await once(ws, 'open');
    const messages = [];
    ws.on('message', (b) => messages.push(b));
    const got = (id) => messages.find((b) => b.readInt32BE(2) === id);
    const hello = Buffer.alloc(8 + Buffer.byteLength(token));
    hello.writeUInt16BE(3); hello.writeUInt16BE(Buffer.byteLength(token), 2); hello.write(token, 4); hello.writeInt32BE(role.id, 4 + Buffer.byteLength(token));
    ws.send(frame(1, hello));
    await until(() => got(102));
    const ready = Buffer.alloc(4); ready.writeInt32BE(got(102).readInt32BE(6));
    ws.send(frame(2, ready));
    await until(() => got(103) || got(113));
    ws.send(frame(1140));
    const reply = await until(() => got(1141));
    assert.ok(reply.readInt32BE(6) > 0, 'a scene is suggested for a new character');
    assert.ok(reply.readInt32BE(14) > 0);
    assert.equal(ws.readyState, WebSocket.OPEN);
  } finally {
    ws?.terminate();
    if (child.exitCode === null) { const exit = once(child, 'exit'); child.kill(); await exit; }
    await fs.rm(dir, { recursive: true, force: true });
  }
});

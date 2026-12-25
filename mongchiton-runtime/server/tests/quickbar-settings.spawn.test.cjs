// Over-the-wire: the skill-bar (C1403 -> S1404), settings (C590 -> S596) and guide (C592) packets pass
// codec.cjs and the gameplay chain, and a fresh login replays S1404, S595 and S598.
const { test } = require('node:test'); const assert = require('node:assert/strict');
const { spawn } = require('node:child_process'); const { once } = require('node:events');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path'); const { WebSocket } = require('ws');
const delay = ms => new Promise(r => setTimeout(r, ms));
function frame(id, body = Buffer.alloc(0)) { const b = Buffer.alloc(6 + body.length); b.writeUInt16BE(b.length); b.writeInt32BE(id, 2); body.copy(b, 6); return b; }
async function until(fn) { for (let i = 0; i < 300; i++) { const v = fn(); if (v) return v; await delay(10); } throw Error('Timed out waiting for packet'); }
const bodyOf = b => b.subarray(6);
const lastId = (msgs, id) => msgs.filter(b => b.readInt32BE(2) === id).at(-1);

test('skill-bar, settings and guide packets are wired and replayed at login', { timeout: 30000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mct-quickbar-'));
  const port = 43793, state = path.join(dir, 'state.json');
  let child; const sockets = [];
  child = spawn(process.execPath, ['server/index.cjs'], { env: { ...process.env,
    OPEN_LOGIN: '1', OFFLINE: '1', MYSQL_URL: '', REDIS_URL: '', PORT: String(port), STATE_FILE: state,
    SAVE_INTERVAL_MS: '60000', CDN_MISS_LOG: path.join(dir, 'miss.log') }, stdio: ['ignore', 'pipe', 'pipe'] });
  const api = async (route, body) => (await fetch(`http://127.0.0.1:${port}/api/${route}`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
  async function enter(token, roleId) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`); sockets.push(ws); await once(ws, 'open');
    const msgs = []; ws.on('message', b => msgs.push(b));
    const hello = Buffer.alloc(8 + Buffer.byteLength(token)); hello.writeUInt16BE(3);
    hello.writeUInt16BE(Buffer.byteLength(token), 2); hello.write(token, 4); hello.writeInt32BE(roleId, 4 + Buffer.byteLength(token));
    ws.send(frame(1, hello));
    await until(() => msgs.some(b => b.readInt32BE(2) === 102));
    const ready = Buffer.alloc(4); ready.writeInt32BE(20001); ws.send(frame(2, ready));
    await until(() => msgs.some(b => b.readInt32BE(2) === 103));
    return { ws, msgs };
  }
  try {
    await once(child.stdout, 'data');
    const { token } = await api('login', { account: 'qbar' });
    const { role } = await api('role/create', { token, name: 'qbar', party: 1, head: 10 });
    const first = await enter(token, role.id);
    const bar = lastId(first.msgs, 1404);
    assert.ok(bar, 'S1404 is sent with the skill state at login');
    assert.equal(bodyOf(bar)[0], 10);
    assert.ok(lastId(first.msgs, 598), 'S598 lets the client start its guide');

    first.msgs.length = 0;
    first.ws.send(frame(1403, Buffer.from([0, 100, 3])));
    await until(() => lastId(first.msgs, 1404));
    first.ws.send(frame(590, Buffer.from([10, 0, 0, 0, 1])));
    const set = await until(() => lastId(first.msgs, 596));
    assert.deepEqual([...bodyOf(set)], [10, 0, 0, 0, 1, 0]);
    first.ws.send(frame(592, Buffer.from([0, 1, 3, 24])));
    await delay(100);
    assert.equal(first.ws.readyState, WebSocket.OPEN, 'the new packets pass validate()');

    const again = await api('login', { account: 'qbar' });
    const second = await enter(again.token, role.id);
    const list = bodyOf(await until(() => lastId(second.msgs, 595)));
    assert.deepEqual([...list], [1, 10, 0, 0, 0, 1]);
    const guide = bodyOf(lastId(second.msgs, 598));
    const rows = Array.from({ length: guide[0] }, (_, i) => [...guide.subarray(1 + i * 4, 5 + i * 4)]);
    assert.deepEqual(rows.find(r => r[2] === 3), [0, 1, 3, 24]);
  } finally {
    for (const ws of sockets) ws.terminate();
    if (child && child.exitCode === null) { const exit = once(child, 'exit'); child.kill(); await exit; }
    await fs.rm(dir, { recursive: true, force: true });
  }
});

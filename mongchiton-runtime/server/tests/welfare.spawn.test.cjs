// Over-the-wire: spawn the real server and drive the welfare packets (điểm danh + giftcode) through
// app.cjs / codec.cjs / gameplay wiring. Port in the 43300-43399 range. Also asserts no quest-spawn
// entity (id range 1.8e9) leaks into AOI when no quest drives one.
const { test } = require('node:test'); const assert = require('node:assert/strict');
const { spawn } = require('node:child_process'); const { once } = require('node:events');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path'); const { WebSocket } = require('ws');
const { Writer } = require('../src/network/codec.cjs');
const C = require('../src/gameplay/welfare.cjs').C, S = require('../src/gameplay/welfare.cjs').S;
const delay = ms => new Promise(r => setTimeout(r, ms));
function frame(id, body = Buffer.alloc(0)) { const b = Buffer.alloc(6 + body.length); b.writeUInt16BE(b.length); b.writeInt32BE(id, 2); body.copy(b, 6); return b; }
async function until(fn) { for (let i = 0; i < 200; i++) { const v = fn(); if (v) return v; await delay(10); } throw Error('Timed out waiting for packet'); }
const bodyOf = b => b.subarray(6);
const lastId = (msgs, id) => msgs.filter(b => b.readInt32BE(2) === id).at(-1);

test('welfare packets drive điểm danh and giftcode over the wire', { timeout: 20000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mct-welfare-'));
  const port = 43317, state = path.join(dir, 'state.json');
  let child; const sockets = [];
  const start = async () => { child = spawn(process.execPath, ['server/index.cjs'], { env: { ...process.env,
    OPEN_LOGIN: '1', OFFLINE: '1', MYSQL_URL: '', REDIS_URL: '', PORT: String(port), STATE_FILE: state,
    SAVE_INTERVAL_MS: '60000', CONFIG_DIR: path.join(dir, 'config'),CDN_MISS_LOG: path.join(dir, 'miss.log') }, stdio: ['ignore', 'pipe', 'pipe'] });
    // The config override is logged before the listen line, so wait for the port itself.
    for (let i = 0; i < 100; i++) {
      try { if ((await fetch(`http://127.0.0.1:${port}/healthz`)).ok) return; } catch {}
      await new Promise(r => setTimeout(r, 100));
    }
    throw Error('server did not start'); };
  const api = async (route, body) => (await fetch(`http://127.0.0.1:${port}/api/${route}`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
  try {
    // A new character is level 1; this test is about the wire path, so the giftcode level gate is off.
    await fs.mkdir(path.join(dir, 'config'));
    await fs.writeFile(path.join(dir, 'config', 'economy.json'), JSON.stringify({ giftcodeMinLevel: 0 }));
    await start();
    const { token } = await api('login', { account: 'welf' });
    const { role } = await api('role/create', { token, name: 'welf', party: 1, head: 10 });
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`); sockets.push(ws); await once(ws, 'open');
    const msgs = []; ws.on('message', b => msgs.push(b));
    const hello = Buffer.alloc(8 + Buffer.byteLength(token)); hello.writeUInt16BE(3);
    hello.writeUInt16BE(Buffer.byteLength(token), 2); hello.write(token, 4); hello.writeInt32BE(role.id, 4 + Buffer.byteLength(token));
    ws.send(frame(1, hello));
    await until(() => msgs.some(b => b.readInt32BE(2) === 102));
    const ready = Buffer.alloc(4); ready.writeInt32BE(20001); ws.send(frame(2, ready));
    await until(() => msgs.some(b => b.readInt32BE(2) === 103));

    // No quest drives a spawn, so no private quest-spawn entity (id >= 1.8e9) may appear in AOI.
    for (const b of msgs.filter(m => m.readInt32BE(2) === 103)) {
      const body = bodyOf(b); if (body.length >= 6) assert.ok(body.readUInt32BE(2) < 1_800_000_000, 'no quest-spawn leaked');
    }

    // Điểm danh: open the panel, then check in; today's bit flips on in the Sign mask.
    ws.send(frame(C.SignInfo));
    let sign = await until(() => lastId(msgs, S.Sign));
    let body = bodyOf(sign); const today = body.readUInt8(3);
    assert.equal(body.readUInt8(0), 1, 'sign panel open');
    assert.equal((body.readUInt32BE(5) & (1 << today)) !== 0, false, 'not signed yet today');
    msgs.length = 0;
    ws.send(frame(C.SignCheck));
    sign = await until(() => lastId(msgs, S.Sign));
    body = bodyOf(sign);
    assert.ok((body.readUInt32BE(5) & (1 << today)) !== 0, 'today is signed after check-in');

    // Giftcode: redeem a real sample code → Code then CodeDone.
    msgs.length = 0;
    const redeem = new Writer().str('MONGCHITON').i32(0).bytes();
    ws.send(frame(C.CodeRedeem, redeem));
    const code = await until(() => lastId(msgs, S.Code));
    assert.equal(bodyOf(code).readInt32BE(0), 100000, 'code grants the configured copper');
    await until(() => msgs.some(m => m.readInt32BE(2) === S.CodeDone));

    // Redeeming again refuses (once per account): no new Code packet, a notice (112) instead.
    msgs.length = 0;
    ws.send(frame(C.CodeRedeem, redeem));
    await until(() => msgs.some(m => m.readInt32BE(2) === 112));
    assert.equal(msgs.some(m => m.readInt32BE(2) === S.Code), false, 'no second grant');
  } finally {
    for (const ws of sockets) ws.terminate();
    if (child && child.exitCode === null) { const exit = once(child, 'exit'); child.kill(); await exit; }
    await fs.rm(dir, { recursive: true, force: true });
  }
});

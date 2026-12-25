// Black-box: trade, mail summary and stall over the real socket, through app.cjs and gameplay.cjs.
const { test } = require('node:test'); const assert = require('node:assert/strict');
const { spawn } = require('node:child_process'); const { once } = require('node:events');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path'); const { WebSocket } = require('ws');
const delay = ms => new Promise(r => setTimeout(r, ms));
function frame(id, body) { const b = Buffer.alloc(6 + body.length); b.writeUInt16BE(b.length); b.writeInt32BE(id, 2); body.copy(b, 6); return b; }
const bodyOf = p => p.subarray(6), idOf = p => p.readInt32BE(2);
async function until(fn, what = 'packet') { for (let i = 0; i < 300; i++) { const v = fn(); if (v) return v; await delay(10); } throw Error('Timed out waiting for ' + what); }
const trade = (op, ...parts) => frame(870, Buffer.concat([Buffer.from([op]), ...parts]));
const i32 = v => { const b = Buffer.alloc(4); b.writeInt32BE(v); return b; };
const i16 = v => { const b = Buffer.alloc(2); b.writeInt16BE(v); return b; };

test('two players trade over the wire; a disconnect cancels the next one', { timeout: 30000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mct-economy-')), port = 41400, state = path.join(dir, 'state.json');
  const child = spawn(process.execPath, ['server/index.cjs'], { env: { ...process.env, OPEN_LOGIN: '1', MYSQL_URL: '', REDIS_URL: '', PORT: String(port), STATE_FILE: state, SAVE_INTERVAL_MS: '60000' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const sockets = [];
  const api = async (route, body) => (await fetch(`http://127.0.0.1:${port}/api/${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
  try {
    await once(child.stdout, 'data');
    const join = async account => {
      const { token } = await api('login', { account });
      const { role } = await api('role/create', { token, name: account, party: 1, head: 10 });
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`); sockets.push(ws); await once(ws, 'open');
      const messages = []; ws.on('message', b => messages.push(b));
      const t = Buffer.byteLength(token), hello = Buffer.alloc(8 + t);
      hello.writeUInt16BE(3); hello.writeUInt16BE(t, 2); hello.write(token, 4); hello.writeInt32BE(role.id, 4 + t); ws.send(frame(1, hello));
      await until(() => messages.some(b => idOf(b) === 102), 'enter scene');
      ws.send(frame(2, i32(20001)));
      // economy.login runs from the first tick after ready: mailbox summary and the stall.
      await until(() => messages.some(b => idOf(b) === 2420) && messages.some(b => idOf(b) === 2140), 'mail summary');
      return { ws, messages, role, last: id => [...messages].reverse().find(b => idOf(b) === id) };
    };
    const a = await join('tradea'), b = await join('tradeb');
    const summary = bodyOf(a.last(2420));
    // A new character's only mail is the quà tân thủ gift (welfare.json newbie, level 1).
    assert.deepEqual([summary.readUInt16BE(0), summary.readUInt16BE(2), summary.readUInt16BE(4)], [1, 1, 1]);

    a.ws.send(trade(1, i32(b.role.id)));
    const invite = bodyOf(await until(() => b.last(871), 'invite'));
    assert.equal(invite.readInt32BE(0), a.role.id);
    b.ws.send(trade(2, Buffer.from([1]), i32(a.role.id)));
    await until(() => a.last(872) && b.last(872), 'open');
    a.ws.send(trade(4, i16(100), i16(0)));                       // the starter Kim Sang Dược stack
    const money = Buffer.alloc(9); money[0] = 1; money.writeDoubleBE(250, 1);
    b.ws.send(trade(6, money));
    await until(() => b.last(873) && a.last(874), 'offers');
    a.ws.send(trade(9)); b.ws.send(trade(9));
    await until(() => a.messages.filter(p => idOf(p) === 876).length === 2, 'locks');
    a.ws.send(trade(10)); b.ws.send(trade(10)); a.ws.send(trade(10)); b.ws.send(trade(10));
    const got = bodyOf(await until(() => b.last(877), 'result'));
    assert.equal(got[0], 1);
    assert.equal(got.readUInt16BE(13), 0, 'no mount name');
    assert.equal(got[15], 1); assert.equal(got.readInt32BE(16), 900001); assert.equal(got.readInt32BE(20), 20);
    const paid = bodyOf(await until(() => a.last(877), 'result'));
    // 250 copper offered arrives less the 5 % trade tax (rounded down): 238.
    assert.equal(paid[0], 1); assert.equal(paid.readDoubleBE(1), 250 - Math.floor(250 * 0.05));
    await delay(100);
    assert.equal(a.messages.filter(p => idOf(p) === 877).length, 1, 'extra confirms do nothing');
    assert.equal(b.messages.filter(p => idOf(p) === 877).length, 1);

    // A second trade, then a disconnect: the one left is told and nothing moves.
    b.ws.send(trade(1, i32(a.role.id)));
    await until(() => a.last(871), 'invite 2');
    a.ws.send(trade(2, Buffer.from([1]), i32(b.role.id)));
    await until(() => a.messages.filter(p => idOf(p) === 872).length === 2, 'open 2');
    b.ws.send(trade(4, i16(100), i16(0)));
    b.ws.send(trade(9));
    await until(() => a.messages.filter(p => idOf(p) === 876).length === 3, 'lock 2');
    a.ws.close(); await once(a.ws, 'close');
    const cancelled = bodyOf(await until(() => b.messages.filter(p => idOf(p) === 877).length === 2 && b.last(877), 'cancel'));
    assert.equal(cancelled[0], 0);
    assert.match(cancelled.toString('utf8', 3), /rời mạng/);
  } finally {
    for (const ws of sockets) ws.terminate();
    if (child.exitCode === null) { const exit = once(child, 'exit'); child.kill(); await exit; }
    await fs.rm(dir, { recursive: true, force: true });
  }
});

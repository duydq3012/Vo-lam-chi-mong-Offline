// Black-box: the settings menu's leave, an admin lock against an online player, the sex and name of a
// new character, ticket minting limits and scene entry levels, all over the real HTTP/WebSocket server.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const WebSocket = require('ws');

const delay = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 5000) => { for (let t = 0; t < ms && !fn(); t += 20) await delay(20); assert.ok(fn(), 'timed out'); };
const frame = (id, body) => { const h = Buffer.alloc(6); h.writeUInt16BE(body.length + 6); h.writeInt32BE(id, 2); return Buffer.concat([h, body]); };
const i32 = v => { const b = Buffer.alloc(4); b.writeInt32BE(v); return b; };
const text = b => b.toString('utf8', 8, 8 + b.readUInt16BE(6));          // S114 str
const notice = b => b.toString('utf8', 9, 9 + b.readUInt16BE(7));        // S112 u8 + str

test('leave game, admin lock, role create, ticket limit and level-gated travel', { timeout: 40000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mct-leave-lock-')), port = 43217, state = path.join(dir, 'state.json');
  // A Cổ Mộ character saved as male by the old create route, standing next to the 20001 -> 20002 gate.
  await fs.writeFile(state, JSON.stringify({ next: 2, accounts: { y: { name: 'y', passwordHash: 'x' } }, roles: [{ id: 1, account: 'y', name: 'Y',
    party: 3, head: 30, sex: 0, body: 158, level: 1, scene: 20001, x: 145, y: 14, wallet: { gold: 10 } }] }));
  const child = spawn(process.execPath, ['server/index.cjs'], { cwd: path.join(__dirname, '..', '..'), env: { ...process.env, OPEN_LOGIN: '1', MYSQL_URL: '', REDIS_URL: '',
    ADMIN_LOCAL: '1', ADMIN_REMOTE: '', ADMIN_TOKEN: '', PORT: String(port), STATE_FILE: state, CDN_MISS_LOG: path.join(dir, 'miss.log') }, stdio: ['ignore', 'pipe', 'pipe'] });
  const sockets = [];
  const api = async (route, body) => { const res = await fetch(`http://127.0.0.1:${port}/api/${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: res.status, ...(await res.json()) }; };
  const connect = async (token, roleId) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`); sockets.push(ws); await once(ws, 'open');
    const messages = []; ws.on('message', b => messages.push(b));
    const of = id => messages.filter(b => b.readInt32BE(2) === id);
    const tl = Buffer.byteLength(token), hello = Buffer.alloc(8 + tl);
    hello.writeUInt16BE(3); hello.writeUInt16BE(tl, 2); hello.write(token, 4); hello.writeInt32BE(roleId, 4 + tl);
    ws.send(frame(1, hello));
    return { ws, messages, of };
  };
  try {
    await once(child.stdout, 'data');
    const { token } = await api('login', { account: 'y' });
    const listed = await api('role/list', { token });
    assert.equal(listed.roles[0].sex, 1, 'saved Cổ Mộ character is female after boot');

    const hoa = await api('role/create', { token, name: 'Hoa', party: 4, head: 30 });
    assert.equal(hoa.role.sex, 1, 'Đào Hoa is created female');
    assert.equal((await api('role/create', { token, name: 'Lam', party: 1, head: 10 })).role.sex, 0);
    const dup = await api('role/create', { token, name: ' hoa ', party: 1, head: 10 });
    assert.equal(dup.ok, false);
    assert.match(dup.error, /đã có người dùng/);
    assert.equal((await api('role/create', { token, name: '   ', party: 1, head: 10 })).ok, false);

    for (let i = 0; i < 10; i++) assert.equal((await api('ticket', { token })).status, 200);
    assert.equal((await api('ticket', { token })).status, 429, 'eleventh ticket in a minute is refused');

    const a = await connect(token, 1);
    await until(() => a.of(102).length === 1);
    a.ws.send(frame(2, i32(20001)));
    await until(() => a.of(116).length);
    // Tương Dương needs level 10: neither its gate nor paid travel lets a level-1 character in.
    a.ws.send(frame(10051, Buffer.from([0, 145, 0, 14])));
    await until(() => a.of(112).some(b => /Cần đạt cấp 10/.test(notice(b))));
    a.ws.send(frame(2041, i32(20002)));
    await until(() => a.of(112).filter(b => /Cần đạt cấp 10/.test(notice(b))).length === 2);
    a.ws.send(frame(2041, i32(20215)));                                   // arena floor (isFuben)
    await until(() => a.of(112).some(b => /Không thể dịch chuyển/.test(notice(b))));
    assert.equal(a.of(102).length, 1, 'never moved');

    // Settings -> Đổi nhân vật: C9 u8 1 is answered with S119 u8 1.
    a.ws.send(frame(9, Buffer.from([1])));
    await until(() => a.of(119).length);
    assert.equal(a.of(119)[0][6], 1);

    const lock = await fetch(`http://127.0.0.1:${port}/admin-api/roles/1/account-lock`, { method: 'POST',
      headers: { 'content-type': 'application/json', 'X-VLCM-Admin': '1' }, body: JSON.stringify({ locked: true }) });
    assert.equal(lock.status, 200);
    await until(() => a.ws.readyState === WebSocket.CLOSED);
    assert.ok(a.of(114).some(b => /bị khóa/.test(text(b))), 'online player is told the account is locked');
    // The client's auto-reconnect reuses the same game token: refused too.
    const again = await connect(token, 1);
    await until(() => again.of(114).length);
    assert.match(text(again.of(114)[0]), /bị khóa/);
    assert.equal(again.of(101).length, 0, 'no Welcome');
  } finally {
    for (const ws of sockets) ws.terminate();
    if (child.exitCode === null) { const exit = once(child, 'exit'); child.kill(); await exit; }
    await fs.rm(dir, { recursive: true, force: true });
  }
});

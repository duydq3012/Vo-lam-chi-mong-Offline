// Black-box: /api/role/create refuses a sect or head outside the creation screen's ranges, stops at
// the four character slots of the role list, and hands out no character it could not save.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');

test('role create validates sect, head and slot count and undoes a create it cannot save', { timeout: 30000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mct-role-create-')), port = 43663, state = path.join(dir, 'state.json');
  const child = spawn(process.execPath, ['server/index.cjs'], { cwd: path.join(__dirname, '..', '..'), env: { ...process.env, OPEN_LOGIN: '1', MYSQL_URL: '', REDIS_URL: '',
    ADMIN_LOCAL: '', ADMIN_TOKEN: '', PORT: String(port), STATE_FILE: state, CDN_MISS_LOG: path.join(dir, 'miss.log') }, stdio: ['ignore', 'pipe', 'pipe'] });
  const api = async (route, body) => { const res = await fetch(`http://127.0.0.1:${port}/api/${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: res.status, ...(await res.json()) }; };
  try {
    await once(child.stdout, 'data');
    const { token } = await api('login', { account: 'p' });
    for (const bad of [{ party: 99, head: 10 }, { party: 1, head: 9999 }, { party: '1', head: 10 }, { party: 1.5, head: 10 }, { party: 1, head: 9 }]) {
      const r = await api('role/create', { token, name: 'Bad' + bad.party + bad.head, ...bad });
      assert.equal(r.ok, false, JSON.stringify(bad));
      assert.match(r.error, /không hợp lệ/);
    }
    // The client's benchmark path sends party 0 and no head: the defaults apply.
    const first = await api('role/create', { token, name: 'Mot', party: 0 });
    assert.equal(first.ok, true);
    assert.equal(first.role.party, 1);
    assert.equal(first.role.head, 10);
    for (const name of ['Hai', 'Ba', 'Bon']) assert.equal((await api('role/create', { token, name, party: 2, head: 39 })).ok, true);
    const full = await api('role/create', { token, name: 'Nam', party: 1, head: 10 });
    assert.equal(full.ok, false);
    assert.match(full.error, /đã đầy/);
    assert.equal((await api('role/list', { token })).roles.length, 4);

    // A directory in place of the checkpoint's temp file makes the next save fail.
    await fs.mkdir(state + '.tmp');
    const other = (await api('login', { account: 'q' })).token;
    const failed = await api('role/create', { token: other, name: 'Luu', party: 1, head: 10 });
    assert.equal(failed.status, 200);
    assert.equal(failed.ok, false);
    assert.match(failed.error, /Không lưu được/);
    assert.equal((await api('role/list', { token: other })).roles.length, 0, 'the unsaved character is gone');
    await fs.rm(state + '.tmp', { recursive: true, force: true });
    const retry = await api('role/create', { token: other, name: 'Luu', party: 1, head: 10 });
    assert.equal(retry.ok, true, 'the name is free again after the failed save');
    const saved = JSON.parse(await fs.readFile(state, 'utf8'));
    assert.deepEqual(saved.roles.filter(r => r.account === 'q').map(r => r.name), ['Luu']);
  } finally {
    if (child.exitCode === null) { const exit = once(child, 'exit'); child.kill(); await exit; }
    await fs.rm(dir, { recursive: true, force: true });
  }
});

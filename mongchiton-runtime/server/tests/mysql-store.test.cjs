// MysqlStore over an in-memory fake connection: deleted characters stay deleted, a COMMIT that was
// applied but reported as failed does not lock the writer out, a real foreign writer is still
// refused, and JSON-mode portal accounts are copied into the accounts table.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MysqlStore } = require('../src/database/mysql.cjs');

// Just enough SQL for MysqlStore: one meta row, a characters table and an accounts table, with
// transactions that apply on commit.
function fakeDb({ writerColumn = true } = {}) {
  const data = { meta: { next_role_id: 100001, revision: 0, ...(writerColumn ? { writer: null } : {}) }, characters: new Map(), accounts: new Map() };
  const hooks = { onCommit: null, failBefore: false };
  const pool = {
    async getConnection() {
      let tx = null;
      const view = () => tx || data;
      const clone = () => ({ meta: { ...data.meta }, characters: new Map(data.characters), accounts: new Map(data.accounts) });
      return {
        async query() {},
        async beginTransaction() { tx = clone(); },
        async commit() {
          const applied = tx; tx = null;
          if (hooks.failBefore) { hooks.failBefore = false; throw Error('Connection lost'); }
          Object.assign(data, applied);
          if (hooks.onCommit) { const fn = hooks.onCommit; hooks.onCommit = null; fn(); }
        },
        async rollback() { tx = null; },
        release() {},
        async execute(sql, params = []) {
          const d = view();
          if (sql.startsWith('SELECT * FROM game_state_meta')) return [[{ ...d.meta }]];
          if (sql.startsWith('SELECT revision, writer')) {
            if (!writerColumn) throw Error('Unknown column writer');
            return [[{ revision: d.meta.revision, writer: d.meta.writer }]];
          }
          if (sql.startsWith('SELECT revision')) return [[{ revision: d.meta.revision }]];
          if (sql.startsWith('SELECT state_json')) return [[...d.characters.values()].sort((a, b) => a.id - b.id).map(r => ({ state_json: r.state_json }))];
          if (sql.startsWith('SELECT id FROM characters')) return [[...d.characters.keys()].map(id => ({ id }))];
          if (sql.startsWith('INSERT INTO characters')) {
            for (let i = 0; i < params.length; i += 6) d.characters.set(params[i], { id: params[i], state_json: params[i + 4] });
            return [{}];
          }
          if (sql.startsWith('DELETE FROM characters')) { for (const id of params) d.characters.delete(id); return [{}]; }
          if (sql.startsWith('UPDATE game_state_meta')) {
            if (sql.includes('writer') && !writerColumn) throw Error('Unknown column writer');
            d.meta.next_role_id = params[0]; d.meta.revision = params[1];
            if (sql.includes('writer')) d.meta.writer = params[2];
            return [{}];
          }
          if (sql.startsWith('INSERT INTO accounts')) {
            const [name, password_hash, created_at, created_ip, last_login_at, locked_at] = params;
            d.accounts.set(name, { name, password_hash, created_at, created_ip, last_login_at, locked_at });
            return [{}];
          }
          throw Error('unexpected SQL ' + sql);
        },
      };
    },
    async end() {},
  };
  return { data, hooks, pool };
}

const role = (id, name) => ({ id, account: 'acc', name, scene: 20001 });

test('a character removed from the snapshot is deleted and does not come back on reload', async () => {
  const { pool } = fakeDb();
  const store = new MysqlStore(pool);
  await store.load();
  await store.write({ next: 100003, roles: [role(100001, 'Keep'), role(100002, 'Gone')] });
  await store.write({ next: 100003, roles: [role(100001, 'Keep')] });
  const restarted = await new MysqlStore(pool).load();
  assert.deepEqual(restarted.roles.map(r => r.name), ['Keep']);
  await store.write({ next: 100003, roles: [] });
  assert.deepEqual((await new MysqlStore(pool).load()).roles, []);
});

test('a commit applied on the server but reported as lost does not block later saves', async () => {
  const { pool, hooks, data } = fakeDb();
  const store = new MysqlStore(pool);
  await store.load();
  hooks.onCommit = () => { throw Object.assign(Error('Connection lost'), { code: 'PROTOCOL_CONNECTION_LOST' }); };
  await assert.rejects(store.write({ next: 100002, roles: [role(100001, 'A')] }), /Connection lost/);
  assert.equal(data.meta.revision, 1, 'the commit did apply');
  await store.write({ next: 100003, roles: [role(100001, 'A'), role(100002, 'B')] });
  await store.write({ next: 100003, roles: [role(100001, 'A'), role(100002, 'B')] });
  assert.equal(data.meta.revision, 3);
  assert.deepEqual((await new MysqlStore(pool).load()).roles.map(r => r.name), ['A', 'B']);
});

test('another process writing the database is still refused as a stale writer', async () => {
  const { pool } = fakeDb();
  const store = new MysqlStore(pool), other = new MysqlStore(pool);
  await store.load(); await other.load();
  await other.write({ next: 100002, roles: [role(100001, 'Other')] });
  await assert.rejects(store.write({ next: 100002, roles: [role(100001, 'Mine')] }), /Stale writer revision/);
  // A failed commit of our own that was rolled back does not let a foreign revision through either.
  const { pool: pool2, hooks, data } = fakeDb();
  const mine = new MysqlStore(pool2), foreign = new MysqlStore(pool2);
  await mine.load(); await foreign.load();
  hooks.failBefore = true;
  await assert.rejects(mine.write({ next: 100002, roles: [role(100001, 'M')] }), /Connection lost/);
  assert.equal(data.meta.revision, 0, 'nothing was applied');
  await foreign.write({ next: 100002, roles: [role(100001, 'F')] });
  await assert.rejects(mine.write({ next: 100002, roles: [] }), /Stale writer revision/);
  assert.equal(data.characters.size, 1);
});

test('without the writer column the store still saves and stays strict about revisions', async () => {
  const { pool, data } = fakeDb({ writerColumn: false });
  const store = new MysqlStore(pool), other = new MysqlStore(pool);
  await store.load(); await other.load();
  await store.write({ next: 100002, roles: [role(100001, 'A')] });
  assert.equal(data.meta.revision, 1);
  await assert.rejects(other.write({ next: 100002, roles: [] }), /Stale writer revision/);
});

test('portal accounts from a JSON state are written to the accounts table', async () => {
  const { pool, data } = fakeDb();
  const store = new MysqlStore(pool);
  const count = await store.writeAccounts({
    alice: { name: 'alice', passwordHash: 'scrypt$1$2$3$s$k', createdAt: '2026-01-02T03:04:05.000Z', createdIp: '1.2.3.4', lastLoginAt: '2026-02-01T00:00:00.000Z' },
    bob_locked: { name: 'bob_locked', createdAt: '2026-01-01T00:00:00.000Z', lockedAt: '2026-03-01T00:00:00.000Z' },
  });
  assert.equal(count, 2);
  const alice = data.accounts.get('alice');
  assert.equal(alice.password_hash, 'scrypt$1$2$3$s$k');
  assert.equal(alice.created_at.toISOString(), '2026-01-02T03:04:05.000Z');
  assert.equal(alice.created_ip, '1.2.3.4');
  assert.equal(alice.last_login_at.toISOString(), '2026-02-01T00:00:00.000Z');
  assert.equal(alice.locked_at, null);
  const bob = data.accounts.get('bob_locked');
  assert.equal(bob.password_hash, '', 'no password stays unusable');
  assert.equal(bob.locked_at.toISOString(), '2026-03-01T00:00:00.000Z');
  assert.equal(await store.writeAccounts(undefined), 0);
});

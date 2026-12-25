const crypto = require('node:crypto');
const mysql = require('mysql2/promise');
class MysqlStore {
  constructor(pool) { this.pool = pool; this.revision = null; this.pending = null; this.tokens = false; }
  static connect(url) {
    return new MysqlStore(mysql.createPool({ uri: url, connectionLimit: 4, waitForConnections: true, queueLimit: 32, connectTimeout: 5000, enableKeepAlive: true }));
  }
  async load() {
    const connection = await this.pool.getConnection();
    try {
      await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      await connection.beginTransaction();
      const [meta] = await connection.execute('SELECT * FROM game_state_meta WHERE id = 1');
      if (meta.length !== 1) throw Error('Missing migrations');
      const [rows] = await connection.execute('SELECT state_json FROM characters ORDER BY id');
      await connection.commit();
      this.revision = Number(meta[0].revision); this.pending = null;
      // game_state_meta.writer (migration 004) lets write() recognise its own commit after a lost reply.
      this.tokens = 'writer' in meta[0];
      return { next: meta[0].next_role_id, roles: rows.map(r => typeof r.state_json === 'string' ? JSON.parse(r.state_json) : r.state_json) };
    } catch (error) { await connection.rollback(); throw error; }
    finally { connection.release(); }
  }
  async write(snapshot) {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute('SELECT revision'+(this.tokens?', writer':'')+' FROM game_state_meta WHERE id = 1 FOR UPDATE');
      const stored = Number(rows[0]?.revision);
      // A COMMIT that reported an error may still have been applied (connection lost mid-commit).
      // When the stored revision and writer token are exactly the ones that transaction wrote, adopt
      // them: every write is a full snapshot, so writing again over it is safe. Anything else is a
      // foreign writer.
      if (stored !== this.revision) {
        const own = this.pending && stored === this.pending.revision && rows[0]?.writer === this.pending.writer;
        if (!own) throw Error('Stale writer revision');
        this.revision = stored;
      }
      const revision = this.revision + 1, writer = crypto.randomBytes(16).toString('hex');
      for (let offset = 0; offset < snapshot.roles.length; offset += 100) {
        const batch = snapshot.roles.slice(offset,offset+100);
        const values = batch.flatMap(r => [r.id,r.account,r.name,r.scene,JSON.stringify(r),revision]);
        await connection.execute('INSERT INTO characters (id,account,name,scene_id,state_json,revision) VALUES '+batch.map(()=>'(?,?,?,?,?,?)').join(',')+' ON DUPLICATE KEY UPDATE account=VALUES(account),name=VALUES(name),scene_id=VALUES(scene_id),state_json=VALUES(state_json),revision=VALUES(revision)',values);
      }
      // The snapshot is the whole world: a character it no longer holds was deleted.
      const keep = new Set(snapshot.roles.map(r => Number(r.id)));
      const [existing] = await connection.execute('SELECT id FROM characters');
      const gone = existing.map(r => Number(r.id)).filter(id => !keep.has(id));
      for (let offset = 0; offset < gone.length; offset += 100) {
        const batch = gone.slice(offset,offset+100);
        await connection.execute('DELETE FROM characters WHERE id IN ('+batch.map(()=>'?').join(',')+')',batch);
      }
      if (this.tokens) await connection.execute('UPDATE game_state_meta SET next_role_id = ?, revision = ?, writer = ? WHERE id = 1',[snapshot.next,revision,writer]);
      else await connection.execute('UPDATE game_state_meta SET next_role_id = ?, revision = ? WHERE id = 1',[snapshot.next,revision]);
      this.pending = this.tokens ? { revision, writer } : null;
      await connection.commit(); this.revision = revision; this.pending = null;
    } catch (error) { await connection.rollback().catch(() => {}); throw error; }
    finally { connection.release(); }
  }
  // Portal accounts kept in a JSON state file (auth/accounts.cjs JsonAccounts) -> the accounts table.
  // An account without a password (a lock set before any password) keeps an empty hash, which never
  // verifies, so it stays "no password yet" as it was in JSON mode.
  async writeAccounts(accounts) {
    const records = Object.entries(accounts || {}).map(([key, a]) => ({ ...a, name: String(a?.name || key) }));
    const when = v => { const d = v ? new Date(v) : null; return d && !Number.isNaN(d.getTime()) ? d : null; };
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      for (const a of records) {
        await connection.execute('INSERT INTO accounts (name,password_hash,created_at,created_ip,last_login_at,locked_at) VALUES (?,?,?,?,?,?) ON DUPLICATE KEY UPDATE password_hash=VALUES(password_hash),created_ip=VALUES(created_ip),last_login_at=VALUES(last_login_at),locked_at=VALUES(locked_at)',
          [a.name, typeof a.passwordHash === 'string' ? a.passwordHash : '', when(a.createdAt) || new Date(), a.createdIp || null, when(a.lastLoginAt), when(a.lockedAt)]);
      }
      await connection.commit();
      return records.length;
    } catch (error) { await connection.rollback().catch(() => {}); throw error; }
    finally { connection.release(); }
  }
  async close() { await this.pool.end(); }
}
module.exports = { MysqlStore };

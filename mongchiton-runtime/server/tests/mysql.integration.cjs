// Run only against an isolated database: MYSQL_TEST_URL=... node --test server/tests/mysql.integration.cjs
const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs/promises');const path=require('node:path');
const {MysqlStore}=require('../src/database/mysql.cjs');
test('MySQL schema, bulk save, reload, revision conflict and rollback',{skip:!process.env.MYSQL_TEST_URL},async()=>{
 const store=MysqlStore.connect(process.env.MYSQL_TEST_URL),other=MysqlStore.connect(process.env.MYSQL_TEST_URL);
 try {
  const migration=await fs.readFile(path.join(__dirname,'../migrations/001_state.sql'),'utf8');
  for(const sql of migration.split(';').filter(s=>s.trim()))await store.pool.query(sql);
  const writer=await fs.readFile(path.join(__dirname,'../migrations/004_state_writer.sql'),'utf8');
  for(const sql of writer.split(';').filter(s=>s.trim()))await store.pool.query(sql).catch(e=>{if(e.code!=='ER_DUP_FIELDNAME')throw e;});
  const initial=await store.load();assert.equal(initial.roles.length,0);await other.load();
  const snapshot={next:100003,roles:[{id:100001,account:'a',name:'A',scene:20001,x:85,known:{}},{id:100002,account:'b',name:'B',scene:20001,x:86}]};
  await store.write(snapshot);assert.deepEqual(await store.load(),snapshot);
  await assert.rejects(other.write({...snapshot,next:999}),/Stale writer/);
  assert.deepEqual(await store.load(),snapshot);
  const [plan]=await store.pool.execute('EXPLAIN SELECT id FROM characters WHERE account = ?',['a']);
  assert.equal(plan[0].key,'idx_character_account');
  await assert.rejects(store.write({next:100004,roles:[{id:100003,account:'c',name:'C',scene:20001},{id:100004,account:'d',scene:20001}]}));
  assert.deepEqual(await store.load(),snapshot);
  const fewer={next:100003,roles:[snapshot.roles[0]]};
  await store.write(fewer);assert.deepEqual(await store.load(),fewer,'a removed character stays removed');
 }finally{await store.close();await other.close();}
});

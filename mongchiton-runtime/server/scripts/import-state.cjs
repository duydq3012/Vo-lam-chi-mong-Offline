const fs = require('node:fs/promises');
const { MysqlStore } = require('../src/database/mysql.cjs');
(async()=>{
  if(!process.env.MYSQL_URL||!process.env.IMPORT_STATE_FILE)throw Error('MYSQL_URL and IMPORT_STATE_FILE required');
  const snapshot=JSON.parse(await fs.readFile(process.env.IMPORT_STATE_FILE,'utf8'));
  if(!Array.isArray(snapshot.roles)||!Number.isSafeInteger(snapshot.next))throw Error('Invalid state');
  const store=MysqlStore.connect(process.env.MYSQL_URL);
  try {
    const existing=await store.load();
    if(existing.roles.length)throw Error('Import requires empty database');
    const accountCount=Object.keys(snapshot.accounts||{}).length;
    // Accounts first: their upsert can be re-run, while a second role import is refused.
    if(process.argv.includes('--apply')){const accounts=await store.writeAccounts(snapshot.accounts);await store.write(snapshot);console.log('Imported roles:',snapshot.roles.length,'accounts:',accounts);}
    else console.log('Dry run; roles:',snapshot.roles.length,'accounts:',accountCount,'Use --apply with a backed-up state and stopped game server.');
  } finally {await store.close();}
})().catch(()=>{console.error('Import failed; check input, database access and empty target');process.exitCode=1;});

const {test}=require('node:test'),assert=require('node:assert/strict');
const {Effects,acupoint}=require('../src/combat/effects.cjs');
const {Writer}=require('../src/network/codec.cjs');
const definitions=new Map(require('../data/skills.json').map(d=>[d.id,d]));
const caster={party:1,known:{53010:{level:10}}}, target={};
test('acupoint uses approved zero base, second faction skill, resistance and no active passive cast',()=>{
 const cast={caster,target,definitions,skill:definitions.get(51012)};
 assert.equal(acupoint({...cast,random:()=>0.199}).duration,200);
 assert.equal(acupoint({...cast,random:()=>0.2}),undefined);
 for(const id of [51011,51022,50000,53010]) assert.equal(acupoint({...cast,skill:definitions.get(id),random:()=>0}),undefined);
 assert.equal(acupoint({...cast,caster:{party:1,known:{}},random:()=>0}),undefined);
 assert.equal(acupoint({...cast,target:{peer:{role:{known:{53011:{level:10}}}}},random:()=>0}),undefined);
 for(const [party,id] of [[1,51012],[2,51022],[3,51032],[4,51042]])assert.equal(acupoint({...cast,caster:{party,known:{53010:{level:50}}},skill:definitions.get(id),random:()=>0.999}).duration,1000);
});
test('buff wire add/snapshot/remove, lock/expiry, refresh and stale timers',()=>{
 let now=1000;const callbacks=[],packets=[],observers=['a','b'];
 const effects=new Effects({send:(p,id,fn)=>{const w=new Writer();fn(w);packets.push({p,id,b:w.bytes()});},world:{observers:()=>observers},now:()=>now,schedule:fn=>{callbacks.push(fn);return callbacks.length;},cancel:()=>{}});
 const entity={id:500001,x:91,y:94};const def={id:53010,icon:3151,name:'Điểm Huyệt Tiệt Mạch',desc:'test',duration:200,status:1};
 effects.apply(entity,def);assert.equal(effects.blocked(entity),true);
 const adds=packets.filter(p=>p.id===611);assert.equal(adds.length,2);assert.deepEqual(adds[0].b,adds[1].b);
 assert.equal(adds[0].b.length,43);assert.equal(adds[0].b.readUInt32BE(0),500001);assert.equal(adds[0].b[17],1);assert.equal(adds[0].b.readDoubleBE(19),200);
 now=1100;effects.snapshot('late',entity);const snapshot=packets.find(p=>p.id===610);assert.equal(snapshot.b.readUInt16BE(),1);assert.equal(snapshot.b.readDoubleBE(22),100);
 const old=callbacks[0];effects.apply(entity,{...def,duration:500});now=1200;old();assert.equal(effects.blocked(entity),true);assert.equal(packets.filter(p=>p.id===612).length,0);
 now=1600;callbacks.at(-1)();assert.equal(effects.blocked(entity),false);assert.equal(packets.filter(p=>p.id===612).length,2);
 effects.apply(entity,def);effects.clear(entity);assert.equal(effects.blocked(entity),false);effects.close();
});
test('real gameplay applies shared acupoint buff after hit and blocks cast while controlled',()=>{
 const packets=[];const {World}=require('../src/world/world.cjs');const world=new World({enter:()=>{},leave:()=>{}});
 const ws={ready:true,role:{id:100001,name:'test',party:1,head:10,level:50,scene:20001,x:90,y:94,known:{51012:{level:1,slot:1},53010:{level:50,slot:0}}}};
 const game=require('../src/gameplay/gameplay.cjs')({send:(p,id,fn)=>{const w=new Writer();fn(w);packets.push({p,id,b:w.bytes()});},save:()=>{},world,clients:new Set([ws])});
 try{game.init(ws.role);ws.entity={id:ws.role.id,scene:20001,x:90,y:94,peer:ws};world.add(ws.entity);game.dummy(ws);
 const dummy=world.instance(20001).entities.get(500001);const cast=Buffer.alloc(8);cast.writeInt32BE(51012);cast.writeUInt32BE(500001,4);
 game.handle(ws,200,cast);assert.equal(game.effects.blocked(dummy),true);assert.ok(packets.some(p=>p.id===611&&p.b.readUInt32BE()===500001));
 const count=packets.length;game.handle(ws,200,cast);assert.deepEqual(packets.slice(count).map(p=>p.id),[215],'a cast on cooldown only gets the S215 refusal');
 game.effects.apply(ws.entity,{id:53010,icon:3151,name:'test',desc:'test',duration:1000,status:1});ws.role.combat.castUntil=0;ws.role.combat.cooldowns[51012]=0;
 const before=packets.length;game.handle(ws,200,cast);assert.equal(packets.length,before);
 }finally{game.effects.close();}
});

const {test}=require('node:test'),assert=require('node:assert/strict'),{Writer}=require('../src/network/codec.cjs');
const create=require('../src/gameplay/mounts.cjs'),growth=require('../src/gameplay/mount-growth.cjs');
function setup(random=Math.random){let time=1000;const packets=[],ws={ready:true,role:{level:1,copper:10000,inventory:{pages:1,slots:[{id:1007,count:3,slot:100},{id:1008,count:3,slot:101},{id:1009,count:3,slot:102},{id:1218,count:1,slot:103},{id:1224,count:1,slot:104}]}}};const inv={snapshot:()=>{},writeItem:()=>{},mountBonuses:()=>Array(9).fill(0),grant:()=>false};const m=create({send:(ws,id,fn)=>{const w=new Writer();fn(w);packets.push({id,b:w.bytes()});},save:()=>{},onChange:()=>{},inventory:inv,speed:()=>150,now:()=>time,random});m.init(ws.role).list.push(growth.prepare({id:1,horseId:12111}));return {m,ws,packets,next:()=>time+=600};}
const body=(fn)=>{const w=new Writer();fn(w);return w.bytes();};
test('growth uses materials once, caps stats, saves EXP and switches riding/fighting safely',()=>{const {m,ws,next}=setup(),horse=ws.role.mounts.list[0];
 m.handle(ws,1341,body(w=>w.i32(1).u8(3)));
 const action=body(w=>w.i32(1).u8(3).i16(0));m.handle(ws,1342,action);assert.equal(horse.pots[0],Math.min(horse.potMax[0],horse.statBase.pots[0]+10));assert.equal(ws.role.copper,9000);
 m.handle(ws,1342,action);assert.equal(horse.pots[0],Math.min(horse.potMax[0],horse.statBase.pots[0]+10));next();ws.role.copper=0;m.handle(ws,1342,action);assert.equal(horse.pots[0],Math.min(horse.potMax[0],horse.statBase.pots[0]+10));assert.equal(ws.role.inventory.slots[0].count,2);
 m.handle(ws,1344,body(w=>w.i32(1).u8(1)));assert.equal(ws.role.mounts.fightId,1);m.handle(ws,351,body(w=>w.i32(1)));assert.equal(ws.role.mounts.rideId,0);
 assert.ok(m.bonuses(ws.role)[3]>0);m.gain(ws,growth.expMax(horse));assert.equal(horse.grade,2);assert.equal(JSON.parse(JSON.stringify(ws.role)).mounts.list[0].grade,2);
});
test('expansion and pills reject tampered skills and consume one real item',()=>{const {m,ws,next}=setup(),h=ws.role.mounts.list[0];m.handle(ws,1345,Buffer.from([1]));assert.equal(ws.role.mounts.maxSlot,4);assert.equal(ws.role.inventory.slots.find(i=>i.id===1008).count,3);
 m.handle(ws,1763,body(w=>w.i32(1).i32(55002).i32(999).i32(1218)));assert.deepEqual(h.skills,[55001,55002]);next();m.handle(ws,1763,body(w=>w.i32(1).i32(55002).i32(55003).i32(1218)));assert.deepEqual(h.skills,[55001,55003]);assert.equal(ws.role.inventory.slots.some(i=>i.id===1218),false);
 next();m.handle(ws,1764,body(w=>w.i32(1).i32(1224).u8(1)));assert.equal(h.extra[0],5);assert.equal(ws.role.inventory.slots.some(i=>i.id===1224),false);
});
test('pet skills deal real damage once and reject cooldown, distance, unlearned skill',()=>{let time=1000,hits=0;const target={id:3,hp:1000,x:1,y:1,entity:{scene:1}},ws={ready:true,entity:{},role:{id:1,scene:1,x:1,y:1}},m=growth.prepare({grade:1,horseId:12111}),combat=require('../src/gameplay/mount-combat.cjs')({now:()=>time,send:()=>{},world:{observers:()=>[ws]},targets:()=>[target],canAct:()=>true,heal:()=>{},hurt:()=>hits++,stats:()=>({atk:100})});
 combat.cast(ws,m,55002);assert.equal(hits,1);combat.cast(ws,m,55002);assert.equal(hits,1);time+=20000;target.x=50;combat.cast(ws,m,55002);assert.equal(hits,1);combat.cast(ws,m,55003);assert.equal(hits,1);
});
test('gear swap conserves items and full inventory prevents removal',()=>{const inventory=require('../src/gameplay/inventory.cjs')({send:()=>{},save:()=>{},stats:()=>({}),self:()=>{},sheet:()=>{}}),ws={role:{level:1,inventory:{pages:1,originalCatalogVersion:1,slots:[{id:900021,count:1,slot:100},{id:900021,count:1,slot:101}]}}},m=growth.prepare({horseId:12111});
 assert.equal(inventory.mountGear(ws,m,100,true),null);assert.equal(inventory.mountGear(ws,m,101,true),null);assert.equal(m.gear.length,1);assert.equal(ws.role.inventory.slots.filter(i=>i.id===900021).length,1);
 for(let i=100;i<130;i++)if(!ws.role.inventory.slots.some(v=>v.slot===i))ws.role.inventory.slots.push({slot:i,id:900001,count:1});
 assert.match(inventory.mountGear(ws,m,21,false),/đầy/);assert.equal(m.gear.length,1);
});
test('spirit crafting is capped and cannot charge or lose items on failed grant',()=>{const {m,ws,next}=setup(),h=ws.role.mounts.list[0];h.horseId=12612;h.spirit=100;ws.role.copper=100000;
 const act=body(w=>w.i32(1).u8(9).i16(1));m.handle(ws,1342,act);assert.equal(h.made,0);assert.equal(ws.role.copper,100000);assert.equal(h.craftAt,undefined);
 next();h.quality=3;ws.role.inventory.slots.push({id:1227,slot:106,count:1});m.handle(ws,1343,body(w=>w.i32(1)));assert.equal(h.god,true);assert.equal(h.horseId,12662);const coins=ws.role.copper;next();m.handle(ws,1343,body(w=>w.i32(1)));assert.equal(ws.role.copper,coins);
});
test('original panel materials match charges: aptitude for all attributes, bone for advance and charm for protection',()=>{
 const {m,ws,packets,next}=setup(),h=ws.role.mounts.list[0];
 const count=id=>ws.role.inventory.slots.filter(i=>i.id===id).reduce((n,i)=>n+i.count,0);
 for(let tab=1;tab<=6;tab++){
  m.handle(ws,1341,body(w=>w.i32(1).u8(tab)));
  const panel=packets.filter(p=>p.id===1351).at(-1).b;
  assert.equal(panel[5],1);assert.equal(panel.readInt32BE(6),1007,'all six attribute panels show aptitude pill');
 }
 ws.role.inventory.slots.find(i=>i.id===1007).count=10;
 m.handle(ws,1342,body(w=>w.i32(1).u8(2).i16(0)));
 assert.equal(h.savvy,h.statBase.savvy+1);assert.equal(count(1007),9);assert.equal(count(1008),3);
 next();m.handle(ws,1341,body(w=>w.i32(1).u8(7)));
 assert.equal(packets.filter(p=>p.id===1351).at(-1).b.readInt32BE(6),1008);
 m.handle(ws,1342,body(w=>w.i32(1).u8(7).i16(1)));
 assert.equal(h.horseId,12211);assert.equal(count(1008),2);assert.equal(count(1009),2);
 assert.equal(count(1007),9,'advance never consumes aptitude');
 next();ws.role.inventory.slots.push({id:1011,slot:110,count:2});
 m.handle(ws,1342,body(w=>w.i32(1).u8(3).i16(2)));
 assert.equal(count(1011),0);assert.equal(count(1007),8);assert.equal(h.pots[0],Math.min(h.potMax[0],h.statBase.pots[0]+10));
});
test('captured original base and dream bonuses match samples, remain individual and survive serialization',()=>{
 for(const horseId of [12101,12111]){const h=growth.prepare({horseId}),sample=require('../data/mount-stat-samples.json').samples.find(s=>s.horseId===horseId&&s.savvy===h.statBase.savvy);
  assert.deepEqual(growth.baseValues(h),sample.adds);assert.deepEqual(growth.dreamValues(h),sample.dreams);
  assert.deepEqual(growth.values(h),sample.adds.map((v,i)=>v+sample.dreams[i]));
  assert.deepEqual(growth.values(JSON.parse(JSON.stringify(h))),growth.values(h));assert.deepEqual(h.potMax,sample.pots.map(p=>p.max));
 }
 const a=growth.prepare({horseId:12101}),b=growth.prepare({horseId:12111});assert.notDeepEqual(a.potMax,b.potMax);assert.notDeepEqual(growth.values(a),growth.values(b));
});
test('riding immediately sends character stats and grants the displayed bonuses, dismount restores baseline',()=>{
 const {World}=require('../src/world/world.cjs'),world=new World({enter:()=>{},leave:()=>{}}),packets=[],ws={ready:true,role:{id:100001,party:1,level:1,scene:20001,x:1,y:1}};
 const game=require('../src/gameplay/gameplay.cjs')({send:(ws,id,fn)=>{const w=new Writer();fn(w);packets.push({id,b:w.bytes()});},save:()=>{},clients:new Set([ws]),world});
 try{game.init(ws.role);const h=growth.prepare({id:1,horseId:12111});ws.role.mounts.list.push(h);const read=()=>{game.sheet(ws);const b=packets.filter(p=>p.id===380).at(-1).b;return {hp:b.readInt32BE(22),atk:b.readInt32BE(34),def:b.readInt32BE(38),speed:b.readUInt16BE(52)};};const before=read();const speed=game.movementSpeed(ws);game.mounts.handle(ws,351,body(w=>w.i32(1)));const after=read(),v=growth.values(h);
 assert.equal(after.hp-before.hp,v[0]);assert.equal(after.atk-before.atk,v[3]);assert.equal(after.def-before.def,v[4]);assert.equal(game.movementSpeed(ws)-speed,v[8]);assert.ok(packets.some(p=>p.id===380));assert.ok(packets.some(p=>p.id===113));
 game.mounts.handle(ws,352,Buffer.alloc(0));assert.deepEqual(read(),before);assert.equal(game.movementSpeed(ws),speed);
 }finally{game.effects.close();game.jump.close();}
});
test('early stored stat records gain missing dream baseline without rerolling owned stats',()=>{
 const h=growth.prepare({horseId:12111});const copy=JSON.parse(JSON.stringify(h));delete copy.statBase.dreams;delete copy.statBase.dream;
 const pots=copy.pots.slice(),savvy=copy.savvy;assert.doesNotThrow(()=>growth.values(copy));assert.deepEqual(copy.pots,pots);assert.equal(copy.savvy,savvy);assert.deepEqual(growth.values(copy),growth.values(h));
});
test('evolved Long Lan uses its own client movement entry despite a stored black-horse baseline',()=>{
 const h=growth.prepare({id:1,horseId:12111,dream:0});const saved=JSON.parse(JSON.stringify(h));saved.horseId=12612;
 assert.equal(saved.statBase.horseId,12111);assert.equal(growth.baseValues(saved)[8],145);assert.equal(growth.values(saved)[8],145);
 saved.horseId=12642;assert.equal(growth.values(saved)[8],160);
 saved.horseId=12662;assert.equal(growth.values(saved)[8],160);
 const {World}=require('../src/world/world.cjs'),world=new World({enter:()=>{},leave:()=>{}}),packets=[],ws={ready:true,role:{id:100001,party:1,level:1,scene:20001,x:1,y:1}};
 const game=require('../src/gameplay/gameplay.cjs')({send:(ws,id,fn)=>{const w=new Writer();fn(w);packets.push({id,b:w.bytes()});},save:()=>{},clients:new Set([ws]),world});
 try{game.init(ws.role);ws.role.mounts.list=[saved];saved.horseId=12612;game.mounts.handle(ws,351,body(w=>w.i32(1)));
 assert.equal(game.movementSpeed(ws),295);assert.equal(packets.filter(p=>p.id===361).at(-1).b.readUInt16BE(4),295);assert.equal(packets.filter(p=>p.id===380).at(-1).b.readUInt16BE(52),295);
 ws.role.combat.effects={53021:{until:Date.now()+10000}};assert.equal(game.movementSpeed(ws),206);
 delete ws.role.combat.effects[53021];game.mounts.handle(ws,352,Buffer.alloc(0));assert.equal(game.movementSpeed(ws),150);
 }finally{game.effects.close();game.jump.close();}
});
test('raising mount quality succeeds at the configured rate, a failure spends the pill and raises the next chance',()=>{
 const rolls=[0.99,0.0,0.5,0.5,0.5,0.5];const {m,ws,packets,next}=setup(()=>rolls.shift()),h=ws.role.mounts.list[0],r=growth.rules;
 const count=id=>ws.role.inventory.slots.filter(i=>i.id===id).reduce((n,i)=>n+i.count,0);
 const q=h.quality;m.handle(ws,1341,body(w=>w.i32(1).u8(1)));
 const rateOf=()=>{const b=packets.filter(p=>p.id===1351).at(-1).b;return b.readInt16BE(b.length-2);};
 assert.equal(rateOf(),r.qualityRates[q]*100,'the panel shows the step rate');
 m.handle(ws,1342,body(w=>w.i32(1).u8(1).i16(0)));
 assert.equal(h.quality,q,'0.99 misses');assert.equal(count(1007),2,'a failure still spends the pill');assert.equal(h.qualityFails,1);
 assert.equal(packets.filter(p=>p.id===1352).at(-1).b[5],0,'the result says failed');
 assert.equal(rateOf(),(r.qualityRates[q]+r.qualityFailBonus)*100,'a failure raises the next chance');
 const before=h.pots.slice(),cap=growth.potCap(h,q+1);
 assert.ok(cap.every((v,i)=>v>h.potMax[i]),'the next tier has higher potential caps');
 next();m.handle(ws,1342,body(w=>w.i32(1).u8(1).i16(0)));
 assert.deepEqual(h.potMax,cap,'the caps rise with the quality');
 assert.ok(h.pots.every((v,i)=>v>=before[i]&&v<=cap[i]),'potential is rolled within the shown range');
 assert.equal(h.quality,q+1);assert.equal(h.qualityFails,0);assert.equal(count(1007),1);
 const shows=name=>packets.some(p=>p.b.includes(Buffer.from(name)));
 const tier=['Thường','Tốt','Hiếm','Thần'][q+1];assert.ok(shows('Hắc Mã ('+tier+')'),'the name follows the new quality');
 next();m.handle(ws,1341,body(w=>w.i32(1).u8(7)));assert.ok(shows('Xích Thố ('+tier+')'),'the advance preview keeps the quality');
});
test('a mount caught as a higher-quality variant still advances along the breed chain',()=>{
 const {m,ws}=setup(),h=ws.role.mounts.list[0];h.horseId=12131;h.quality=2;
 m.handle(ws,1342,body(w=>w.i32(1).u8(7).i16(0)));assert.equal(h.horseId,12211);assert.equal(h.quality,2);
});
test('savvy above 60 can teach a new mount skill, and a mount with 3 or more may forget an old one',()=>{
 const h=growth.prepare({id:1,horseId:12111});h.skills=[55002];
 h.savvy=60;assert.equal(growth.learn(h,[54001,54002],'savvy',()=>0),null,'60 is not above the threshold');
 h.savvy=61;assert.equal(growth.learn(h,[54001],'savvy',()=>0.99),null,'a miss teaches nothing');
 assert.deepEqual(growth.learn(h,[54001,55002],'savvy',()=>0),{learned:54001,forgot:0});assert.deepEqual(h.skills,[55002,54001]);
 assert.equal(growth.learn(h,[54001,55002],'savvy',()=>0),null,'nothing new left to learn');
 assert.equal(growth.learn(h,[54003],'grade',()=>0.05),null,'a grade-up teaches only rarely');
 h.skills=[55002,54001,54002];const got=growth.learn(h,[54003],'savvy',()=>0);
 assert.deepEqual(got,{learned:54003,forgot:55002});assert.deepEqual(h.skills,[54003,54001,54002]);
 h.skills=[54001,54002,54003,54004,54005,54006,54007,54008];assert.equal(growth.learn(h,[55001],'savvy',()=>0).forgot,54001,'at 8 skills one is always replaced');assert.equal(h.skills.length,8);
});
test('the savvy practice result names the skill learned',()=>{const rolls=[0,0,0.9];const {m,ws,packets}=setup(()=>rolls.length?rolls.shift():0.9),h=ws.role.mounts.list[0];h.savvy=80;h.skills=[55002];
 m.handle(ws,1342,body(w=>w.i32(1).u8(2).i16(0)));
 assert.equal(h.savvy,81);assert.equal(h.skills.length,2);
 const res=packets.filter(p=>p.id===1352).at(-1).b;assert.equal(res[5],1);assert.match(res.toString('utf8',8),/lĩnh ngộ kỹ năng mới/);
});

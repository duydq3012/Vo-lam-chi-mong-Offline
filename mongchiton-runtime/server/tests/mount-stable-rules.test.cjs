const {test}=require('node:test'),assert=require('node:assert/strict'),{Writer}=require('../src/network/codec.cjs');
const create=require('../src/gameplay/mounts.cjs'),growth=require('../src/gameplay/mount-growth.cjs');
const body=fn=>{const w=new Writer();fn(w);return w.bytes();};
const text=p=>{const n=p.b.readUInt16BE(1);return p.b.subarray(3,3+n).toString('utf8');};
function setup(horses){let time=1000;const packets=[],saves={n:0};
  const ws={ready:true,role:{level:1,copper:100000,inventory:{pages:1,slots:[{id:1007,count:5,slot:100},{id:1008,count:5,slot:101},{id:1227,count:5,slot:102}]}}};
  const inv={snapshot:()=>{},writeItem:()=>{},mountBonuses:()=>Array(9).fill(0),grant:()=>false};
  const m=create({send:(ws,id,fn)=>{const w=new Writer();fn(w);packets.push({id,b:w.bytes()});},save:()=>saves.n++,onChange:()=>{},inventory:inv,speed:()=>150,now:()=>time});
  for(const h of horses)m.init(ws.role).list.push(growth.prepare(h));
  return {m,ws,packets,saves,tick:()=>time+=1000,notices:()=>packets.filter(p=>p.id===112).map(text)};
}

test('a mount out fighting adds no movement speed; only the ridden mount does',()=>{
  const {ws}=setup([{id:1,horseId:12662,god:true},{id:2,horseId:12612}]),s=ws.role.mounts;
  s.fightId=1;s.rideId=0;assert.equal(create.bonuses(ws.role)[8],0);
  assert.ok(create.bonuses(ws.role)[3]>0,'the fight mount still adds its combat stats');
  s.rideId=2;const both=create.bonuses(ws.role)[8];
  s.fightId=0;assert.equal(both,create.bonuses(ws.role)[8]);assert.ok(both>0);
});

test('releasing a mount that still wears gear is refused and keeps the gear',()=>{
  const {m,ws,notices}=setup([{id:1,horseId:12111},{id:2,horseId:12111}]);
  ws.role.mounts.list[1].gear=[{slot:21,id:123456,count:1}];
  m.handle(ws,353,body(w=>w.i32(2)));
  assert.equal(ws.role.mounts.list.length,2);assert.equal(ws.role.mounts.list[1].gear.length,1);
  assert.match(notices().at(-1),/Tháo trang bị/);
  ws.role.mounts.list[1].gear=[];m.handle(ws,353,body(w=>w.i32(2)));assert.equal(ws.role.mounts.list.length,1);
});

test('a legendary or off-chain mount is never offered an advance, while the starter breed is',()=>{
  const {m,ws,packets,tick}=setup([{id:1,horseId:12662,god:true,quality:3},{id:2,horseId:12101}]);
  m.handle(ws,1341,body(w=>w.i32(1).u8(7)));const offer=packets.filter(p=>p.id===1351).at(-1);assert.equal(offer.b[5],0);
  tick();m.handle(ws,1342,body(w=>w.i32(1).u8(7).i16(0)));
  assert.equal(ws.role.mounts.list[0].horseId,12662);assert.equal(ws.role.copper,100000);
  assert.equal(packets.filter(p=>p.id===1352).at(-1).b[5],0);
  tick();m.handle(ws,1342,body(w=>w.i32(2).u8(7).i16(0)));assert.equal(ws.role.mounts.list[1].horseId,12111);
  tick();m.handle(ws,1342,body(w=>w.i32(2).u8(7).i16(0)));assert.equal(ws.role.mounts.list[1].horseId,12211);
});

test('the pen grows on the client request alone when expansion is free',()=>{
  const {m,ws,packets}=setup([]);
  m.handle(ws,1345,Buffer.from([0]));assert.equal(ws.role.mounts.maxSlot,4);
  const reply=packets.filter(p=>p.id===1353).at(-1);assert.equal(reply.b[0],1);assert.equal(reply.b[1],4);
  ws.role.mounts.maxSlot=growth.rules.maxSlots;m.handle(ws,1345,Buffer.from([0]));assert.equal(ws.role.mounts.maxSlot,growth.rules.maxSlots);
  m.handle(ws,1345,Buffer.from([2]));assert.equal(ws.role.mounts.maxSlot,growth.rules.maxSlots);
});

test('god aptitude goes out on 2510 in the client layout, and 1354 is not sent',()=>{
  const {m,ws,packets}=setup([{id:7,horseId:12662,god:true,apt:[10,20,30,40]}]);
  m.handle(ws,1340,body(w=>w.i32(7)));
  assert.equal(packets.some(p=>p.id===1354),false);
  const p=packets.find(p=>p.id===2510).b;
  assert.equal(p.readInt32BE(0),7);assert.equal(p[4],2);assert.equal(p.readInt16BE(5),0);
  assert.deepEqual([p.readDoubleBE(7),p.readDoubleBE(15),p.readDoubleBE(23)],[10,20,40]);assert.equal(p[31],0);assert.equal(p.length,32);
});

test('auto-ride skips the fight mount and stays silent when no other mount is free',()=>{
  const {m,ws,notices}=setup([{id:1,horseId:12111},{id:3,horseId:12211}]);
  ws.role.mounts.fightId=1;m.handle(ws,351,body(w=>w.i32(-1)));
  assert.equal(ws.role.mounts.rideId,3);assert.equal(notices().length,0);
  const solo=setup([{id:1,horseId:12111}]);solo.ws.role.mounts.fightId=1;
  solo.m.handle(solo.ws,351,body(w=>w.i32(-1)));assert.equal(solo.ws.role.mounts.rideId,0);assert.equal(solo.notices().length,0);
});

test('kill EXP sends nothing and saves nothing when no mount is out',()=>{
  const {m,ws,packets,saves}=setup([{id:1,horseId:12111}]);
  m.gain(ws,10);assert.equal(packets.length,0);assert.equal(saves.n,0);
  ws.role.mounts.rideId=1;m.gain(ws,10);assert.equal(saves.n,1);assert.ok(packets.some(p=>p.id===360));
  assert.equal(ws.role.mounts.list[0].exp,10);
});

test('god aptitude on the quality or savvy tab gets its own explanation',()=>{
  const {m,ws,notices}=setup([{id:1,horseId:12662,god:true,quality:3}]);
  for(const tab of [1,2]){m.handle(ws,1347,body(w=>w.i32(1).u8(tab)));assert.match(notices().at(-1),/Công, Thủ, Thân Pháp và Sinh Lực/);}
  assert.equal(ws.role.copper,100000);
  m.handle(ws,1347,body(w=>w.i32(1).u8(3)));assert.equal(ws.role.mounts.list[0].apt[0],10);
});

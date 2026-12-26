const {test}=require('node:test'),assert=require('node:assert/strict');
const create=require('../src/gameplay/mounts.cjs'),{Writer}=require('../src/network/codec.cjs');
const body=n=>new Writer().i32(n).bytes();
test('mount ownership, riding restrictions, release and persistence',()=>{
 const packets=[],ws={ready:true,role:{level:1}};let allowed=true,saves=0;
 const m=create({send:(ws,id,fn)=>{const w=new Writer();fn(w);packets.push({id,b:w.bytes()})},save:()=>saves++,speed:()=>155,onChange:()=>{},canRide:()=>allowed});
 m.login(ws);assert.equal(packets[0].id,360);assert.equal(ws.role.mounts.list.length,0);
 ws.role.mounts.list.push({id:1,horseId:12101,grade:1});
 m.handle(ws,351,body(999));assert.equal(ws.role.mounts.rideId,0);
 allowed=false;m.handle(ws,351,body(1));assert.equal(ws.role.mounts.rideId,0);
 allowed=true;m.handle(ws,351,body(-1));assert.equal(ws.role.mounts.rideId,1);
 m.handle(ws,353,body(1));assert.equal(ws.role.mounts.list.length,1);
 const restored=JSON.parse(JSON.stringify(ws.role));assert.equal(create.ridden(restored).horseId,12101);
 m.handle(ws,352,Buffer.alloc(0));assert.equal(ws.role.mounts.rideId,0);
 m.handle(ws,353,body(1));m.init(ws.role);assert.equal(ws.role.mounts.list.length,0);
 assert.throws(()=>m.handle(ws,351,Buffer.alloc(1)),/length/);assert.equal(saves,3);
});
test('capture without quests validates scene, range, timer and ownership; moving cancels',()=>{
 let now=0;const entities=new Map(),ws={ready:true,role:{id:100,scene:20030,x:10,y:10}},world={add:e=>entities.set(e.id,e),remove:e=>entities.delete(e.id)};
 const m=create({send:()=>{},save:()=>{},speed:()=>150,onChange:()=>{},world,now:()=>now,wildDefinitions:[{entityId:600001,scene:20030,cfgId:12111,horseId:12111,x:11,y:11,taskId:100}]});
 m.login(ws);assert.equal(ws.role.mounts.list.length,0);
 ws.role.scene=20001;m.handle(ws,354,body(600001));assert.equal(ws.mountCapture,undefined);
 ws.role.scene=20030;ws.role.x=16;m.handle(ws,354,body(600001));assert.equal(ws.mountCapture,undefined,'5 tiles is too far');
 ws.role.x=14;ws.role.y=14;m.handle(ws,354,body(600001));assert.ok(ws.mountCapture,'the client starts a capture from 3 tiles away');
 ws.role.x=10;ws.role.y=10;m.handle(ws,354,body(600001));assert.ok(ws.mountCapture);
 m.handle(ws,357,Buffer.alloc(0));assert.equal(ws.role.mounts.list.length,0);
 ws.role.x++;m.tick(ws);assert.equal(ws.mountCapture,undefined);
 m.handle(ws,354,body(600001));now=3001;m.handle(ws,357,Buffer.alloc(0));
 assert.equal(ws.role.mounts.list.length,1);assert.equal(ws.role.mounts.list[0].horseId,12111);assert.equal(entities.size,0);
 m.handle(ws,357,Buffer.alloc(0));assert.equal(ws.role.mounts.list.length,1);
});
test('all reference horse packs are capturable entities, never combat actors',()=>{
 const fs=require('fs'),{Grid}=require('../src/map/collision.cjs'),g=new Grid(fs.readFileSync('resolved-data/map/machang.vmap'));
 const monsters=require('../src/gameplay/monsters.cjs'),{horseId}=require('../src/gameplay/wild-horses.cjs');
 const rows=monsters.allSpawns(20030,g).filter(r=>horseId(20030,r.cfgId));assert.equal(rows.length,16);
 assert.equal(monsters.spawns(20030,g).some(r=>horseId(20030,r.cfgId)),false);
 const {World}=require('../src/world/world.cjs'),world=new World({enter:()=>{},leave:()=>{}}),packets=[];
 const ws={ready:true,role:{id:100001,level:1,party:1,scene:20030,x:58,y:16}};
 const game=require('../src/gameplay/gameplay.cjs')({send:(ws,id,fn)=>{const w=new Writer();fn(w);packets.push({id,b:w.bytes()});},clients:new Set([ws]),world,collision:{maps:new Map([[20030,g]])},save:()=>{}});
 try{
  game.init(ws.role);game.dummy(ws);game.mounts.login(ws);
  const horse=world.instance(20030).entities.get(rows[0].id);assert.ok(horse);assert.equal(horse.actor,undefined);
  for(const row of rows)assert.equal(world.instance(20030).entities.get(row.id).actor,undefined);
  const attack=body(horse.id);game.handle(ws,6,attack);const cast=new Writer().i32(51011).u32(horse.id).bytes();game.handle(ws,200,cast);
  assert.equal(packets.some(p=>p.id===109||p.id===110),false,'horse never takes combat damage');
  game.mounts.handle(ws,354,attack);assert.ok(ws.mountCapture,'same reference entity supports capture');
  const wild=packets.find(p=>p.id===363).b;const ids=Array.from({length:wild.readUInt16BE()},(_,i)=>wild.readInt32BE(2+i*4));for(const id of [4000,4010,4050,4090])assert.ok(ids.includes(id));
 }finally{game.effects.close();game.jump.close();}
});

test('a full stable opens a free slot for a catch, so the fourth Mã Lục horse can be taken',()=>{
 let now=0;const ws={ready:true,role:{id:100,scene:20030,x:10,y:10}},world={add:()=>{},remove:()=>{}};
 const m=create({send:()=>{},save:()=>{},speed:()=>150,onChange:()=>{},world,now:()=>now,wildDefinitions:[{entityId:600001,scene:20030,cfgId:4090,horseId:12311,x:11,y:11}]});
 m.login(ws);const s=ws.role.mounts;for(const h of [12101,12111,12211])s.list.push({id:s.list.length+1,horseId:h,grade:1});
 assert.equal(s.list.length,s.maxSlot,'stable full');
 m.handle(ws,354,body(600001));assert.ok(ws.mountCapture,'the catch starts');now=3001;m.handle(ws,357,Buffer.alloc(0));
 assert.equal(s.list.length,4);assert.equal(s.maxSlot,4);assert.equal(s.list.at(-1).horseId,12311);
});

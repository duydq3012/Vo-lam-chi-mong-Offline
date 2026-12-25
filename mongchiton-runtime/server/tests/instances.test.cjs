const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {World}=require('../src/world/world.cjs');
const {Writer}=require('../src/network/codec.cjs');
const {CollisionMaps}=require('../src/map/collision.cjs');
const {loadScenes}=require('../src/world/scene-layers.cjs');
const ROOT=path.resolve(__dirname,'../..');
// Match app.cjs: the base build 7c1bebf98598 plus the optional 29ee050459b0 scene/map layer (where
// chains such as Tàng Kinh Các live), so the loaded dungeon catalog is the same as in production.
const sceneLayer=path.join(ROOT,'resolved-data/scene-29ee050459b0');
const mapLayer=path.join(ROOT,'resolved-data/map-29ee050459b0');
const {scenes}=loadScenes(path.join(ROOT,'resolved-data/scene'),fs.existsSync(sceneLayer)?[sceneLayer]:[]);
const collision=new CollisionMaps(scenes,path.join(ROOT,'resolved-data/map'),fs.existsSync(mapLayer)?[mapLayer]:[]);
const catalog=require('../data/instances.json');
const body=fn=>{const w=new Writer();fn?.(w);return w.bytes();};

// In-process server: real gameplay, world, scenes and terrain; the socket side of app.cjs is simulated.
function harness(){
 const packets=[],clients=new Set();
 const send=(ws,id,fn)=>{const w=new Writer();fn(w);packets.push({ws,id,b:w.bytes()});};
 const world=new World({enter:(ws,e)=>send(ws,103,w=>w.u16(1).u32(e.id)),leave:(ws,e)=>send(ws,104,w=>w.u16(1).u32(e.id))});
 const game=require('../src/gameplay/gameplay.cjs')({send,clients,world,collision,scenes,save:()=>{}});
 let next=200001;
 // C2 ready, as app.cjs handles it.
 function ready(ws){const r=ws.role;ws.ready=true;game.dummy(ws);ws.entity={id:r.id,scene:r.scene,x:r.x,y:r.y,peer:ws,write:()=>{}};world.add(ws.entity);}
 function player(name,{level=100,x=59,y=69}={}){
  const ws={readyState:1,ready:false,role:{id:next++,name,level,party:1,head:10,sex:0,body:158,scene:20002,x,y}};
  game.init(ws.role);clients.add(ws);ready(ws);return ws;
 }
 const of=(ws,id)=>packets.filter(p=>p.ws===ws&&p.id===id);
 const last=(ws,id)=>of(ws,id).at(-1);
 // Follow every pending S102 the way the client does: load the scene, then C2.
 function settle(){for(const ws of clients)if(!ws.ready&&ws.readyState===1)ready(ws);for(const ws of clients)game.tick(ws);}
 function enter(ws,def,mode=1){game.handle(ws,651,body(w=>w.i32(catalog.npc.id).i32(def.floors[0]).u8(mode).u8(0)));settle();}
 function kill(ws,d){
  const r=ws.role;r.combat.castUntil=0;r.combat.cooldowns={};d.hp=1;
  r.x=d.x;r.y=d.y;world.move(ws.entity,d.x,d.y);
  game.handle(ws,6,body(w=>w.u32(d.id)));
 }
 function teamUp(leader,...members){
  for(const m of members){game.handle(leader,421,body(w=>w.u8(1).str(m.role.name)));game.handle(m,422,body(w=>w.u8(1).i32(leader.role.id)));}
 }
 const actors=ws=>[...game.instances.runs.values()].length&&ws.place?[...(world.instances.get(ws.place.key)?.entities.values()||[])].filter(e=>e.actor).map(e=>e.actor):[];
 return {game,world,packets,clients,player,of,last,settle,enter,kill,teamUp,actors,ready,close(){game.effects.close();game.jump.close();}};
}
const boss=catalog.dungeons.find(d=>d.floors[0]===20198),tower=catalog.dungeons.find(d=>d.id===2);
const doanh=catalog.dungeons.find(d=>d.id===113),mecung=catalog.dungeons.find(d=>d.id===114),cangjing=catalog.dungeons.find(d=>d.id===115);
const sees=(h,a,b)=>a.entity.visible.has(b.entity);
const nextPort=(def,i)=>def.nexts?(Array.isArray(def.nexts[i])?{x:def.nexts[i][0],y:def.nexts[i][1]}:null):(def.next||null);
function hudRounds(b){let o=4;o+=2+b.readUInt16BE(o);o+=4+4+1;return {round:b.readUInt16BE(o),rounds:b.readUInt16BE(o+2)};}
function stepFloor(h,ws,def){const p=nextPort(def,ws.place.floor);ws.role.x=p.x;ws.role.y=p.y;h.world.move(ws.entity,p.x,p.y);h.game.handle(ws,654,body(w=>w.i16(p.x).i16(p.y)));h.settle();}
// Walk a chain end to end. Every floor now holds monsters (verified or borrowed), so each one must be
// cleared: the gate is closed on arrival, refuses to port, stays closed with one monster left, and
// opens only on the last kill; the final floor's last kill completes the run. Returns per-floor info.
function traverse(h,ws,def){
 const visited=[],spawns=[],counts=[];
 for(let guard=0;guard<def.floors.length+2;guard++){
  const idx=ws.place.floor,here=h.actors(ws).filter(d=>d.hp>0),run=h.game.instances.runs.get(ws.place.run);
  const last=idx>=def.floors.length-1,label=`floor ${idx+1} (${def.floors[idx]})`;
  visited.push(idx);counts.push(here.length);for(const d of here)spawns.push(d);
  assert.ok(here.length>0,label+' has monsters to clear');
  assert.equal(run.floors[idx].cleared,false,label+' is not clear on arrival');
  if(!last){
   assert.equal(h.last(ws,678).b.at(-1),0,label+' gate closed on arrival');
   stepFloor(h,ws,def);
   assert.equal(ws.place.floor,idx,label+' closed gate does not port');assert.match(h.last(ws,112).b.toString(),/Cổng chưa mở/);
  }
  for(const d of here.slice(0,-1))h.kill(ws,d);
  h.settle();
  assert.equal(run.floors[idx].cleared,false,label+' one monster left: still closed');assert.equal(run.done,false);
  if(!last)assert.equal(h.last(ws,678).b.at(-1),0);
  h.kill(ws,here.at(-1));h.settle();
  assert.equal(run.floors[idx].cleared,true,label+' cleared by the last kill');
  if(last)break;
  assert.equal(h.last(ws,678).b.at(-1),1,label+' gate opens once the floor is clear');
  stepFloor(h,ws,def);
  assert.equal(ws.place.floor,idx+1,label+' open gate ports to the next floor');
 }
 return {visited,spawns,counts};
}

test('NPC Truyền Tống offers the instance function and lists the catalog in the client layout',t=>{
 const h=harness();
 try{
  const a=h.player('A');
  h.game.handle(a,300,body(w=>w.i32(1656)));
  const menu=h.last(a,320).b;
  assert.equal(menu.readInt32BE(0),1656);assert.equal(menu[12],1);assert.equal(menu.readInt32BE(13),16);
  h.game.handle(a,650,body(w=>w.i32(1656)));
  const list=h.last(a,670).b;assert.equal(list.readInt32BE(0),1656);assert.equal(list[4],catalog.dungeons.length);
  assert.equal(list.readInt32BE(5),2);assert.equal(list.readInt32BE(9),20038);
  // 2041 travel cannot reach a dungeon floor directly.
  h.game.handle(a,2041,body(w=>w.i32(20198)));
  assert.match(h.last(a,112).b.toString(),/Truyền Tống/);
 }finally{h.close();}
});

test('two solo players get isolated copies of the same dungeon scene',()=>{
 const h=harness();
 try{
  const a=h.player('A'),b=h.player('B');
  assert.equal(sees(h,a,b),true);
  h.enter(a,boss);h.enter(b,boss);
  assert.equal(a.role.scene,20198);assert.equal(b.role.scene,20198);
  assert.equal(h.last(a,102).b.readInt32BE(0),20198,'protocol scene id unchanged');
  assert.notEqual(a.place.key,b.place.key);
  assert.equal(h.world.instances.has(20198),false,'no shared copy');
  assert.equal(sees(h,a,b),false);assert.equal(sees(h,b,a),false);
  const ma=h.actors(a),mb=h.actors(b);
  assert.ok(ma.length>0);assert.equal(ma.length,mb.length);
  assert.deepEqual(ma.map(d=>d.cfgId),mb.map(d=>d.cfgId),'same verified spawn table');
  assert.ok(ma.every(d=>d.cfgId===1082&&d.name==='Hoắc Đô'),'only the scene\'s verified monsters');
  // Damage in A's copy never reaches B.
  h.packets.length=0;h.kill(a,ma[0]);
  assert.equal(ma[0].hp,0);assert.equal(mb[0].hp,mb[0].maxHp);
  assert.equal(h.of(b,110).length,0);assert.ok(h.of(a,110).length>0);
 }finally{h.close();}
});

test('a party shares one copy after the ask/countdown, and two parties stay apart',t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:new Date(2026,11,4,10,0,0)});
 const h=harness();
 try{
  const [a,b,c,d]=['A','B','C','D'].map(n=>h.player(n));
  h.teamUp(a,b);h.teamUp(c,d);
  h.enter(b,tower);
  assert.match(h.last(b,674).b.toString(),/đội trưởng/,'only the leader starts');
  h.enter(a,tower);
  const ask=h.last(b,671).b,askId=ask.readInt32BE(0);
  assert.equal(h.last(a,671).b.readInt32BE(0),askId);assert.equal(a.role.scene,20002);
  h.game.handle(b,652,body(w=>w.i32(askId).u8(1)));
  assert.equal(h.last(a,672).b.readInt32BE(0),b.role.id);
  assert.equal(h.last(a,673).b[4],catalog.countdownSecs);
  t.mock.timers.tick(catalog.countdownSecs*1000);h.game.instances.sweep();h.settle();
  assert.equal(a.role.scene,20038);assert.equal(b.role.scene,20038);
  assert.equal(a.place.key,b.place.key);assert.equal(sees(h,a,b),true);
  // Second party, refusal first, then agreement.
  h.enter(c,tower);let id=h.last(d,671).b.readInt32BE(0);
  h.game.handle(d,652,body(w=>w.i32(id).u8(2)));
  assert.match(h.last(c,674).b.toString(),/từ chối/);assert.equal(c.role.scene,20002);
  h.enter(c,tower);id=h.last(d,671).b.readInt32BE(0);h.game.handle(d,652,body(w=>w.i32(id).u8(1)));
  t.mock.timers.tick(catalog.countdownSecs*1000);h.game.instances.sweep();h.settle();
  assert.equal(c.place.key,d.place.key);assert.notEqual(c.place.key,a.place.key);
  assert.equal(sees(h,c,a),false);assert.equal(sees(h,a,c),false);assert.equal(sees(h,c,d),true);
  // HUD: S675 names the instance, floor 1/13.
  const hud=h.last(a,675).b;assert.equal(hud.readInt32BE(0),2);
  // A teammate who was elsewhere joins the running copy.
  const e=h.player('E');h.teamUp(a,e);h.enter(e,tower);
  assert.equal(e.place.key,a.place.key);
 }finally{h.close();}
});

test('floor portal opens when the floor is cleared; finishing rewards and the copy closes',t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:new Date(2026,11,4,10,0,0)});
 const h=harness();
 try{
  const a=h.player('A');h.enter(a,tower);
  assert.equal(h.last(a,678).b.at(-1),0,'next-floor port announced closed');assert.equal(h.last(a,678).b.readInt16BE(9),tower.next.x);
  const port=tower.next;
  a.role.x=port.x;a.role.y=port.y;h.world.move(a.entity,port.x,port.y);
  h.game.handle(a,654,body(w=>w.i16(port.x).i16(port.y)));
  assert.equal(a.role.scene,20038);assert.match(h.last(a,112).b.toString(),/Cổng chưa mở/);
  for(const d of h.actors(a))h.kill(a,d);
  const ports=h.last(a,678).b;assert.equal(ports.at(-1),1,'port open after the floor is cleared');
  a.role.x=port.x;a.role.y=port.y;h.world.move(a.entity,port.x,port.y);
  const key=a.place.key;
  h.game.handle(a,654,body(w=>w.i16(port.x).i16(port.y)));h.settle();
  assert.equal(a.role.scene,20039);assert.equal(a.place.floor,1);
  assert.equal(h.world.instances.has(key),true,'earlier floors live until the run ends');
  // Single-floor boss dungeon: clearing completes the run.
  const b=h.player('B');const exp=b.role.exp||0;h.enter(b,boss);
  for(const d of h.actors(b))h.kill(b,d);
  const run=h.game.instances.runs.get(b.place.run);assert.equal(run.done,true);
  const hud=h.last(b,675).b;assert.equal(hud[4+2+hud.readUInt16BE(4)+8],1,'HUD timer stops when finished');
  assert.ok((b.role.exp||0)>exp);
  const bkey=b.place.key;
  t.mock.timers.tick(catalog.closeAfterClearSecs*1000);h.game.instances.sweep();h.settle();
  assert.equal(b.role.scene,20002);assert.equal(b.place,null);assert.equal(h.game.instances.runs.has(run.id),false);
  assert.equal(h.world.instances.has(bkey),false,'copy cleaned up');
 }finally{h.close();}
});

test('timer expiry returns everyone to the entrance and destroys the copy',t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:new Date(2026,11,4,10,0,0)});
 const h=harness();
 try{
  const a=h.player('A',{x:58,y:70});h.enter(a,boss);const key=a.place.key;
  t.mock.timers.tick(boss.lifeMinutes*60000-1000);h.game.instances.sweep();assert.equal(a.role.scene,20198);
  t.mock.timers.tick(1000);h.game.instances.sweep();h.settle();
  assert.deepEqual([a.role.scene,a.role.x,a.role.y],[20002,58,70]);
  assert.match(h.of(a,112).map(p=>p.b.toString()).join(),/Hết thời gian/);
  assert.equal(h.last(a,675).b.readInt32BE(0),0,'HUD closed');
  assert.equal(h.world.instances.has(key),false);assert.equal(h.game.instances.runs.size,0);
  assert.equal(a.role.dungeon,undefined);
  // Daily limit counts the entry (local rule: 2 a day for boss dungeons).
  h.enter(a,boss);
  assert.equal(a.role.instanceDaily.counts[boss.id],2);
 }finally{h.close();}
});

test('leaving through the exit portal or logging out empties and removes the copy; re-login lands at the entrance',t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:new Date(2026,11,4,10,0,0)});
 const h=harness();
 try{
  const a=h.player('A',{x:60,y:69});h.enter(a,boss);const key=a.place.key;
  const exit=scenes.get(20198).trans[0];
  a.role.x=exit.x;a.role.y=exit.y;h.world.move(a.entity,exit.x,exit.y);
  h.game.handle(a,10051,body(w=>w.i16(exit.x).i16(exit.y)));h.game.instances.sweep();h.settle();
  assert.deepEqual([a.role.scene,a.role.x,a.role.y],[20002,60,69]);
  assert.equal(h.world.instances.has(key),false);assert.equal(h.game.instances.runs.size,0);
  // Disconnect inside: the copy waits out the rejoin grace, then is removed; the saved role wakes up at the entrance.
  const b=h.player('B',{x:61,y:70});h.enter(b,boss);const bkey=b.place.key;
  b.readyState=3;h.world.remove(b.entity);h.clients.delete(b);h.game.instances.sweep();
  assert.equal(h.game.instances.runs.size,1,'copy held open for a reconnect');
  t.mock.timers.tick(catalog.rejoinGraceSecs*1000);h.game.instances.sweep();
  assert.equal(h.world.instances.has(bkey),false);assert.equal(h.game.instances.runs.size,0);
  assert.equal(b.role.scene,20198);
  h.game.instances.login(b.role);
  assert.deepEqual([b.role.scene,b.role.x,b.role.y],[20002,61,70]);assert.equal(b.role.dungeon,undefined);
  // A role saved on a dungeon floor without a record goes next to the NPC.
  const lost={scene:20045,x:5,y:5};h.game.instances.login(lost);
  assert.equal(lost.scene,20002);assert.ok(Math.abs(lost.x-59)<=3&&Math.abs(lost.y-67)<=3);
 }finally{h.close();}
});

test('normal scenes keep one shared copy keyed by scene id',()=>{
 const h=harness();
 try{
  const a=h.player('A'),b=h.player('B');
  assert.equal(h.world.instances.has(20002),true);assert.equal(a.entity.place,undefined);
  assert.equal(sees(h,a,b),true);
 }finally{h.close();}
});

test('activity BOSS tab lists verified scheduled bosses; card tabs answer an empty page',t=>{
 t.mock.timers.enable({apis:['Date'],now:new Date(2026,11,4,9,0,0)});
 const h=harness();
 try{
  const a=h.player('A');
  h.game.handle(a,950,Buffer.alloc(0));
  const p=h.last(a,970).b;let o=0;const str=()=>{const n=p.readUInt16BE(o);o+=2;const s=p.toString('utf8',o,o+n);o+=n;return s;};
  assert.equal(str(),'12:30');assert.equal(p.readInt32BE(o),3.5*3600);o+=4;
  const n=p[o++];assert.ok(n>=10);
  const id=p.readInt32BE(o);o+=4;assert.equal(id,1082);assert.equal(str(),'Hoắc Đô');o+=2;
  assert.equal(p.readInt32BE(o),10019);o+=4;assert.equal(str(),'Xích Doan');assert.equal(p.readInt32BE(o),20160);
  h.game.handle(a,951,body(w=>w.u8(1).u16(1)));
  assert.deepEqual([...h.last(a,971).b],[1,0,1,0,1,0]);
 }finally{h.close();}
});

test('the Truyền Tống list now carries the three extra chains with their floor counts',()=>{
 const h=harness();
 try{
  const a=h.player('A');
  h.game.handle(a,650,body(w=>w.i32(1656)));
  const b=h.last(a,670).b;
  assert.equal(b[4],catalog.dungeons.length,'every loaded dungeon is offered');
  assert.equal(doanh.floors.length,20);assert.equal(mecung.floors.length,16);assert.equal(cangjing.floors.length,10);
  // The three chains and their scenes resolve and are walkable in the loaded world.
  for(const def of [doanh,mecung,cangjing])for(const f of def.floors){assert.ok(scenes.has(f),'scene '+f+' loaded');assert.ok(collision.maps.get(f),'grid '+f);}
 }finally{h.close();}
});

test('Doanh Trại: solo private copy, HUD, reference-pack + borrowed monsters, full 20-floor traverse and cleanup',t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:new Date(2026,11,4,10,0,0)});
 const h=harness();
 try{
  const a=h.player('A'),b=h.player('B');
  h.enter(a,doanh);h.enter(b,doanh);
  assert.equal(a.role.scene,doanh.floors[0]);assert.equal(h.last(a,102).b.readInt32BE(0),doanh.floors[0],'protocol scene id unchanged');
  assert.notEqual(a.place.key,b.place.key);assert.equal(h.world.instances.has(doanh.floors[0]),false,'no shared copy');
  assert.equal(sees(h,a,b),false);
  const hud=h.last(a,675).b;assert.equal(hud.readInt32BE(0),113);
  assert.deepEqual(hudRounds(hud),{round:1,rounds:20},'HUD shows floor 1/20');
  const {visited,spawns}=traverse(h,a,doanh);
  assert.deepEqual(visited,doanh.floors.map((_,i)=>i),'reached every one of the 20 floors in order');
  assert.ok(spawns.length>0,'at least some floors spawned monsters');
  // Verified floors keep their reference packs; the seven data-less floors borrow (LOCAL, see floorMonsters).
  for(const d of spawns){
   assert.ok(Number.isInteger(d.cfgId)&&d.cfgId>0,'verified cfgId '+d.cfgId);
   const borrowedFloor=String(d.entity.scene) in doanh.floorMonsters;
   assert.equal(d.placement,borrowedFloor?'local-borrowed':'reference-pack');
  }
  const run=h.game.instances.runs.get(a.place.run);assert.equal(run.done,true,'finished the chain');
  assert.ok((a.role.exp||0)>0);
  const key=a.place.key;
  t.mock.timers.tick(catalog.closeAfterClearSecs*1000);h.game.instances.sweep();h.settle();
  assert.equal(a.role.scene,20002);assert.equal(a.place,null);assert.equal(h.world.instances.has(key),false,'copy cleaned up');
 }finally{h.close();}
});

// ── Borrowed floors (LOCAL rule, floorMonsters in instances.json) ─────────────────────────────────
const monstersModule=require('../src/gameplay/monsters.cjs');
const spawnsOf=scene=>monstersModule.spawns(scene,collision.maps.get(scene));
const factory=(data=catalog)=>require('../src/gameplay/instances.cjs')({send(){},clients:new Set(),save(){},world:{},scenes,collision,data});
// The floors the verified pipeline leaves empty (the dungeon pass marked them none-verified).
const EMPTY={113:[20061,20062,20064,20115,20067,20068,20069],
 114:[20033,20177,20178,20179,20180,20181,20182,20183,20184,20185,20186,20187,20188,20189,20191],
 115:[20231,20232,20233,20234,20235,20236,20237,20238,20239,20240]};
const originalRows=Object.values(require('../../resolved-data/original-monsters.json').scenes).flat();
const referenceModels=require('../../resolved-data/volamcm/monster-models.json');
const verifiedMonster=r=>originalRows.some(o=>o.cfgId===r.cfgId&&o.name===r.name&&o.model===r.model)
 ||(referenceModels[r.cfgId]?.name===r.name&&referenceModels[r.cfgId]?.avatarId===r.model);
const mixKey=r=>`${r.cfgId}|${r.name}|${r.model}`;
const mixOf=rows=>rows.reduce((m,r)=>m.set(mixKey(r),(m.get(mixKey(r))||0)+1),new Map());

function hudKills(b){let o=4;o+=2+b.readUInt16BE(o);o+=4+4+1+2+2;return {killed:b.readInt32BE(o),total:b.readInt32BE(o+4)};}

test('Mê Cung: every floor must be cleared (15 borrow the Chuột Mê Cung of floor 15) and the run completes',t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:new Date(2026,11,4,10,0,0)});
 const h=harness();
 try{
  const a=h.player('A');h.enter(a,mecung);const exp=a.role.exp||0;
  assert.equal(a.role.scene,20033);assert.equal(h.last(a,675).b.readInt32BE(0),114);
  const {visited,spawns,counts}=traverse(h,a,mecung);
  assert.deepEqual(visited,mecung.floors.map((_,i)=>i),'reached all 16 floors');
  assert.deepEqual(counts,mecung.floors.map(()=>40),'40 Chuột Mê Cung on every floor');
  for(const d of spawns){
   assert.equal(d.cfgId,13033);assert.equal(d.name,'Chuột Mê Cung');assert.equal(d.model,10043);
   assert.equal(d.placement,d.entity.scene===20190?'reference-pack':'local-borrowed');
  }
  assert.equal(h.game.instances.runs.get(a.place.run).done,true,'clearing floor 16 completes the run');
  assert.ok((a.role.exp||0)>exp);
 }finally{h.close();}
});

test('Tàng Kinh Các: every floor borrows verified Chiến Trường monsters, must be cleared, and the run completes',t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:new Date(2026,11,4,10,0,0)});
 const h=harness();
 try{
  const a=h.player('A'),b=h.player('B');
  h.enter(a,cangjing);h.enter(b,cangjing);
  assert.equal(a.role.scene,20231);assert.notEqual(a.place.key,b.place.key,'private copy per player');
  const hud=h.last(a,675).b;assert.equal(hud.readInt32BE(0),115,'HUD names the instance');
  assert.deepEqual(hudRounds(hud),{round:1,rounds:10});
  assert.deepEqual(hudKills(hud),{killed:0,total:12},'HUD total counts the borrowed monsters');
  const {visited,spawns,counts}=traverse(h,a,cangjing);
  assert.deepEqual(visited,cangjing.floors.map((_,i)=>i),'reached all 10 floors');
  // 24 on Chiến Trường's 16k walkable tiles, scaled (clamped x0.5) to 12; floors 8-10 are larger.
  assert.deepEqual(counts,[12,12,12,12,12,12,12,18,18,18]);
  const source=new Set(spawnsOf(20010).map(r=>r.cfgId));
  for(const d of spawns){assert.ok(source.has(d.cfgId),'Chiến Trường monster '+d.cfgId);assert.equal(d.placement,'local-borrowed');}
  const run=h.game.instances.runs.get(a.place.run);assert.equal(run.done,true,'clearing floor 10 completes the run');
  const key=a.place.key;
  t.mock.timers.tick(catalog.closeAfterClearSecs*1000);h.game.instances.sweep();h.settle();
  assert.equal(a.role.scene,20002);assert.equal(a.place,null);assert.equal(h.world.instances.has(key),false);
  // The other copy can still walk out of the entrance exit before clearing anything.
  assert.equal(h.last(b,678).b.at(-1),0,'b\'s first gate is closed');
  const exit=scenes.get(20231).trans.find(tr=>tr.target===20002);
  b.role.x=exit.x;b.role.y=exit.y;h.world.move(b.entity,exit.x,exit.y);
  h.game.handle(b,654,body(w=>w.i16(exit.x).i16(exit.y)));h.game.instances.sweep();h.settle();
  assert.equal(b.role.scene,20002);assert.equal(b.place,null);
 }finally{h.close();}
});

test('every previously empty floor now spawns real, verified monsters; nothing else is borrowed',()=>{
 const inst=factory();
 for(const def of [doanh,mecung,cangjing]){
  assert.deepEqual(Object.keys(def.floorMonsters).map(Number).sort(),[...EMPTY[def.id]].sort(),def.name+': exactly the empty floors are filled');
  for(const scene of def.floors){
   if(!EMPTY[def.id].includes(scene)){assert.equal(inst.spawns(scene),null,scene+' keeps its verified spawns');assert.ok(spawnsOf(scene).length>0);continue;}
   assert.equal(spawnsOf(scene).length,0,scene+' has no verified data of its own');
   assert.equal(def.floorMonsters[scene].source,'local-borrowed');
   const rows=inst.spawns(scene);
   assert.ok(rows?.length>0,scene+' now spawns monsters');
   for(const r of rows){
    assert.ok(verifiedMonster(r),`${scene}: ${r.cfgId} ${r.name} model ${r.model} is in verified data`);
    assert.ok(r.maxHp>0);assert.equal(r.placement,'local-borrowed');assert.equal(r.borrowedFrom,def.floorMonsters[scene].from);
    assert.ok(r.exp>0&&r.copper>0,'borrowed monsters are not guards');
   }
  }
 }
 // No catalogued floor is left without monsters: the arrival auto-open path is a fallback only.
 for(const def of catalog.dungeons)for(const scene of def.floors)if(scenes.has(scene)&&collision.maps.get(scene))
  assert.ok((inst.spawns(scene)||spawnsOf(scene)).length>0,scene+' has monsters');
});

test('floorMonsters picks its sources by the stated rules',()=>{
 const world=new Map(require('../../resolved-data/world.json').scenes.map(s=>[s.id,s]));
 for(const def of [doanh,mecung,cangjing]){
  const verified=def.floors.map(s=>spawnsOf(s).length>0),rule=[];
  def.floors.forEach((scene,i)=>{
   if(verified[i])return;
   const spec=def.floorMonsters[scene];
   // 1. nearest earlier floor holding monsters (verified, or itself filled from an earlier floor or
   //    another chain — a copy of a LATER floor is not "earlier data", its successors go to the source).
   let j=i-1;while(j>=0&&!(verified[j]||['earlier-floor','level-band'].includes(rule[j])))j--;
   if(j>=0){rule[i]='earlier-floor';assert.deepEqual([spec.rule,spec.from],['earlier-floor',def.floors[j]],`${def.name} floor ${i+1}`);return;}
   // 2. otherwise the nearest floor of the chain that has verified monsters.
   const has=def.floors.map((s,k)=>k).filter(k=>verified[k]).sort((x,y)=>Math.abs(x-i)-Math.abs(y-i));
   if(has.length){rule[i]='nearest-floor';assert.deepEqual([spec.rule,spec.from],['nearest-floor',def.floors[has[0]]],`${def.name} floor ${i+1}`);return;}
   // 3. no data in the chain: a verified scene whose level band holds levelMin.
   rule[i]='level-band';assert.equal(spec.rule,'level-band');assert.ok(!def.floors.includes(spec.from));
   const [lo,hi]=(world.get(spec.from)?.info?.level||'').match(/\d+/g).map(Number);
   assert.ok(def.levelMin>=lo&&def.levelMin<=hi,`${spec.from} band ${lo}-${hi} holds levelMin ${def.levelMin}`);
   assert.ok(spawnsOf(spec.from).length>0);
  });
 }
});

test('borrowed monsters keep the source floor\'s names, models and mix',()=>{
 const inst=factory();
 for(const def of [doanh,mecung,cangjing])for(const scene of EMPTY[def.id]){
  const from=def.floorMonsters[scene].from,src=inst.spawns(from)||spawnsOf(from),rows=inst.spawns(scene);
  const a=mixOf(rows),b=mixOf(src);
  assert.deepEqual([...a.keys()].sort(),[...b.keys()].sort(),`${scene} copies the types of ${from}`);
  // Same counts where the floors are the same size; a uniform mix stays uniform when scaled.
  const ratio=[...a.keys()].map(k=>a.get(k)/b.get(k));
  assert.ok(ratio.every(x=>x===ratio[0]),`${scene} keeps the proportions of ${from}`);
  if(def.id!==115)assert.ok(ratio[0]===1,`${scene} same-size floor keeps the counts`);
 }
 // The Doanh Trại bosses come along: 20061 copies 20110's single Thập Phu Vệ Sĩ.
 assert.deepEqual([...mixOf(inst.spawns(20061))],[['7307|Thập Phu Vệ Sĩ|10011',1]]);
});

test('the difficulty ramp raises level and HP per floor walked from an earlier source, and is off at ramp 0',()=>{
 const base=new Map(spawnsOf(20010).map(r=>[r.cfgId,r]));
 const at=(inst,scene)=>inst.spawns(scene);
 const on=factory(),off=factory({...catalog,borrowRamp:0});
 const ramp=catalog.borrowRamp;assert.ok(ramp.levelsPerFloor>0&&ramp.hpPerFloor>0,'ramp on by default');
 cangjing.floors.forEach((scene,i)=>{
  for(const r of at(on,scene)){
   const b=base.get(r.cfgId);
   assert.equal(r.rampSteps,i);assert.equal(r.level,b.level+ramp.levelsPerFloor*i,`${scene} level`);
   assert.equal(r.maxHp,Math.round(b.maxHp*(1+ramp.hpPerFloor*i)),`${scene} hp`);
   assert.equal(r.exp,monstersModule.rewards({cfgId:r.cfgId,level:r.level}).exp,'EXP follows the ramped level');
  }
  for(const r of at(off,scene)){const b=base.get(r.cfgId);assert.equal(r.level,b.level);assert.equal(r.maxHp,b.maxHp);assert.equal(r.rampSteps,0);}
 });
 // Floor 1 borrows from another chain: no ramp. Floors 2-10 climb one step per floor.
 const lv=s=>Math.max(...at(on,s).map(r=>r.level)),hp=s=>Math.max(...at(on,s).map(r=>r.maxHp));
 for(let i=1;i<cangjing.floors.length;i++){assert.ok(lv(cangjing.floors[i])>lv(cangjing.floors[i-1]));assert.ok(hp(cangjing.floors[i])>hp(cangjing.floors[i-1]));}
 // Mê Cung: floors 1-14 copy the LATER floor 15 unramped; floor 16 is one floor past it. A source
 // without a captured grade (level 0) keeps level 0: only its HP ramps.
 const rat=spawnsOf(20190)[0];
 for(const r of at(on,20033)){assert.equal(r.maxHp,rat.maxHp);assert.equal(r.level,rat.level);}
 for(const r of at(on,20191)){assert.equal(r.maxHp,Math.round(rat.maxHp*(1+ramp.hpPerFloor)));assert.equal(r.level,0);}
 // Doanh Trại floor 3 (20061) is one floor past floor 2 (20110).
 assert.equal(at(on,20061)[0].maxHp,Math.round(spawnsOf(20110)[0].maxHp*(1+ramp.hpPerFloor)));
 assert.equal(at(off,20061)[0].maxHp,spawnsOf(20110)[0].maxHp);
 // A per-dungeon "ramp": 0 wins over the shared ramp; maxFloors caps it; countPerFloor adds monsters.
 const perDungeon=factory({...catalog,dungeons:catalog.dungeons.map(d=>d.id===115?{...d,ramp:0}:d)});
 assert.equal(lv(cangjing.floors[9]),Math.max(...at(perDungeon,cangjing.floors[9]).map(r=>r.level))+ramp.levelsPerFloor*9);
 assert.equal(at(perDungeon,20061)[0].maxHp,at(on,20061)[0].maxHp,'other dungeons keep the shared ramp');
 const capped=factory({...catalog,borrowRamp:{...ramp,maxFloors:3}});
 for(const r of at(capped,cangjing.floors[9]))assert.equal(r.level,base.get(r.cfgId).level+ramp.levelsPerFloor*3);
 const more=factory({...catalog,borrowRamp:{...ramp,countPerFloor:1}});
 assert.equal(at(more,cangjing.floors[1]).length,at(on,cangjing.floors[1]).length+6,'one more of each of the 6 types');
});

test('borrowed monsters stand only on walkable, reachable ground of their own floor, clear of portals and the gate',()=>{
 const inst=factory();
 const near=(a,b,n)=>Math.max(Math.abs(a.x-b.x),Math.abs(a.y-b.y))<=n;
 for(const def of [doanh,mecung,cangjing])EMPTY[def.id].forEach(scene=>{
  const grid=collision.maps.get(scene),s=scenes.get(scene),i=def.floors.indexOf(scene),next=nextPort(def,i),rows=inst.spawns(scene);
  const anchors=[...(s.trans||[]),...(s.npcs||[]),...(next?[next]:[])];
  // Reachable: flood the floor from its exit portal's nearest walkable tile.
  const exit=s.trans.find(tr=>tr.target===20002);let start=null;
  for(let r=0;r<=30&&!start;r++)for(let dx=-r;dx<=r&&!start;dx++)for(let dy=-r;dy<=r;dy++)if(!grid.solid(exit.x+dx,exit.y+dy)){start={x:exit.x+dx,y:exit.y+dy};break;}
  const seen=new Set([start.y*grid.w+start.x]),queue=[start];
  for(let k=0;k<queue.length;k++){const p=queue[k];for(const [dx,dy] of [[0,1],[1,0],[0,-1],[-1,0]]){const x=p.x+dx,y=p.y+dy;if(!seen.has(y*grid.w+x)&&grid.canStep(p.x,p.y,x,y)){seen.add(y*grid.w+x);queue.push({x,y});}}}
  for(const r of rows){
   assert.equal(grid.solid(r.x,r.y),false,`${scene} (${r.x},${r.y}) walkable`);
   assert.ok(seen.has(r.y*grid.w+r.x),`${scene} (${r.x},${r.y}) reachable from the entrance`);
   assert.ok(!anchors.some(a=>near(r,a,4)),`${scene} (${r.x},${r.y}) clear of portals, NPCs and the next gate`);
   assert.ok(r.x>2&&r.y>2&&r.x<grid.w-3&&r.y<grid.h-3);
  }
  for(const a of rows)for(const b of rows)if(a!==b)assert.ok(!near(a,b,2),`${scene} monsters spaced apart`);
  assert.equal(new Set(rows.map(r=>r.id)).size,rows.length,'unique ids');
 });
});

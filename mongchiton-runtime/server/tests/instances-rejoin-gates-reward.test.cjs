// Pure factory tests for instances.cjs: clear-reward refresh, rejoining a copy after a reconnect or a
// town revive, and every next-floor gate of a floor being announced and usable.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {Writer}=require('../src/network/codec.cjs');
const {loadScenes}=require('../src/world/scene-layers.cjs');
const ROOT=path.resolve(__dirname,'../..');
const sceneLayer=path.join(ROOT,'resolved-data/scene-29ee050459b0');
const {scenes}=loadScenes(path.join(ROOT,'resolved-data/scene'),fs.existsSync(sceneLayer)?[sceneLayer]:[]);
const catalog=require('../data/instances.json');
const factory=require('../src/gameplay/instances.cjs');
const body=fn=>{const w=new Writer();fn(w);return w.bytes();};
const npcRow=scenes.get(catalog.npc.scene).npcs.find(n=>n.id===catalog.npc.id);
const boss=catalog.dungeons.find(d=>d.id===101),doanh=catalog.dungeons.find(d=>d.id===113),mecung=catalog.dungeons.find(d=>d.id===114);

function setup({team=()=>null,reward=()=>0,refresh=()=>{}}={}){
 const packets=[],clients=new Set();let clock=new Date(2026,11,4,10,0,0).getTime();
 const send=(ws,id,fn)=>{const w=new Writer();fn(w);packets.push({ws,id,b:w.bytes()});};
 // One live monster per floor copy; killing it clears the floor.
 const actors=()=>new Map([[1,{cfgId:1}]]);
 const inst=factory({send,clients,save:()=>{},world:{remove(){}},scenes,collision:null,team,actors,reward,refresh,now:()=>clock});
 let next=300001;
 const socket=role=>{const ws={readyState:1,ready:true,role};clients.add(ws);return ws;};
 const player=name=>socket({id:next++,name,level:100,scene:catalog.npc.scene,x:npcRow.x,y:npcRow.y});
 // The client loads the scene and sends C2 after every S102.
 const settle=()=>{clock+=300;for(const ws of clients)if(!ws.ready&&ws.readyState===1)ws.ready=true;for(const ws of clients)inst.tick(ws);};
 const enter=(ws,def)=>{inst.handle(ws,651,body(w=>w.i32(catalog.npc.id).i32(def.floors[0]).u8(1).u8(0)));settle();};
 const clearFloor=ws=>{inst.killed({dungeon:ws.place.key,cfgId:1,entity:{}});settle();};
 const of=(ws,id)=>packets.filter(p=>p.ws===ws&&p.id===id);
 const drop=ws=>{ws.readyState=3;clients.delete(ws);};
 return {inst,packets,clients,socket,player,settle,enter,clearFloor,of,last:(ws,id)=>of(ws,id).at(-1),drop,
  advance:ms=>{clock+=ms;}};
}
function readPorts(b){
 let o=4;const n=b[o++],list=[];
 for(let k=0;k<n;k++){const id=b.readInt32BE(o),x=b.readInt16BE(o+4),y=b.readInt16BE(o+6);o+=8;const len=b.readUInt16BE(o);o+=2+len;list.push({id,x,y,flags:b[o++]});}
 return list;
}

test('the clear reward refreshes each member\'s sheet with the level-up count',()=>{
 const calls=[];
 const h=setup({reward:r=>{r.exp=(r.exp||0)+boss.reward.exp;return 1;},refresh:(ws,levels)=>calls.push({ws,levels,exp:ws.role.exp})});
 const a=h.player('A');h.enter(a,boss);
 assert.equal(a.role.scene,20198);
 h.clearFloor(a);
 assert.equal(h.inst.runs.get(a.place.run).done,true);
 assert.equal(calls.length,1);assert.equal(calls[0].ws,a);assert.equal(calls[0].levels,1);
 assert.equal(calls[0].exp,boss.reward.exp,'refresh runs after the reward is applied');
});

test('a solo player who reconnects walks back into the same copy without spending another entry',()=>{
 const h=setup();
 const a=h.player('A');h.enter(a,doanh);
 const run=h.inst.runs.get(a.place.run);h.clearFloor(a);
 a.role.x=doanh.nexts[0][0];a.role.y=doanh.nexts[0][1];
 h.inst.handle(a,654,body(w=>w.i16(a.role.x).i16(a.role.y)));h.settle();
 assert.equal(a.place.floor,1);
 assert.equal(a.role.instanceDaily.counts[doanh.id],1);
 // The socket drops; the copy is held open while the role logs in again.
 h.drop(a);h.inst.sweep();
 assert.equal(h.inst.runs.has(run.id),true);
 h.inst.login(a.role);assert.equal(a.role.scene,catalog.npc.scene);
 const a2=h.socket(a.role);h.inst.sweep();
 assert.equal(h.inst.runs.has(run.id),true,'still open inside the grace period');
 a2.role.x=npcRow.x;a2.role.y=npcRow.y;
 h.enter(a2,doanh);
 assert.equal(a2.place?.run,run.id,'back in the same copy');
 assert.equal(a2.place.floor,1,'on the furthest floor reached');
 assert.equal(a2.role.instanceDaily.counts[doanh.id],1,'no second entry charged');
});

test('a teammate back from a town revive rejoins the team copy; without one the copy closes after the grace',()=>{
 let t=null;
 const h=setup({team:ws=>t&&t.members.includes(ws.role.id)?t:null});
 const a=h.player('A'),b=h.player('B');
 t={id:7,leader:a.role.id,members:[a.role.id,b.role.id]};
 b.role.scene=20001;                                            // elsewhere: A starts alone for the team
 h.enter(a,doanh);b.role.scene=catalog.npc.scene;
 const run=h.inst.runs.get(a.place.run);
 h.enter(b,doanh);
 assert.equal(b.place.run,run.id);assert.equal(b.role.instanceDaily.counts[doanh.id],1);
 // B dies and revives in town: the sweep drops B out of the copy.
 b.role.scene=catalog.npc.scene;b.role.x=npcRow.x;b.role.y=npcRow.y;h.inst.sweep();
 assert.equal(b.place,null);assert.equal(b.role.dungeon,undefined);
 h.enter(b,doanh);
 assert.equal(b.place?.run,run.id,'rejoined the running copy');
 assert.equal(b.role.instanceDaily.counts[doanh.id],1,'no second entry charged');
 assert.equal(h.of(b,674).length,0,'no refusal');

 // Solo: the copy waits rejoinGraceSecs for a dropped player, then closes, and the day's entry is gone.
 const c=h.player('C');h.enter(c,doanh);const solo=h.inst.runs.get(c.place.run);
 h.drop(c);h.inst.login(c.role);h.inst.sweep();
 h.advance(catalog.rejoinGraceSecs*1000);h.inst.sweep();
 assert.equal(h.inst.runs.has(solo.id),false);
 const c2=h.socket(c.role);h.enter(c2,doanh);
 assert.match(h.last(c2,674).b.toString(),/hết lượt/);
});

test('Mê Cung announces both next-floor gates and either one ports once the floor is clear',()=>{
 const h=setup();
 const a=h.player('A');h.enter(a,mecung);
 const gates=readPorts(h.last(a,678).b);
 assert.deepEqual(gates.map(g=>[g.x,g.y,g.flags]),[[40,26,0],[116,28,0]]);
 assert.equal(new Set(gates.map(g=>g.id)).size,2,'distinct port ids');
 const step=(x,y)=>{a.role.x=x;a.role.y=y;h.packets.length=0;h.inst.handle(a,10051,body(w=>w.i16(x).i16(y)));h.settle();};
 step(116,28);
 assert.equal(a.place.floor,0);assert.match(h.last(a,112).b.toString(),/Cổng chưa mở/);
 h.clearFloor(a);
 assert.deepEqual(readPorts(h.last(a,678).b).map(g=>g.flags),[1,1]);
 step(116,28);
 assert.equal(a.place.floor,1);assert.equal(a.role.scene,mecung.floors[1]);
 // A chain whose floor has a single gate still announces just that one.
 const b=h.player('B');h.enter(b,doanh);
 assert.deepEqual(readPorts(h.last(b,678).b).map(g=>[g.x,g.y]),[doanh.nexts[0]]);
});

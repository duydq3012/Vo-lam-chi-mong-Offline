const {test}=require('node:test'),assert=require('node:assert/strict');
const create=require('../src/gameplay/tasks.cjs'),{Writer}=require('../src/network/codec.cjs');
const npc={id:7,name:'NPC',sceneId:1,sceneName:'Map',x:10,y:10},base={id:100,type:1,name:'Fixture',level:5,canAbandon:true,acceptNpc:npc,endNpc:npc,objectives:[{kind:1,id:90,need:2,sceneId:1}],rewards:[],exp:50,copper:10};
const action=(npc,id)=>new Writer().i32(npc).i32(id).bytes();
function setup(definitions=[base]){const packets=[],ws={ready:true,role:{level:5,party:1,scene:1,x:10,y:10,copper:0}},t=create({definitions,send:(ws,id,fn)=>{const w=new Writer();fn(w);packets.push({id,b:w.bytes()})},save:()=>{},scenes:new Map([[1,{npcs:[npc]}]]),reward:(r,e,c)=>{r.exp=(r.exp||0)+e;r.copper+=c},onChange:()=>{},inventory:{grant:()=>false,snapshot:()=>{}}});return {t,ws,packets};}
test('tasks enforce level, range, sequence and objective map, reward exactly once and persist',()=>{
 const {t,ws}=setup([base,{...base,id:101,premise:100}]);
 t.login(ws);assert.equal(ws.role.tasks.active[100],undefined);
 ws.role.level=1;t.handle(ws,302,action(7,100));assert.equal(ws.role.tasks.active[100],undefined);
 ws.role.level=5;ws.role.x=100;t.handle(ws,302,action(7,100));assert.equal(ws.role.tasks.active[100],undefined);
 ws.role.x=10;t.handle(ws,302,action(7,101));assert.equal(ws.role.tasks.active[101],undefined);
 t.handle(ws,302,action(7,100));assert.ok(ws.role.tasks.active[100]);
 t.event(ws,1,90,2);assert.equal(ws.role.tasks.active[100].counts[0],0);
 t.event(ws,1,90,1);t.handle(ws,304,action(7,100));assert.equal(ws.role.copper,0);
 t.event(ws,1,90,1);t.handle(ws,304,action(7,100));assert.equal(ws.role.copper,10);assert.equal(ws.role.exp,50);
 t.handle(ws,304,action(7,100));assert.equal(ws.role.copper,10);
 t.handle(ws,302,action(7,101));assert.ok(ws.role.tasks.active[101]);
 const copy=JSON.parse(JSON.stringify(ws.role));assert.ok(copy.tasks.completed[100]);assert.ok(copy.tasks.active[101]);
 t.handle(ws,305,new Writer().i32(101).bytes());assert.equal(ws.role.tasks.active[101],undefined);
 assert.throws(()=>t.handle(ws,302,Buffer.alloc(0)),/length/);
});
test('task reward failure leaves turn-in items and task untouched',()=>{
 const {t,ws}=setup([{...base,objectives:[{kind:3,id:22,need:2}],rewards:[{id:33,count:1}]}]);
 ws.role.inventory={pages:1,slots:[{id:22,slot:100,count:2}]};t.handle(ws,302,action(7,100));t.handle(ws,304,action(7,100));
 assert.equal(ws.role.inventory.slots[0].count,2);assert.equal(ws.role.copper,0);assert.ok(ws.role.tasks.active[100]);
});
test('talk objective and mount objective read actual owned state',()=>{
 const {t,ws}=setup([{...base,objectives:[{kind:2,id:7,need:1},{kind:8,id:12111,need:1}]}]);
 t.handle(ws,302,action(7,100));t.handle(ws,303,action(7,100));assert.equal(ws.role.tasks.active[100].counts[0],1);
 t.handle(ws,304,action(7,100));assert.equal(ws.role.copper,0);
 ws.role.mounts={list:[{id:1,horseId:12111}]};t.handle(ws,304,action(7,100));assert.equal(ws.role.copper,10);
});

// Readers mirror the client's parsers in chunk-2VQ6R7QO (ce = TaskInfo, ae = TaskUpdate, pe = Menu, ie = Result).
function reader(b){let o=0;const r={bad:false,get left(){return b.length-o;}};
 const num=(m,n)=>()=>{if(o+n>b.length){r.bad=true;return 0;}const v=b[m](o);o+=n;return v;};
 Object.assign(r,{u8:num('readUInt8',1),u16:num('readUInt16BE',2),i16:num('readInt16BE',2),i32:num('readInt32BE',4),f64:num('readDoubleBE',8),str(){const n=r.u16();const s=b.toString('utf8',o,o+n);o+=n;return s;}});return r;}
const npcOf=r=>({id:r.i32(),name:r.str(),sceneId:r.i32(),sceneName:r.str(),x:r.i16(),y:r.i16()});
function parseInfo(b){const r=reader(b),d={id:r.i32(),type:r.u8(),name:r.str(),level:r.u16(),upLevel:r.u16(),endLevel:r.u16(),canAbandon:(r.u8()&1)!==0,premise:r.i32(),acceptNpc:npcOf(r),endNpc:npcOf(r),exp:r.f64(),copper:r.f64(),rewards:[],objectives:[],dialogs:[]};
 for(let n=r.u8();n>0;n--)d.rewards.push({id:r.i32(),count:r.i32(),party:r.u8(),name:r.str(),icon:r.i32()});
 for(let n=r.u8();n>0;n--)d.objectives.push({kind:r.u8(),id:r.i32(),need:r.i32(),name:r.str(),sceneId:r.i32(),sceneName:r.str(),x:r.i16(),y:r.i16()});
 for(const k of ['publishDes','unEndDes','endDes','targetDes'])d[k]=r.str();
 for(let n=r.u8();n>0;n--){const g={type:r.u8(),npcId:r.i32(),pages:[]};for(let m=r.u8();m>0;m--)g.pages.push({speakerId:r.i32(),speakerName:r.str(),speakerIcon:r.i32(),text:r.str(),reply:r.str()});d.dialogs.push(g);}
 assert.equal(r.bad,false);assert.equal(r.left,0);return d;}
function parseUpdate(b){const r=reader(b),u={id:r.i32(),state:r.u8(),counts:[]};for(let n=r.u8();n>0;n--)u.counts.push(r.i32());assert.equal(r.left,0);return u;}
function parseMenu(b){const r=reader(b),m={npcId:r.i32(),bigIcon:r.i32(),shopType:r.i32(),funcs:[],tasks:[],trans:[]};
 for(let n=r.u8();n>0;n--)m.funcs.push({id:r.i32(),name:r.str(),kind:r.u8()});for(let n=r.u8();n>0;n--)m.tasks.push({id:r.i32(),state:r.u8()});
 assert.equal(r.u8(),0);m.face=r.u8()===1;m.shopNeed=r.u8()===1;assert.equal(r.left,0);return m;}
const parseResult=b=>{const r=reader(b);return {act:r.u8(),taskId:r.i32(),ok:r.u8()===1,npcId:r.i32()};};
const last=(packets,id)=>packets.filter(p=>p.id===id).at(-1);
const talk=npc=>new Writer().i32(npc).bytes();

test('the shipped catalog passes validation and every definition round-trips through the client TaskInfo parser',()=>{
 const defs=require('../data/tasks.json');create.validate(defs);
 for(const d of defs){const w=new Writer();create.writeInfo(w,d);const p=parseInfo(w.bytes());
  assert.equal(p.id,d.id);assert.equal(p.name,d.name);assert.deepEqual(p.objectives.map(v=>v.kind),d.objectives.map(v=>v.kind));
  assert.deepEqual(p.dialogs.map(v=>v.pages.length),(d.dialogs||[]).map(v=>v.pages.length));}
});
test('validation rejects kinds the client does not know, unknown premises and bad dialog types',()=>{
 assert.throws(()=>create.validate([{...base,objectives:[{kind:4,id:1,need:1}]}]),/kind 4/);
 assert.throws(()=>create.validate([{...base,premise:999}]),/premise 999/);
 assert.throws(()=>create.validate([base,{...base}]),/duplicate/);
 assert.throws(()=>create.validate([{...base,dialogs:[{type:5,npcId:7,pages:[]}]}]),/dialog type 5/);
 assert.doesNotThrow(()=>create.validate([{...base,objectives:[1,2,3,8,9,51,52,53].map(kind=>({kind,id:1,need:1}))}]));
});
test('Tỉnh Mộng plays as the client expects: talk state, act 2 chain, hand-in dialog, act 3 and removal',()=>{
 const [d]=require('../data/tasks.json').filter(v=>v.id===4010),k=d.acceptNpc;
 const packets=[],npcs=[{id:k.id,x:k.x,y:k.y,icon:2145}],ws={ready:true,role:{level:1,party:1,scene:k.sceneId,x:k.x,y:k.y,copper:0}};
 const t=create({definitions:[d],send:(ws,id,fn)=>{const w=new Writer();fn(w);packets.push({id,b:w.bytes()})},save:()=>{},scenes:new Map([[k.sceneId,{npcs}]]),reward:(r,e,c)=>{r.exp=(r.exp||0)+e;r.copper+=c},onChange:()=>{},inventory:{grant:()=>true,snapshot:()=>{}}});
 t.login(ws);assert.equal(parseUpdate(last(packets,322).b).state,0);
 t.handle(ws,300,talk(k.id));assert.deepEqual(parseMenu(last(packets,320).b).tasks,[{id:4010,state:0}]);
 t.handle(ws,302,action(k.id,4010));assert.deepEqual(parseResult(last(packets,324).b),{act:1,taskId:4010,ok:true,npcId:k.id});
 // The kind-2 objective names the same NPC, so the menu offers the talk row (dialog type 3) first.
 t.handle(ws,300,talk(k.id));assert.deepEqual(parseMenu(last(packets,320).b).tasks,[{id:4010,state:3}]);
 t.handle(ws,303,action(k.id,4010));assert.deepEqual(parseResult(last(packets,324).b),{act:2,taskId:4010,ok:true,npcId:k.id});
 t.handle(ws,300,talk(k.id));assert.deepEqual(parseMenu(last(packets,320).b).tasks,[{id:4010,state:2}]);
 t.handle(ws,304,action(k.id,4010));assert.deepEqual(parseResult(last(packets,324).b),{act:3,taskId:4010,ok:true,npcId:k.id});
 assert.ok(packets.some(p=>p.id===322&&parseUpdate(p.b).state===3));assert.equal(ws.role.exp,d.exp);
 t.handle(ws,304,action(k.id,4010));assert.equal(parseResult(last(packets,324).b).ok,false);assert.equal(ws.role.exp,d.exp);
});
test('accept and hand-in level gates follow the client: level..upLevel to accept, endLevel to hand in',()=>{
 const {t,ws,packets}=setup([{...base,level:5,upLevel:6,endLevel:8,objectives:[]}]);
 ws.role.level=7;t.handle(ws,302,action(7,100));assert.equal(ws.role.tasks.active[100],undefined);
 ws.role.level=6;t.handle(ws,302,action(7,100));assert.ok(ws.role.tasks.active[100]);
 t.handle(ws,304,action(7,100));assert.ok(ws.role.tasks.active[100]);assert.match(last(packets,112).b.toString(),/cấp 8/);
 t.handle(ws,300,talk(7));assert.deepEqual(parseMenu(last(packets,320).b).tasks,[{id:100,state:1}]);
 ws.role.level=8;t.refresh(ws);assert.equal(parseUpdate(last(packets,322).b).state,2);
 t.handle(ws,304,action(7,100));assert.equal(ws.role.copper,10);
});
test('premise chains: completing a quest offers the follow-up at the same NPC as acceptable',()=>{
 const {t,ws,packets}=setup([{...base,objectives:[]},{...base,id:101,premise:100,objectives:[]},{...base,id:102,premise:101,objectives:[]}]);
 t.login(ws);assert.deepEqual(packets.filter(p=>p.id===321).map(p=>parseInfo(p.b).id),[100]);
 t.handle(ws,302,action(7,100));t.handle(ws,304,action(7,100));
 t.handle(ws,300,talk(7));assert.deepEqual(parseMenu(last(packets,320).b).tasks,[{id:101,state:0}]);
 assert.equal(parseInfo(packets.filter(p=>p.id===321).at(-1).b).premise,100);
 t.handle(ws,302,action(7,102));assert.equal(ws.role.tasks.active[102],undefined);
});
test('abandon answers act 4 and removes the quest with update state 4',()=>{
 const {t,ws,packets}=setup();t.handle(ws,302,action(7,100));t.handle(ws,305,new Writer().i32(100).bytes());
 assert.deepEqual(parseResult(last(packets,324).b),{act:4,taskId:100,ok:true,npcId:0});
 assert.ok(packets.some(p=>p.id===322&&parseUpdate(p.b).id===100&&parseUpdate(p.b).state===4));
 const locked=setup([{...base,canAbandon:false}]);locked.t.handle(locked.ws,302,action(7,100));locked.t.handle(locked.ws,305,new Writer().i32(100).bytes());
 assert.ok(locked.ws.role.tasks.active[100]);assert.equal(parseResult(last(locked.packets,324).b).ok,false);
});
test('kill, drop-collect, buy, reach and generic objectives progress and report counts',()=>{
 const objectives=[{kind:1,id:90,need:2},{kind:3,id:22,need:2,drop:{monsters:[90],chance:0.5}},{kind:9,id:23,need:1,name:'5#23#Bình'},{kind:52,id:1,need:1,reach:{sceneId:1,x:40,y:40,radius:2}},{kind:53,id:77,need:1}];
 const packets=[],role={level:5,party:1,scene:1,x:10,y:10,copper:0,inventory:{pages:1,slots:[]}},ws={ready:true,role};let roll=0.9;
 const grant=(r,id,n)=>{r.inventory.slots.push({slot:100+r.inventory.slots.length,id,count:n});return true;};
 const t=create({definitions:[{...base,objectives}],random:()=>roll,send:(ws,id,fn)=>{const w=new Writer();fn(w);packets.push({id,b:w.bytes()})},save:()=>{},scenes:new Map([[1,{npcs:[npc]}]]),reward:(r,e,c)=>{r.copper+=c},onChange:()=>{},inventory:{grant,snapshot:()=>{}}});
 t.handle(ws,302,action(7,100));
 t.event(ws,1,90,1);assert.deepEqual(parseUpdate(last(packets,322).b).counts,[1,0,0,0,0]);
 roll=0.1;t.event(ws,1,90,1);t.event(ws,1,90,1);t.event(ws,1,90,1);assert.deepEqual(parseUpdate(last(packets,322).b).counts,[2,2,0,0,0]);
 grant(role,23,1);role.x=41;role.y=39;t.refresh(ws);assert.deepEqual(parseUpdate(last(packets,322).b).counts,[2,2,1,1,0]);
 role.x=10;role.y=10;t.handle(ws,304,action(7,100));assert.ok(role.tasks.active[100]);
 t.event(ws,53,77,1);assert.equal(parseUpdate(last(packets,322).b).state,2);
 t.handle(ws,304,action(7,100));assert.equal(role.copper,10);
 // Collected quest items are taken, bought ones stay.
 assert.deepEqual(role.inventory.slots.map(it=>it.id),[23]);
});
test('daily quests reopen after local midnight; one-off quests never do',()=>{
 let clock=new Date(2026,0,1,12).getTime();
 const packets=[],ws={ready:true,role:{level:5,party:1,scene:1,x:10,y:10,copper:0}};
 const t=create({now:()=>clock,definitions:[{...base,objectives:[],repeat:'daily'},{...base,id:101,objectives:[]}],send:(ws,id,fn)=>{const w=new Writer();fn(w);packets.push({id,b:w.bytes()})},save:()=>{},scenes:new Map([[1,{npcs:[npc]}]]),reward:(r,e,c)=>{r.copper+=c},onChange:()=>{},inventory:{grant:()=>true,snapshot:()=>{}}});
 for(const id of [100,101]){t.handle(ws,302,action(7,id));t.handle(ws,304,action(7,id));}
 assert.equal(ws.role.copper,20);t.handle(ws,302,action(7,100));assert.equal(ws.role.tasks.active[100],undefined);
 clock+=24*3600e3;t.handle(ws,302,action(7,100));t.handle(ws,304,action(7,100));t.handle(ws,302,action(7,101));
 assert.equal(ws.role.copper,30);assert.equal(ws.role.tasks.active[101],undefined);
});
test('sync drops quests the client still shows after an admin clear',()=>{
 const {t,ws,packets}=setup([{...base,level:1}]);t.login(ws);t.handle(ws,302,action(7,100));
 ws.role.tasks={active:{},completed:{100:1}};packets.length=0;t.sync(ws);
 assert.deepEqual(packets.filter(p=>p.id===322).map(p=>parseUpdate(p.b)),[{id:100,state:3,counts:[0]}]);
});
test('a merchant with quest rows keeps its shop row and shopType, so a buy quest can be finished there',()=>{
 const shopNpc={...npc,id:8,type:3,nickname:'Thuốc',icon:3},buy={...base,id:120,acceptNpc:shopNpc,endNpc:shopNpc,objectives:[{kind:3,id:2014,need:1}]};
 const packets=[],ws={ready:true,role:{level:5,party:1,scene:1,x:10,y:10,copper:0}};
 const t=create({definitions:[buy],send:(ws,id,fn)=>{const w=new Writer();fn(w);packets.push({id,b:w.bytes()})},save:()=>{},scenes:new Map([[1,{npcs:[shopNpc]}]]),reward:()=>{},onChange:()=>{},inventory:{grant:()=>true,snapshot:()=>{}}});
 // Quest offered at the merchant: the menu carries both the quest row and the shop row (type 4 = Thuốc).
 assert.equal(t.handle(ws,300,talk(8)),true);
 let m=parseMenu(last(packets,320).b);
 assert.equal(m.shopType,4);assert.deepEqual(m.funcs[0],{id:1,name:'Mua bán vật phẩm',kind:1});assert.deepEqual(m.tasks,[{id:120,state:0}]);
 // Quest active ("đang làm"): the shop row must still be there.
 t.handle(ws,302,action(8,120));t.handle(ws,300,talk(8));m=parseMenu(last(packets,320).b);
 assert.equal(m.shopType,4);assert.equal(m.funcs[0].name,'Mua bán vật phẩm');assert.deepEqual(m.tasks,[{id:120,state:1}]);
 // No quest rows at all: hand the packet to the shop handler (inventory.cjs) as before.
 ws.role.tasks.active={};ws.role.tasks.completed[120]=Date.now();assert.equal(t.handle(ws,300,talk(8)),false);
});
test('loop quests hand in through the looptask packet 1940; the instant finish and difficulty changes are refused',()=>{
 const loop={...base,type:3,objectives:[]};
 const {t,ws,packets}=setup([loop]);
 const finish=(quick)=>new Writer().i32(7).i32(100).i16(0).i32(0).u8(quick).bytes();
 t.handle(ws,302,action(7,100));assert.ok(ws.role.tasks.active[100]);
 assert.equal(t.handle(ws,1940,finish(1)),true);assert.ok(ws.role.tasks.active[100]);
 assert.deepEqual(parseResult(last(packets,324).b),{act:3,taskId:100,ok:false,npcId:7});
 assert.equal(t.handle(ws,1941,new Writer().i32(100).bytes()),true);assert.ok(ws.role.tasks.active[100]);
 t.handle(ws,1940,finish(0));
 assert.equal(ws.role.tasks.active[100],undefined);assert.ok(ws.role.tasks.completed[100]);assert.equal(ws.role.copper,10);
 assert.deepEqual(parseResult(last(packets,324).b),{act:3,taskId:100,ok:true,npcId:7});
 assert.throws(()=>t.handle(ws,1940,Buffer.alloc(8)),/length/);
});
test('every objective tied to a map has a point, since self-play walks to it (an objective without x/y sends it nowhere)',()=>{
 for(const d of require('../data/tasks.json'))for(const v of d.objectives)
  if(v.sceneId>0)assert.ok(v.x>0&&v.y>0,`${d.id} "${v.name}" has a map but no point`);
});

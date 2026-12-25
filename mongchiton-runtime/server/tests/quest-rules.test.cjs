// Quest rules: hand-in head marks win over accept marks, the NPC range matches the client's dialog,
// dailies reset at Vietnam midnight, empty loop-quest headers are not offered, and nobody but the
// owner can hit a private quest spawn with an area skill.
const {test}=require('node:test'),assert=require('node:assert/strict');
const create=require('../src/gameplay/tasks.cjs'),{Writer}=require('../src/network/codec.cjs');
const {selectTargets,mayHit}=require('../src/combat/targets.cjs');
const npc={id:7,name:'NPC',sceneId:1,sceneName:'Map',x:10,y:10};
const base={id:100,type:1,name:'Fixture',level:5,canAbandon:true,acceptNpc:npc,endNpc:npc,objectives:[{kind:1,id:90,need:1,sceneId:1}],rewards:[],exp:50,copper:10};
const action=(n,id)=>new Writer().i32(n).i32(id).bytes();
function setup(definitions,now=Date.now){
 const packets=[],ws={ready:true,role:{level:5,party:1,scene:1,x:10,y:10,copper:0}};
 const t=create({definitions,now,send:(_,id,fn)=>{const w=new Writer();fn(w);packets.push({id,b:w.bytes()});},save:()=>{},scenes:new Map([[1,{npcs:[npc]}]]),reward:(r,e,c)=>{r.copper+=c;},onChange:()=>{},inventory:{grant:()=>true,snapshot:()=>{}}});
 return {t,ws,packets};
}
const marksOf=packets=>{const b=packets.filter(p=>p.id===323).at(-1).b,out={};for(let i=0,n=b.readUInt16BE(0);i<n;i++)out[b.readInt32BE(2+i*5)]=b[6+i*5];return out;};

test('a ready hand-in keeps its mark when a later quest at the same NPC is acceptable',()=>{
 const {t,ws,packets}=setup([base,{...base,id:200}]);
 t.handle(ws,302,action(7,100));t.event(ws,1,90,1);t.sync(ws);
 assert.equal(marksOf(packets)[7],2);
});

test('accept and hand-in work 9 tiles from the NPC, as far as the client keeps the dialog open',()=>{
 const {t,ws}=setup([base]);
 ws.role.x=20;t.handle(ws,302,action(7,100));assert.equal(ws.role.tasks.active[100],undefined,'10 tiles is too far');
 ws.role.x=19;t.handle(ws,302,action(7,100));assert.ok(ws.role.tasks.active[100]);
 t.event(ws,1,90,1);t.handle(ws,304,action(7,100));assert.equal(ws.role.copper,10);
});

test('a daily quest reopens at Vietnam midnight, not host midnight',()=>{
 let clock=Date.UTC(2026,11,24,16,30);                    // 23:30 Vietnam time, 24 Dec
 const {t,ws}=setup([{...base,objectives:[],repeat:'daily'}],()=>clock);
 t.handle(ws,302,action(7,100));t.handle(ws,304,action(7,100));assert.equal(ws.role.copper,10);
 clock=Date.UTC(2026,11,24,16,59);t.handle(ws,302,action(7,100));assert.equal(ws.role.tasks.active[100],undefined,'same Vietnam day');
 clock=Date.UTC(2026,11,24,17,1);                         // 00:01 Vietnam time, 25 Dec
 t.handle(ws,302,action(7,100));t.handle(ws,304,action(7,100));assert.equal(ws.role.copper,20);
});

test('a quest with no objective and no reward is never offered, and a stale accepted one is cleared',()=>{
 const empty={...base,id:3002,type:3,objectives:[],exp:0,copper:0};
 const {t,ws,packets}=setup([base,empty]);
 ws.role.tasks={active:{3002:{counts:[]}},completed:{}};
 t.login(ws);
 assert.equal(ws.role.tasks.active[3002],undefined);
 assert.ok(!packets.filter(p=>p.id===321).some(p=>p.b.readInt32BE(0)===3002));
 t.handle(ws,302,action(7,3002));assert.equal(ws.role.tasks.active[3002],undefined);
});

test('of the shipped catalog only the empty loop headers 3001 and 3002 are held back',()=>{
 const defs=create.loadCatalog(),{t,ws,packets}=setup(defs);
 // Every premise met and no level cap: each quest that is not itself a premise should be offered.
 const premises=new Set(defs.map(d=>d.premise).filter(Boolean));
 ws.role.level=1000;ws.role.tasks={active:{},completed:Object.fromEntries([...premises].map(id=>[id,1]))};
 t.sync(ws);
 const offered=new Set(packets.filter(p=>p.id===321).map(p=>p.b.readInt32BE(0)));
 const held=defs.filter(d=>!offered.has(d.id)&&!d.upLevel&&!premises.has(d.id)).map(d=>d.id).sort((a,b)=>a-b);
 assert.deepEqual(held,[3001,3002]);
});

test("an area skill skips another player's private quest spawn but hits the owner's",()=>{
 const a={x:10,y:10,scene:1},b={x:10,y:10,scene:1},wsA={role:a,entity:{}};
 const visible={id:1,hp:10,x:11,y:10,entity:{scene:1}};
 const privA={id:1800000000,hp:10,x:10,y:11,questOwner:wsA,entity:{scene:1,private:wsA.entity}};
 const def={mode:0,scope:2,maxTargets:3,range:5};
 assert.deepEqual(selectTargets(b,visible,def,[visible,privA]).map(d=>d.id),[1]);
 assert.deepEqual(selectTargets(a,visible,def,[visible,privA]).map(d=>d.id),[1,1800000000]);
 assert.equal(mayHit(b,privA),false);assert.equal(mayHit(a,privA),true);assert.equal(mayHit(b,visible),true);
});

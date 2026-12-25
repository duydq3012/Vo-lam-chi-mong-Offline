const {test}=require('node:test'),assert=require('node:assert/strict');const {Jump}=require('../src/movement/jump.cjs');const {Grid}=require('../src/map/collision.cjs');
function setup(){let now=1000,locked=false;const callbacks=[],packets=[],moves=[];const bytes=Buffer.alloc(10+50*50);bytes.write('VMAP');bytes[4]=1;bytes.writeUInt16BE(50,6);bytes.writeUInt16BE(50,8);const grid=new Grid(bytes);const ws={ready:true,role:{id:1,scene:1,x:10,y:10,combat:{},known:{58007:{level:1}}}};ws.entity={peer:ws};const jump=new Jump({send:(peer,id,fn)=>packets.push(id),world:{observers:()=>[ws],move:(e,x,y)=>moves.push([x,y])},collision:{maps:new Map([[1,grid]])},stats:()=>({pp:100,hp:1000}),effects:{permits:()=>!locked},save:()=>{},now:()=>now,schedule:fn=>{callbacks.push(fn);return callbacks.length;},cancel:()=>{}});const command=(x,y,kind=1,sx=ws.role.x,sy=ws.role.y)=>{const b=Buffer.alloc(10);b.writeInt16BE(sx);b.writeInt16BE(sy,2);b.writeInt16BE(x,4);b.writeInt16BE(y,6);b[8]=kind;jump.handle(ws,b);};return {jump,ws,command,callbacks,packets,moves,grid,time:n=>now=n,lock:v=>locked=v};}
test('jump consumes exactly 20 PP and commits position only on authoritative landing',()=>{const s=setup();try{s.command(14,10);assert.equal(s.ws.role.combat.pp,80);assert.equal(s.ws.role.x,10);assert.equal(s.jump.flying(s.ws),true);const f=s.jump.flights.get(s.ws);s.time(f.end);s.callbacks[0]();assert.equal(s.ws.role.x,14);assert.deepEqual(s.moves,[[14,10]]);assert.equal(s.jump.flying(s.ws),false);}finally{s.jump.close();}});
test('second jump requires learned passive, consumes PP once, replaces old timer and cannot chain a third',()=>{const s=setup();try{s.command(14,10);s.time(1100);s.command(18,10,2);assert.equal(s.ws.role.combat.pp,60);const f=s.jump.flights.get(s.ws);s.command(19,10,2);assert.equal(s.ws.role.combat.pp,60);s.callbacks[0]();assert.equal(s.ws.role.x,10);s.time(f.end);s.callbacks[1]();assert.equal(s.ws.role.x,18);}finally{s.jump.close();}});
test('root/no-jump, solid destination, forged start, range, missing passive and insufficient PP are refused without charging',()=>{for(const type of ['lock','solid','start','range','second','pp']){const s=setup();try{if(type==='lock')s.lock(true);if(type==='solid')s.grid.cells[10*50+14]=1;if(type==='start')s.grid.cells[10*50+11]=1;if(type==='pp')s.ws.role.combat.pp=19;if(type==='second')delete s.ws.role.known[58007];const before=s.jump.pp(s.ws);s.command(type==='range'?40:14,10,type==='second'?2:1,type==='start'?11:10);assert.equal(s.jump.flying(s.ws),false,type);assert.equal(s.jump.pp(s.ws),before,type);assert.ok(s.packets.includes(823),type);}finally{s.jump.close();}}});
test('second jump accepts the current airborne tile without a camera reset; forged airborne starts remain rejected',()=>{
 const s=setup();try{
  s.command(24,10);const first=s.jump.flights.get(s.ws);s.time(first.start+first.duration/2);
  s.command(28,10,2,17,10);
  assert.equal(s.ws.role.combat.pp,60);assert.equal(s.jump.flights.get(s.ws).second,true);
  assert.equal(s.packets.includes(107),false);assert.equal(s.packets.includes(823),false);
 }finally{s.jump.close();}
 const forged=setup();try{forged.command(24,10);forged.command(28,10,2,35,10);assert.equal(forged.ws.role.combat.pp,80);assert.ok(forged.packets.includes(823));}finally{forged.jump.close();}
});
test('movement sent just before landing is replayed once after flight ends rather than silently lost',()=>{
 const s=setup(),replayed=[];s.ws.emit=(event,b,binary)=>replayed.push({event,id:b.readInt32BE(2),body:b.subarray(6),binary});try{
  s.command(14,10);const f=s.jump.flights.get(s.ws),body=Buffer.from([0,14,0,10,1,0x30,0]);
  assert.equal(s.jump.queueGround(s.ws,10061,body),false,'early flight input is not queued');
  s.time(f.end-100);assert.equal(s.jump.queueGround(s.ws,10061,body),true);
  assert.equal(s.jump.queueGround(s.ws,10051,body),false,'cannot queue portal');
  const forged=Buffer.from(body);forged.writeInt16BE(40);assert.equal(s.jump.queueGround(s.ws,10061,forged),false);
  s.time(f.end);s.callbacks[0]();s.callbacks[0]();
  assert.equal(replayed.length,1);assert.equal(replayed[0].event,'message');assert.equal(replayed[0].id,10061);assert.deepEqual(replayed[0].body,body);assert.equal(replayed[0].binary,true);assert.equal(s.ws.role.x,14);assert.equal(s.jump.flying(s.ws),false);
 }finally{s.jump.close();}
});
test('disconnect cancels queued post-flight movement and stale landing callback',()=>{
 const s=setup(),replayed=[];s.ws.emit=(...args)=>replayed.push(args);s.command(14,10);const f=s.jump.flights.get(s.ws);s.time(f.end-50);s.jump.queueGround(s.ws,10061,Buffer.from([0,14,0,10,1,0x30,0]));s.jump.stop(s.ws);s.time(f.end);s.callbacks[0]();assert.equal(replayed.length,0);assert.equal(s.jump.groundCommands.size,0);assert.equal(s.ws.role.x,10);
});
test('mobile stationary jump has an authoritative flight, consumes stamina, lands in place and cannot chain stationary second jumps',()=>{
 const s=setup();try{s.command(10,10);assert.equal(s.jump.flying(s.ws),true);assert.equal(s.ws.role.combat.pp,80);assert.ok(s.packets.includes(820));assert.equal(s.packets.includes(823),false);const f=s.jump.flights.get(s.ws);assert.equal(f.duration,500);s.command(10,10,2,10,10);assert.equal(s.ws.role.combat.pp,80);s.time(f.end);s.callbacks[0]();assert.equal(s.jump.flying(s.ws),false);assert.equal(s.ws.role.x,10);assert.equal(s.ws.role.y,10);assert.deepEqual(s.moves,[[10,10]]);}finally{s.jump.close();}
});
test('mobile stationary jump still respects insufficient PP, no-jump and solid landing',()=>{
 for(const type of ['lock','pp','solid']){const s=setup();try{if(type==='lock')s.lock(true);if(type==='pp')s.ws.role.combat.pp=19;if(type==='solid')s.grid.cells[10*50+10]=1;const before=s.jump.pp(s.ws);s.command(10,10);assert.equal(s.jump.flying(s.ws),false);assert.equal(s.jump.pp(s.ws),before);assert.ok(s.packets.includes(823));}finally{s.jump.close();}}
});
test('PP refills 1% of max per second (at least 5) on the ground, not in the air, and regen pushes S822',()=>{const s=setup();try{s.ws.role.combat.pp=0;s.jump.pp(s.ws);s.time(6000);assert.equal(s.jump.pp(s.ws),25,'5 s x 5');s.command(14,10);assert.equal(s.ws.role.combat.pp,5);const f=s.jump.flights.get(s.ws);s.time(f.end-1);assert.equal(s.jump.pp(s.ws),5,'no refill while airborne');s.time(f.end);s.callbacks[0]();s.packets.length=0;s.time(f.end+2000);s.jump.regen(s.ws);assert.equal(s.ws.role.combat.pp,15);assert.deepEqual(s.packets,[822]);s.packets.length=0;s.jump.regen(s.ws);assert.deepEqual(s.packets,[],'no push without change');s.time(f.end+100000);assert.equal(s.jump.pp(s.ws),100,'capped at max');}finally{s.jump.close();}});

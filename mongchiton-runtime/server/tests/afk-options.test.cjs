// Trợ Chiến / AFK options the server acts on itself: Đá Mài repair and the Hoa Hồng revive.
const {test,mock}=require('node:test'),assert=require('node:assert/strict');
const {Writer}=require('../src/network/codec.cjs');
const {defaults}=require('../src/gameplay/auto.cjs');
function setup(){
 const packets=[],ws={ready:true,readyState:1,role:{id:100001,name:'AfkTest',party:1,head:10,level:40,sex:0,scene:20001,x:45,y:96,points:[0,0,100,0]}};
 const game=require('../src/gameplay/gameplay.cjs')({send:(_,id,fn)=>{const w=new Writer();fn(w);packets.push({id,b:w.bytes()});},clients:new Set([ws]),save:()=>{},world:{observers:()=>[ws],add(){},remove(){},move(){}}});
 game.init(ws.role);ws.entity={id:ws.role.id,scene:20001,x:45,y:96,peer:ws};
 return {ws,game,packets};
}
test('Đá Mài is used only when ticked and a worn piece is broken',()=>{
 const {ws,game}=setup();
 try{
  const armour={slot:2,id:ws.role.inventory.slots.find(it=>it.slot<100)?.id??10001,count:1,dur:0,durMax:100};
  ws.role.inventory.slots=[armour,{slot:100,id:1018,count:2}];
  ws.role.autoConfig={...defaults()};
  ws.auto={scene:20001,deadline:Date.now()+60000,next:0,x:45,y:96,cursor:0};
  game.auto.tick(ws);assert.equal(ws.role.inventory.slots[1].count,2);assert.equal(armour.dur,0);
  ws.role.autoConfig.isAutoUseDaMoShi=1;ws.auto.next=0;game.auto.tick(ws);
  assert.equal(armour.dur,100);assert.equal(ws.role.inventory.slots.find(it=>it.id===1018).count,1);
  ws.auto.next=0;game.auto.tick(ws);assert.equal(ws.role.inventory.slots.find(it=>it.id===1018).count,1);
 }finally{game.effects.close();}
});
test('Hoa Hồng revive stands an auto-fighting role up in place and resumes auto; off or idle it waits',()=>{
 mock.timers.enable({apis:['setTimeout']});
 const {ws,game}=setup();
 try{
  ws.role.inventory.slots.push({slot:100,id:1201,count:2});
  ws.role.autoConfig={...defaults(),isAutoUseFlower:1};
  ws.auto={scene:20001,deadline:Date.now()+60000,next:0,x:45,y:96,cursor:0};
  game.afkDied(ws,{id:1,name:'Quái'});
  assert.equal(ws.role.combat.hp,0);assert.equal(ws.auto,null);
  mock.timers.tick(3000);
  assert.ok(ws.role.combat.hp>0);assert.equal(ws.role.scene,20001);
  assert.equal(ws.role.inventory.slots.find(it=>it.id===1201).count,1);
  assert.ok(ws.auto,'auto resumed');
  ws.role.autoConfig.isAutoUseFlower=0;
  game.afkDied(ws,{id:1,name:'Quái'});mock.timers.tick(3000);
  assert.equal(ws.role.combat.hp,0);
  game.death.revive(ws,0);ws.role.autoConfig.isAutoUseFlower=1;ws.auto=null;
  game.afkDied(ws,{id:1,name:'Quái'});mock.timers.tick(3000);
  assert.equal(ws.role.combat.hp,0,'not fighting: no auto revive');
 }finally{game.death.stop(ws);game.effects.close();mock.timers.reset();}
});

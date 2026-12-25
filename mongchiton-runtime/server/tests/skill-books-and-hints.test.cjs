const {test}=require('node:test'),assert=require('node:assert/strict');
const {Writer}=require('../src/network/codec.cjs');
const buffs=require('../src/gameplay/item-buffs.cjs');
const hints=require('../src/gameplay/item-use-hints.cjs');
const books=require('../src/gameplay/skill-books.cjs');
const {itemDefinitions}=require('../src/gameplay/inventory.cjs');

function setup(extra={}){
 const packets=[],ws={ready:true,role:{id:100002,name:'BookTest',party:3,head:10,level:10,sex:0,scene:20001,x:45,y:96,points:[0,0,100,0],...extra}};
 const game=require('../src/gameplay/gameplay.cjs')({send:(_,id,fn)=>{const w=new Writer();fn(w);packets.push({id,b:w.bytes()});},clients:new Set([ws]),save:()=>{},world:{observers:()=>[ws]}});
 game.init(ws.role);ws.entity={id:ws.role.id,scene:20001,x:45,y:96,peer:ws};
 const use=(id,count=3)=>{
  let it=ws.role.inventory.slots.find(it=>it.id===id);
  if(!it){it={slot:102+ws.role.inventory.slots.length,id,count};ws.role.inventory.slots.push(it);}
  game.handle(ws,260,new Writer().i32(id).i16(it.slot).i32(1).bytes());return it;
 };
 const notices=()=>packets.filter(p=>p.id===112).map(p=>p.b.toString('utf8',3));
 return {ws,game,packets,use,notices};
}

test('Kinh Nghiem Don x2/x5/x10 give their own factor and the strongest active one wins',()=>{
 const {ws,game,use}=setup();
 try{
  assert.equal(buffs.expMultiplier(ws.role),1);
  assert.equal(use(1101).count,2);assert.equal(buffs.expMultiplier(ws.role),2);
  assert.equal(use(1216).count,2);assert.equal(buffs.expMultiplier(ws.role),5);
  assert.equal(use(1217).count,2);assert.equal(buffs.expMultiplier(ws.role),10);
  // A weaker or equal potion is refused and not consumed while a stronger one runs.
  assert.equal(use(1216).count,2);assert.equal(use(1101).count,2);
  const until=ws.role.combat.effects[1217].until;
  assert.ok(until-Date.now()>3500000&&until-Date.now()<=3600000);
  assert.equal(buffs.expMultiplier(ws.role,until+1),1);
 }finally{game.effects.close();}
});

test('Chan Khi x2 doubles the Be Quan chan khi claim and nothing else changes without it',()=>{
 const {ws,game,use}=setup();
 try{
  assert.equal(buffs.zhenqiMultiplier(ws.role),1);
  assert.equal(use(1102).count,2);assert.equal(buffs.zhenqiMultiplier(ws.role),2);
  assert.equal(use(1102).count,2);
  assert.equal(buffs.expMultiplier(ws.role),1);
  // One hour accrued, with the pill's one-hour window covering all of it.
  const claim=effects=>{
   const r={biguan:{startAt:0},zhenqi:{now:0,max:1e9},level:1,inventory:{slots:[]},combat:{effects}};
   const bg=require('../src/gameplay/biguan.cjs')({send:()=>{},save:()=>{},reward:()=>0,now:()=>3600000});
   bg.handle({ready:true,role:r},744,Buffer.from([1]));return r.zhenqi.now;
  };
  const base=claim({});
  assert.ok(base>0);assert.equal(claim({1102:{until:3600000,duration:3600000}}),base*2);
 }finally{game.effects.close();}
});

test('skill book teaches the skill from the data table once and enforces sect and level',()=>{
 const {ws,game,use,notices,packets}=setup();
 try{
  assert.equal(books.skillOf(51032).name,'Phong Lôi Thiểm Kích');
  // 51032 is a party 3 skill needing level 5; the role is party 3, level 10.
  const it=use(51032);assert.equal(it.count,2);assert.deepEqual(ws.role.known[51032],{level:1,slot:0});
  assert.ok(notices().some(t=>t.includes('Phong Lôi Thiểm Kích')));
  assert.ok(packets.some(p=>p.id===211));
  use(51032);assert.equal(it.count,2);assert.ok(notices().at(-1).includes('đã học'));
  // Other sect's book is refused and kept.
  const other=use(51022);assert.equal(other.count,3);assert.equal(ws.role.known[51022],undefined);assert.equal(notices().at(-1),books.TEXT.party);
  // Common skill with a level requirement above the role's.
  ws.role.level=3;const low=use(53001);assert.equal(low.count,3);assert.equal(notices().at(-1),books.TEXT.level(7));
  ws.role.level=10;use(53001);assert.ok(ws.role.known[53001]);
 }finally{game.effects.close();}
});

test('guild skill books need the guild contribution and Dan Dien books point at their panel',()=>{
 const {ws,game,use,notices}=setup({level:80});
 try{
  const it=use(53019);assert.equal(it.count,3);assert.equal(notices().at(-1),books.TEXT.gong(100));
  const dt=use(58001);assert.equal(dt.count,3);assert.equal(notices().at(-1),books.TEXT.dantian);assert.equal(ws.role.known[58001],undefined);
  assert.equal(books.refusal({party:0,level:80,known:{}},books.skillOf(53019),100),null);
 }finally{game.effects.close();}
});

test('items used inside panels name the panel; unmapped items get the short fallback',()=>{
 const {game,use,notices}=setup();
 try{
  const expect={1001:'Cường hóa',1003:'Tẩy luyện',1021:'Thiên sinh',9354:'Thăng cấp',9356:'Thăng cấp',1010:'Kinh mạch',9105:'Ám khí',2042:'Giáng Long',9408:'Dịch Cân',2031:'Bang hội',1201:'hồi sinh',1007:'Thú cưỡi'};
  for(const [id,word] of Object.entries(expect)){
   const it=use(Number(id));const text=notices().at(-1);
   assert.equal(it.count,3,`item ${id} must not be consumed`);assert.ok(text.includes(word),`${id}: ${text}`);
  }
  const gem=itemDefinitions.find(d=>d.kind===6);assert.ok(gem);use(gem.id);assert.ok(notices().at(-1).includes('Khảm ngọc'));
  assert.equal(hints.hint({id:999999999,kind:1}),hints.FALLBACK);
  assert.ok(!hints.FALLBACK.includes('Vật phẩm gốc'));
  for(const id of [9227,9371]){use(id);assert.ok(notices().at(-1).includes('1000')===false&&notices().at(-1).includes('mảnh'));}
 }finally{game.effects.close();}
});

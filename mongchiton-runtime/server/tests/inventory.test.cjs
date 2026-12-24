const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Writer}=require('../src/network/codec.cjs');
test('inventory conserves stacks, validates use and survives serialization',()=>{
 const packets=[],ws={role:{combat:{hp:100,mp:50}}};let saves=0;
 const inv=require('../src/gameplay/inventory.cjs')({send:(_,id,fn)=>{const w=new Writer();fn(w);packets.push({id,b:w.bytes()});},save:()=>saves++,stats:()=>({hp:1000,mp:500}),mana:()=>ws.role.combat.mp,self:()=>{},sheet:()=>{}});
 const call=(id,fn)=>{const w=new Writer();fn?.(w);return inv.handle(ws,id,w.bytes());};
 inv.login(ws);assert.equal(packets.find(p=>p.id===241).b.readUInt16BE(2),2);
 call(263,w=>w.i16(100).i32(5));assert.equal(ws.role.inventory.slots.length,3);
 call(263,w=>w.i16(100).i32(-5));assert.equal(ws.role.inventory.slots.length,3);
 call(264);assert.equal(ws.role.inventory.slots[0].count,20);
 call(260,w=>w.i32(900002).i16(100).i32(1));assert.equal(ws.role.combat.hp,100);
 call(260,w=>w.i32(900001).i16(100).i32(2));assert.equal(ws.role.combat.hp,700);assert.equal(ws.role.inventory.slots[0].count,18);
 call(260,w=>w.i32(900001).i16(100).i32(2));assert.equal(ws.role.inventory.slots[0].count,18);
 ws.role=JSON.parse(JSON.stringify(ws.role));inv.init(ws.role);assert.equal(ws.role.inventory.slots[0].count,18);
 call(261,w=>w.i16(100).u8(2).i16(110));assert.ok(ws.role.inventory.slots.some(it=>it.slot===110));
 call(262,w=>w.i16(110));assert.equal(ws.role.inventory.slots.length,1);assert.ok(saves>0);
 assert.throws(()=>inv.handle(ws,260,Buffer.alloc(1)),/length/);
});

test('expansion unlocks slots, persists pages and stops at 300 slots',()=>{
 const ws={role:{}},packets=[];let saves=0;
 const inv=require('../src/gameplay/inventory.cjs')({send:(_,id,fn)=>{const w=new Writer();fn(w);packets.push({id,b:w.bytes()});},save:()=>saves++});
 inv.login(ws);
 const costs=packets.find(p=>p.id===1441).b;
 assert.equal(costs[0],9);assert.equal(costs.readInt32BE(6),0);
 const move=()=>new Writer().i16(100).u8(2).i16(130).bytes();
 inv.handle(ws,261,move());assert.equal(ws.role.inventory.slots[0].slot,100);
 assert.throws(()=>inv.handle(ws,265,Buffer.alloc(1)),/length/);
 inv.handle(ws,265,Buffer.alloc(0));assert.equal(ws.role.inventory.pages,2);
 inv.handle(ws,261,move());assert.equal(ws.role.inventory.slots[0].slot,130);
 ws.role=JSON.parse(JSON.stringify(ws.role));inv.init(ws.role);assert.equal(ws.role.inventory.pages,2);
 for(let i=0;i<15;i++)inv.handle(ws,265,Buffer.alloc(0));
 assert.equal(ws.role.inventory.pages,10);assert.equal(saves,10);
 assert.equal(packets.filter(p=>p.id===248).length,9);
});
test('catalog drugs are usable from the bag: restore by drugType with a shared group cooldown, Tu Đơn EXP, never Lệnh Ân Sư',()=>{
 const packets=[],gained=[];let info=0;
 const ws={ready:true,role:{level:10,combat:{hp:100,mp:50,pp:10},inventory:{pages:1,originalCatalogVersion:2,slots:[
  {slot:100,id:30101,count:5},{slot:101,id:30102,count:5},{slot:102,id:30301,count:5},{slot:103,id:2002,count:3},{slot:104,id:2007,count:1},{slot:105,id:2010,count:2}]}}};
 const inv=require('../src/gameplay/inventory.cjs')({send:(_,id,fn)=>{const w=new Writer();fn(w);packets.push({id,b:w.bytes()});},save:()=>{},
  stats:()=>({hp:1000,mp:500,pp:200}),mana:()=>ws.role.combat.mp,self:()=>{},sheet:()=>{},gainExp:(ws,n)=>{gained.push(n);return 0;},info:()=>info++});
 const use=(id,slot,n=1)=>{const w=new Writer();w.i32(id).i16(slot).i32(n);return inv.handle(ws,260,w.bytes());};
 const count=id=>ws.role.inventory.slots.find(s=>s.id===id)?.count||0;
 use(30101,100);assert.equal(ws.role.combat.hp,350,'Quy Đơn restores its drugValue 250');assert.equal(count(30101),4);
 const cd=packets.filter(p=>p.id===245).at(-1).b,n=cd[0],ids=[];for(let i=0;i<n;i++)ids.push(cd.readInt32BE(1+8*i));
 assert.ok(ids.includes(30101)&&ids.includes(30102),'S245 covers the whole sinh lực group');assert.equal(cd.readInt32BE(5),3000);
 use(30102,101);assert.equal(ws.role.combat.hp,350,'same group is on cooldown');assert.equal(count(30102),5);
 use(30301,102);assert.equal(ws.role.combat.pp,60,'Linh Lộ restores thể lực (another group, no cooldown clash)');
 use(2002,103,2);assert.deepEqual(gained,[50000],'2 × Trung Tu Đơn = 50 000 EXP');assert.equal(count(2002),1);
 use(2007,104);assert.equal(count(2007),1,'Lệnh Ân Sư is the mentor item, not a bag EXP pill');assert.deepEqual(gained,[50000]);
 use(2010,105);assert.equal(ws.role.zhenqi.now,1500,'Chân Khí Đơn +500');assert.equal(info,1);
});

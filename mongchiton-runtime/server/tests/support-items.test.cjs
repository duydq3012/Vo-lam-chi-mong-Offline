const {test}=require('node:test'),assert=require('node:assert/strict');
const {Writer}=require('../src/network/codec.cjs'),buffs=require('../src/gameplay/item-buffs.cjs');
function setup(){const ws={ready:true,entity:{},role:{id:1,scene:20001,x:65,y:57,copper:0,combat:{hp:100,mp:100,pp:0}}},packets=[];let moved=0;
const inv=require('../src/gameplay/inventory.cjs')({send:(_,id,fn)=>{const w=new Writer();fn(w);packets.push({id,b:w.bytes()});},save:()=>{},stats:()=>({hp:1000}),self:()=>{},sheet:()=>{},transfer:()=>{moved++;return true;}});inv.init(ws.role);
const use=(id,count=1)=>{let it=ws.role.inventory.slots.find(it=>it.id===id);if(!it){it={slot:100+ws.role.inventory.slots.length,id,count:3};ws.role.inventory.slots.push(it);}inv.handle(ws,260,new Writer().i32(id).i16(it.slot).i32(count).bytes());return it;};
return {ws,inv,use,packets,moved:()=>moved};}
test('original bag charms enforce page ranges; honing repairs only worn damaged gear',()=>{
const {ws,use}=setup();const charm=use(1013);assert.equal(ws.role.inventory.pages,2);assert.equal(charm.count,2);
const high=use(9249);assert.equal(high.count,3);ws.role.inventory.pages=5;use(9249);assert.equal(ws.role.inventory.pages,6);use(9249);assert.equal(ws.role.inventory.pages,7);use(9249);assert.equal(high.count,1);
use(1013);assert.equal(charm.count,2);
const stone=use(1018);assert.equal(stone.count,3);
const worn={slot:1,id:2001,count:1,dur:5,durMax:100},bag={slot:120,id:2002,count:1,dur:1,durMax:100};ws.role.inventory.slots.push(worn,bag);
use(1018);assert.equal(stone.count,2);assert.equal(worn.dur,100);assert.equal(worn.durMax,100);assert.equal(bag.dur,1);use(1018);assert.equal(stone.count,2);
});
test('return charm rejects combat/death and consumes only after successful transfer',()=>{
const {ws,use,moved}=setup();ws.role.combat.castUntil=Date.now()+10000;const it=use(1019);assert.equal(it.count,3);assert.equal(moved(),0);
ws.role.combat.castUntil=0;ws.role.combat.hp=0;use(1019);assert.equal(it.count,3);
ws.role.combat.hp=100;use(1019);assert.equal(it.count,2);assert.equal(moved(),1);
});
test('iron sells to an actual NPC at the local price: 25000 copper for each bound unit',()=>{
const {ws,inv}=setup();ws.role.inventory.slots.push({slot:102,id:9318,count:2,bind:true});inv.handle(ws,266,new Writer().i32(1030).bytes());
inv.handle(ws,268,new Writer().i32(1030).i32(9318).i32(2).i16(102).bytes());assert.equal(ws.role.copper,50000);assert.ok(!ws.role.inventory.slots.some(it=>it.id===9318));
});
test('recovery is prorated, capped, stops on death/PK/offline and does not resurrect',()=>{
const {ws}=setup();const stats=()=>({hp:10000,mp:10000,pp:500}),mana=()=>ws.role.combat.mp;
const e={resource:'hp',recovery:3};buffs.recover(ws,e,1000,{stats,mana});assert.equal(ws.role.combat.hp,3100);
buffs.recover(ws,e,10000,{stats,mana});assert.equal(ws.role.combat.hp,10000);
ws.role.combat.hp=0;buffs.recover(ws,e,1000,{stats,mana});assert.equal(ws.role.combat.hp,0);
ws.role.combat.hp=100;ws.role.combat.pvpUntil=Date.now()+10000;buffs.recover(ws,e,1000,{stats,mana});assert.equal(ws.role.combat.hp,100);
ws.role.combat.pvpUntil=0;ws.readyState=3;buffs.recover(ws,e,1000,{stats,mana});assert.equal(ws.role.combat.hp,100);ws.readyState=1;
buffs.recover(ws,{resource:'mp',recovery:3},1000,{stats,mana});assert.equal(ws.role.combat.mp,3100);
buffs.recover(ws,{resource:'pp',recovery:.1},1000,{stats,mana});assert.equal(ws.role.combat.pp,100);
});

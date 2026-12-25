const {test}=require('node:test'),assert=require('node:assert/strict');
const {Writer}=require('../src/network/codec.cjs');
const original=require('../../resolved-data/original-mall.json');
// A LOCAL sale-price override (economy.json) rewrites the sell-value sentence of that item's description only.
const {saleDesc}=require('../src/gameplay/item-rules.cjs');
function setup(role={}){const packets=[],ws={role},inv=require('../src/gameplay/inventory.cjs')({send:(_,id,fn)=>{const w=new Writer();fn(w);packets.push({id,b:w.bytes()});},save:()=>{},self:()=>{},sheet:()=>{}});inv.init(role);const call=(id,fn)=>{const w=new Writer();fn(w);inv.handle(ws,id,w.bytes());};return {ws,inv,packets,call};}
test('all catalog rows preserve original IDs, order, prices, promotion flags, icons and descriptions byte-for-byte',()=>{
 const {call,packets}=setup();
 for(const tab of original.tabs){
  call(840,w=>w.u8(tab.tab).u32(0));const w=new Writer();w.u8(tab.tab).u32(tab.hash).u8(1).u16(tab.rows.length);
  for(const r of tab.rows)w.i32(r.id).i32(r.itemId).i32(r.price).i32(r.origin).u8(+r.hot).u8(+r.off).str(r.name).i32(r.iconBig).str(r.effect).str(saleDesc(r.itemId,r.desc));
  assert.deepEqual(packets.filter(p=>p.id===851).at(-1).b,w.bytes());
 }
 assert.equal(original.items.length,70);assert.equal(original.tabs.reduce((n,t)=>n+t.rows.length,0),74);
});
test('legacy local IDs migrate once and original diamonds never become potions',()=>{
 const {ws,inv,call}=setup({inventory:{pages:1,slots:[{slot:100,id:1001,count:20}],cooldown:0}});
 assert.equal(ws.role.inventory.slots[0].id,900001);
 ws.role.inventory.slots.push({slot:101,id:1001,count:2});inv.init(ws.role);
 assert.equal(ws.role.inventory.slots[1].id,1001);
 call(260,w=>w.i32(1001).i16(101).i32(1));assert.equal(ws.role.inventory.slots[1].count,2);
});
test('original daily purchase limit is checked without spending excess currency',()=>{
 const {ws,call}=setup();ws.role.wallet.gold=100000;
 const entry=original.limits.find(t=>t.rows.length).rows[0],row=original.tabs.flatMap(t=>t.rows).find(r=>r.id===entry.id);
 call(841,w=>w.i32(row.id).i32(entry.limit));const gold=ws.role.wallet.gold;
 call(841,w=>w.i32(row.id).i32(1));assert.equal(ws.role.wallet.gold,gold);assert.equal(ws.role.mallPurchases.rows[row.id],entry.limit);
});

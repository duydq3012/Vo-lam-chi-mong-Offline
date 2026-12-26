// Wire layout follows the original client ItemStore (chunk-LTSCT4IL).
const events = require('../monitoring/event-log.cjs');
const ledger = require('../monitoring/economy.cjs');
const equipQuality = require('./equip-quality.cjs');
const { isAlwaysBound, salePriceOf, saleDesc } = require('./item-rules.cjs');
const MAX_PAGES = 10;
const originalMall = require('../../../resolved-data/original-mall.json');
const gear = [
  {id:900101,name:'Kiếm Tân Thủ (local)',position:1,attack:20,icon:3138,buyPrice:1000},
  {id:900102,name:'Áo Tân Thủ (local)',position:3,defence:12,icon:3312,buyPrice:800},
  {id:900103,name:'Nhẫn Tân Thủ (local)',position:9,hp:150,icon:4000,buyPrice:600},
  {id:2011,name:'Kiếm Tinh Luyện (local)',position:1,attack:40,icon:3138,mallPrice:100},
  {id:2012,name:'Áo Tinh Luyện (local)',position:3,defence:25,icon:3312,mallPrice:80},
].map(d=>({...d,kind:2,stack:1,drugType:0,value:0,salePrice:100,shopType:d.position===1?1:3}));
const vipGear = require('../../data/vip-gear.json').items.map(d=>({...d,kind:2,stack:1,party:0,limitGrade:1,durability:0,drugType:0,value:0,salePrice:0,flags:0}));
const localDefs = [...gear,...vipGear,
 ...[[900021,21,'Yên Ngựa'],[900022,22,'Giáp Ngựa'],[900023,23,'Móng Ngựa'],[900024,24,'Dây Cương']].map(([id,position,name])=>({id,position,name:name+' (local)',icon:4003,kind:2,stack:1,attack:position===21?10:0,defence:position===22?10:0,hp:position===24?50:0,moveSpeed:position===23?5:0,drugType:0,value:0})),
  {id:900025,name:'Sữa Ngựa (local)',icon:4003,kind:1,stack:99,drugType:16,value:300},
  {id:900020,name:'Cỏ Thú Cưỡi (local)',icon:4003,kind:1,stack:99,buyPrice:100,shopType:6,drugType:0,value:100},
  ...require('../../data/meridian.json').items.map(item=>({...item,drugType:0,value:0})),
  { id: 900013, name: 'Bùa Mở Rương (local miễn phí)', icon: 4003, drugType: 0, value: 0 },
  { id: 900001, name: 'Kim Sang Dược (local)', icon: 4003, drugType: 16, value: 300, buyPrice: 100, salePrice: 20 },
  { id: 900002, name: 'Nội Lực Đan (local)', icon: 4003, drugType: 17, value: 150, buyPrice: 80, salePrice: 16 },
  // Bang Chủ Lệnh: guild.cjs requires it in the bag to found a guild, but no captured record defines it.
  // The name is the client's own (the guild panel's token list); the icon is inferred from the lệnh-bài
  // family (2031-2034 use small 3887-3890, big 3891-3894; Bang Chủ Lệnh's own icon was never captured);
  // stack, flags and the general-store price are local.
  { id: 1209, name: 'Bang Chủ Lệnh', icon: 3890, iconBig: 3894, kind: 1, stack: 99, flags: 11, drugType: 0, value: 0, buyPrice: 100000, salePrice: 0 },
  // Bùa May Mắn (luckycard.cjs): the client's 属性打造卡 forging card. Its name is the client's own
  // (luckycard.json #属性打造卡); the id, icon and the general-store price are local (no captured record).
  { id: 900031, name: 'Bùa May Mắn', icon: 4003, kind: 1, stack: 99, drugType: 0, value: 0, buyPrice: 200000, salePrice: 0 },
];
const originalIds = new Set(originalMall.items.map(d=>d.id));
const mountItems=require('../../../resolved-data/mount-items.json');
// Definitions generated from the captured tables (weapon/wedding/prestige/mentor) plus the ones the
// Độc Cô, Đan Điền and Cảnh giới modules need. Each source keeps its own provenance; see
// server/data/original-items.json and the PROTOCOL-*.md docs.
const systemItems=[
  ...require('../../data/original-items.json').items,
  ...require('./dugu.cjs').items,
  ...require('../../data/dantian.json').items,
  ...require('../../data/jingjie.json').items,
  ...require('./amulet.cjs').items,
];
const base=[...localDefs.filter(d=>!originalIds.has(d.id)),...originalMall.items,...mountItems.filter(d=>!originalIds.has(d.id)&&!localDefs.some(v=>v.id===d.id))];
// First definition of an id wins, so nothing already in the catalog is silently replaced.
const taken=new Set(base.map(d=>d.id));
// Visuals and details read out of the client fill what the catalog lacks (src/data/items.cjs).
const itemAssets=require('../data/items.cjs');
// The project's own catalog: captured originals + system modules + item-assets visuals + local items.
const coreDefs=itemAssets.merge([...base,...systemItems.filter(d=>!taken.has(d.id)&&(taken.add(d.id),true))]);
// Optional authoritative PUBLISHER layer (docs/PUBLISHER-DATA.md). Precedence: task-items.json >
// goods.json > existing. A publisher definition overrides the project's fields for that id, and the
// 4299 ids the project lacked are added. item-assets fills the visual fields (quality/look/ground) the
// publisher does not carry, as the lowest layer. EXCEPTION: the project's own authored LOCAL items
// (`localDefs`: 900xxx plus the reused ids 1209/2011/2012) are the local economy/gameplay layer and
// are NOT overridden — otherwise the publisher's buyPrice:0 on the guild token (1209) would make a
// guild impossible to found. When the layer is absent (a fresh clone) the project catalog is used as-is.
const publisher=require('../data/publisher.cjs');
// Optional CAPTURED layer (docs/ITEM-STATS-CAPTURE.md): S240 definitions the operator captured read-only
// from the original server with their own account. It sits above the publisher: captured > publisher >
// the project's own definitions.
const captured=require('../data/captured-items.cjs');
const localIds=new Set(localDefs.map(d=>d.id));
// The publisher's goods.json carries 0 in every stat column and no optMax for all of its 4492 rows (its
// dump was zeroed), and 0/'' for some icons/models/descs. A zero or empty there is "not supplied", never
// a real value, so it must not wipe what the project already holds from a capture or a client table
// (e.g. 114801 Hậu Nghệ Thần Cung attack 24546 / icon 7234, 60800 Thất Tịch Đối Bội attack 2500).
const KEEP_WHEN_EMPTY=['attack','defence','crit','dodge','hp','mp','sp','attackSpeed','moveSpeed','icon','iconBig','model','desc','optMax'];
const isEmpty=v=>v==null||v===0||v===''||(Array.isArray(v)&&v.every(x=>!x));
// Builds the served catalog from the project's own definitions plus the optional layers. Pure, so the
// tests can feed it small catalogs. `asset(id)` gives the item-assets visuals for an id the project lacks.
function layerCatalog(core,{publisherCatalog=new Map(),capturedCatalog=new Map(),localIds:local=new Set(),asset=()=>null}={}){
  const byId=new Map(core.map(d=>[d.id,d]));
  const fillVisuals=out=>{const a=asset(out.id);if(a){if(out.quality==null&&a.quality!=null)out.quality=a.quality;if(out.look==null&&a.look)out.look=a.look;if(out.ground==null&&a.ground)out.ground=a.ground;}};
  for(const [id,pdef] of publisherCatalog){
    if(local.has(id)) continue;
    const cur=byId.get(id);
    const out=cur?{...cur,...pdef}:{...pdef};
    if(cur){
      for(const k of KEEP_WHEN_EMPTY) if(isEmpty(pdef[k])&&!isEmpty(cur[k])) out[k]=cur[k];
      // A drug behaviour the project assigned (drugType/drugValue) is a LOCAL rule layered on a captured
      // item — e.g. 2007 Lệnh Ân Sư grants exp via mentor.cjs, which the publisher's S240 dump marks as
      // drugType 0 (not a generic potion). Keep the project's behaviour so those systems still work.
      if(cur.drugType){out.drugType=cur.drugType;out.drugValue=cur.drugValue;}
    }else fillVisuals(out);
    byId.set(id,out);
  }
  // Captured rows are the original server's own S240 answer, so their zeros are real (an item with no
  // defence really has 0) and they win field by field. Two guards only: an icon/model of 0 would draw
  // nothing, so a known one is kept, and the project's LOCAL drug behaviour stays (as above).
  for(const [id,cdef] of capturedCatalog){
    if(local.has(id)) continue;
    const cur=byId.get(id);
    const out=cur?{...cur,...cdef}:{...cdef};
    if(cur){
      for(const k of ['icon','iconBig','model']) if(!cdef[k]&&cur[k]) out[k]=cur[k];
      if(!cdef.desc&&cur.desc) out.desc=cur.desc;
      if(cur.drugType){out.drugType=cur.drugType;out.drugValue=cur.drugValue;}
    }else fillVisuals(out);
    byId.set(id,out);
  }
  return [...byId.values()];
}
const defs=!publisher.present&&!captured.present?coreDefs:layerCatalog(coreDefs,{
  publisherCatalog:publisher.present?publisher.catalog:new Map(),capturedCatalog:captured.catalog,localIds,asset:id=>itemAssets.asset(id)});
const defById=new Map(defs.map(d=>[d.id,d]));
// The wire frame length is u16-capped (app.cjs send), so the full 4000+ catalog cannot ride one S240.
// The client merges defs by id (chunk-LTSCT4IL) and lazily asks for the rest with C1663 (DefAsk),
// answered per id in handle(). The single login S240 carries the project's core catalog (with publisher
// overrides applied), which keeps the login packet order protocol.test.cjs pins.
const loginDefs=defs.filter(d=>taken.has(d.id));
// An instance's colour byte (S241 record): its own quality, else the catalog's (the ground label uses
// the same order, so a drop keeps its colour in the bag).
const qualityOf=it=>it.quality??(defById.get(it.id)?.quality||itemAssets.quality(it.id));
// A piece with its own colour or attribute lines is never merged into another stack.
const hasOwnState=it=>it.quality!=null||!!it.opts;
// Preset forge state carried by a catalog definition (task-items.json): a shop-bought/granted weapon
// arrives already starred/opted/innate. Reuses the existing instance stars/opts/innate fields.
function presetTail(d){
  const t={};
  if(Array.isArray(d.presetStars)&&d.presetStars.length)t.stars=d.presetStars.map(s=>s|0);
  if(Array.isArray(d.presetOpts)&&d.presetOpts.length)t.opts=d.presetOpts.map(o=>({type:o.type||0,val:o.val||0}));
  if(d.presetInnate)t.innate=d.presetInnate|0;
  return t;
}
// The client's own "can this role wear it" rule, Ut() in chunk-JDZN5XQZ (it greys out unfit gear but
// still sends C261): too high a limitGrade fails; a sect-bound piece (party > 0) needs the same sect,
// and a role without a sect falls back to at(): parties 1, 2, 6, 7, 8 are wearable when sex !== 1.
const MALE_PARTIES=new Set([1,2,6,7,8]);
function fits(d,role){
  if((d.limitGrade||0)>(role.level||1)) return false;
  if(!(d.party>0)) return true;
  return (role.party||0)>0?d.party===role.party:MALE_PARTIES.has(d.party)===(role.sex!==1);
}
// Character body positions (client et[]: 1-12 base gear, 13 特殊, 14 神器, 15/16 玉佩, 17 游龙之刃,
// 18 轩辕剑, 19 弓). 0 is "not equipment" and 20 has no slot; 21-24 are mount gear (mountGear()).
// Only 1-14, 17 and 18 are wearable: the client's body-slot test (chunk-LTSCT4IL `l()`, bounds from
// chunk-QG56HPWB) is {1..14, 17, 18, 52}, so a record at 15/16/19 is treated as a bag key, deleted on the
// next bag list and has no panel cell to take it off from. 52 (artifacts) is not supported here.
const bodyPosition=p=>Number.isInteger(p)&&((p>=1&&p<=14)||p===17||p===18);
const HIDDEN_BODY=new Set([15,16,19]);
// Variable-length instance tail (chunk-LTSCT4IL `I`): dur, innate, stars[], opts[], durMax, gems[],
// cvFlags, cvVal, ascend. Byte-identical to the previous fixed tail for an item with no upgrades, and
// the one place stars/opts/gems/innate/ascend reach the wire so the equip-upgrade systems show up
// (gameplay/equip-upgrade.cjs, docs/PROTOCOL-REN-TRANG-BI.md). cvType/cvVal still carry Đồ Đằng.
function writeInstanceTail(w,it){
  w.i32(it.dur||0).u8(it.innate||0);
  const stars=Array.isArray(it.stars)?it.stars:[];w.u8(stars.length);for(const s of stars)w.u8((s||0)&0xff);
  const opts=Array.isArray(it.opts)?it.opts:[];w.u8(opts.length);for(const o of opts)w.u8((o.type||0)&0xff).i32(o.val||0);
  w.i32(it.durMax||0);
  const gems=Array.isArray(it.gems)?it.gems:[];w.u8(gems.length);for(const g of gems)w.i32(g.id||0).u8((g.type||0)&0xff).i32(g.val||0);
  w.u8((it.cvType||0)&0x3f).u8(it.cvVal||0).u8(it.ascend||0);
}
// Merchant kind (NPC nickname) -> local shopType. The kind also picks which publisher goods the NPC sells
// (MERCHANT_CATS below) and drives the legacy, non-publisher goods rules.
const SHOP_TYPES=Object.freeze({'Thuốc':4,'Tạp Hóa':5,'Thợ Rèn':1,'Vũ Khí':1,'Gấm Vóc':3,'Trang Sức':3,'Bí Kíp':5,'Luyện Ngựa':6,'Thú Cưỡi':6});
// The S320 function row that opens a merchant's shop for an NPC with no captured menu (kind 1).
const SHOP_ROW=Object.freeze({id:1,name:'Mua bán vật phẩm',kind:1});
// Original shopType -> merchant kind, for a captured shop NPC whose nickname is not a known kind
// (Chủ Tiệm Tạp Hóa has no nickname at all).
const KIND_BY_SHOPTYPE=Object.freeze({1:'Thợ Rèn',2:'Gấm Vóc',3:'Trang Sức',4:'Thuốc',5:'Tạp Hóa'});
const NPC_MENUS=require('../data/npc-menus.cjs').load();
// Is this scene NPC a merchant, and how does its shop open? The captured original menu wins: its shopType
// and its own "Giao dịch" row go on the wire (the client opens the shop from any kind-1 row). An NPC whose
// captured menu has no shop row is not a merchant. NPCs never captured fall back to the nickname table.
// Shared with tasks.cjs, which builds the menu when the NPC also has quest rows and must keep the shop row.
// LOCAL: NPCs that sell a few goods although their captured menu has no shop. Giả Ý Bính (Tiểu Nhị of the
// Tương Dương inn) is where the "Mua Đùi Gà" quest text sends the player; the NPC, the item and its price are
// captured, selling it at this NPC is a local rule (the original only sold it at Chủ Tiệm Tạp Hóa, 11 tiles away).
const LOCAL_SELLERS=Object.freeze({1090:{kind:'Tạp Hóa',goods:[20005]}});
function merchantInfo(n){
  const local=n&&LOCAL_SELLERS[n.id];
  if(local)return {kind:local.kind,localType:SHOP_TYPES[local.kind],shopType:SHOP_TYPES[local.kind],row:SHOP_ROW,only:local.goods};
  if(!n||n.type!==3)return null;
  const cap=NPC_MENUS.shop(n.id);
  if(!cap&&NPC_MENUS.captured(n.id))return null;
  const kind=SHOP_TYPES[n.nickname]!==undefined?n.nickname:cap?KIND_BY_SHOPTYPE[cap.shopType]:null;
  if(!kind)return null;
  return {kind,localType:SHOP_TYPES[kind],shopType:cap?cap.shopType:SHOP_TYPES[kind],row:cap?cap.row:SHOP_ROW};
}
module.exports = function inventory({ send, save, stats, mana, self, sheet, useBuff, useMount, useWeapon, transfer, resources, look, publisherShops, gainExp, info, learnSkill, guildGong, needsItem=()=>false }) {
  const skillBooks = require('./skill-books.cjs'), itemUseHints = require('./item-use-hints.cjs');
  const valid = (r, slot) => Number.isInteger(slot) && slot >= 100 && slot < 100 + r.inventory.pages * 30;
  // Ids the local catalog once used and later had to give back to the originals. Each bump remaps
  // what a saved character is carrying, or the item silently becomes whatever now owns that id.
  const CATALOG_VERSION = 2;
  const remaps = {
    1: { 1001: 900001, 1002: 900002, 1013: 900013 },
    // mentor.json's shop sells Sơ/Trung/Cao Tu Đơn on 2001-2003; the starter gear moved aside.
    2: { 2001: 900101, 2002: 900102, 2003: 900103 },
  };
  function init(r) {
    if (r.inventory) {
      const from = r.inventory.originalCatalogVersion || 0;
      for (let v = from + 1; v <= CATALOG_VERSION; v++) {
        const map = remaps[v];
        if (map) for (const it of r.inventory.slots) if (map[it.id]) it.id = map[it.id];
      }
      r.inventory.originalCatalogVersion = CATALOG_VERSION;
      // Saves that wore a piece in a slot the client cannot show (see bodyPosition) get it back in the
      // bag while there is room; with a full bag it stays put until the next login.
      for (const it of r.inventory.slots) if (HIDDEN_BODY.has(it.slot)) {
        for (let s = 100; s < 100 + r.inventory.pages * 30; s++) if (!r.inventory.slots.some(v => v.slot === s)) { it.slot = s; break; }
      }
    }
    r.wallet ??= {gold:1000,locked:0};
    r.inventory ??= { pages: 1, slots: [ { slot: 100, id: 900001, count: 20 }, { slot: 101, id: 900002, count: 20 } ], cooldown: 0, originalCatalogVersion: CATALOG_VERSION };
  }
  // The client draws a bag or worn record only once it holds the item's S240 definition, and its bag and
  // character panels never ask for one (only shops, mail, achievements... call askDefs). The login S240
  // carries the core catalog alone, so a held publisher item (e.g. admin gear 101121) showed as an empty
  // slot with just its star badge. held() sends, before any S241, the defs of held ids this socket has
  // not been given yet (plus their quality colours), in frames that stay under the u16 frame cap.
  const DEFS_PER_FRAME=150;
  function held(ws, items) {
    const sent=ws.defsSent||(ws.defsSent=new Set(loginDefs.map(d=>d.id)));
    const missing=[];
    for(const it of items){if(sent.has(it.id))continue;const d=defById.get(it.id);if(d){sent.add(d.id);missing.push(d);}}
    for(let i=0;i<missing.length;i+=DEFS_PER_FRAME){const part=missing.slice(i,i+DEFS_PER_FRAME);definitions(ws,part);qualities(ws,part);}
  }
  function definitions(ws, list = loginDefs) {
    send(ws, 240, w => {
      w.u16(list.length);
      for (const d of list) {
        w.i32(d.id).u8(d.kind ?? 1).u16(d.limitGrade ?? 1).str(d.name).u8(d.party || 0).i32(d.position || 0);
        for (const key of ['attack','defence','crit','dodge']) w.f64(d[key] || 0);
        w.i32(d.attackSpeed||0).i32(d.moveSpeed||0).f64(d.hp||0).f64(d.mp||0).i32(d.sp||0)
          .i32(d.icon).i32(d.iconBig??d.icon).i32(d.model||0).i32(d.coolingTime??1000)
          .u8(d.publicType??1).i32(d.publicTime??1000).i32(d.stack||99).i32(d.buyPrice||0).i32(salePriceOf(d))
          .u8(d.flags??(salePriceOf(d)?3:0)).i32(d.durability||0).u16(d.drugType||0).i32(d.drugValue??d.value??0);
        for(let i=0;i<7;i++) w.i32(d.optMax?.[i]||0);
      }
    });
  }
  function menus(ws) {
    send(ws,1660,w=>{w.u16(originalMall.items.length);for(const d of originalMall.items)w.i32(d.id).u16(d.menu||0);});
  }
  // S1442 DefMore (chunk-LTSCT4IL): u16 n, n x {i32 id, u16 grade}, n x u8 quality, then n x empty
  // preset stars/opts/hidden. Sets the tooltip name colour of every def whose quality is known.
  // Sent once the scene is ready (app.cjs, for the login defs) and after a C1663 DefAsk (for the asked
  // ids). `list` defaults to the login defs, the only ones the client holds at scene-ready.
  function qualities(ws, list = ws.defsSent ? [...ws.defsSent].map(id=>defById.get(id)).filter(Boolean) : loginDefs) {
    const known=list.filter(d=>d.quality>0);
    if(!known.length)return;
    send(ws,1442,w=>{w.u16(known.length);for(const d of known)w.i32(d.id).u16(d.grade||0);for(const d of known)w.u8(d.quality);for(let i=0;i<known.length;i++)w.u8(0).u8(0).u8(0);});
  }
  function snapshot(ws) {
    init(ws.role);
    const inv = ws.role.inventory;
    held(ws, inv.slots.filter(it=>it.slot>=100));
    send(ws, 241, w => {
      w.u8(2).u8(inv.pages).u16(inv.slots.filter(it=>it.slot>=100).length);
      for(const it of inv.slots.filter(it=>it.slot>=100)) { w.i16(it.slot).i32(it.id).i32(it.count).u8(qualityOf(it)).u8(it.bind?1:0); writeInstanceTail(w,it); }
    });
  }
  function body(ws) {
    const worn=ws.role.inventory.slots.filter(it=>it.slot<100);
    held(ws, worn);
    send(ws,241,w=>{
      w.u8(1).u8(1).u16(worn.length);
      for(const it of worn) { w.i16(it.slot).i32(it.id).i32(1).u8(qualityOf(it)).u8(it.bind?1:0); writeInstanceTail(w,it); }
    });
  }
  function bonuses(r) {
    // Base stats of the worn pieces. crit/dodge/mp/sp were always on the definition (S240) but only
    // matter now that real base stats reach the catalog (captured layer, docs/ITEM-STATS-CAPTURE.md).
    const result={atk:0,def:0,hp:0,crit:0,dodge:0,mp:0,sp:0,weaponAtk:0,armorDef:0};
    for(const it of r.inventory.slots.filter(it=>it.slot<100)) {
      const d=defById.get(it.id);
      if(d?.position===it.slot) {result.atk+=d.attack||0;result.def+=d.defence||0;result.hp+=d.hp||0;result.crit+=d.crit||0;result.dodge+=d.dodge||0;result.mp+=d.mp||0;result.sp+=d.sp||0;if(d.position===1)result.weaponAtk+=d.attack||0;else result.armorDef+=d.defence||0;}
    }
    return result;
  }
  // Khoá (bound) is per instance: `bind: true` cannot be traded, mailed or put on a stall and sells to an
  // NPC at half price. Bound and unbound stacks of the same item never merge. Items saved before this
  // flag existed carry none and count as unbound.
  // `mint(d)` gives the rolled colour/lines of each new piece of equipment (equip-quality.cjs); only
  // random sources (drops, chests) pass it, so bought and quest items stay at catalog quality.
  function add(r,d,count,bind=false,mint=null) {
    const own=!!mint&&d.kind===2;
    const inv=r.inventory,limit=own?1:d.stack||99,bag=inv.slots.filter(it=>it.slot>=100);
    const stacks=own?[]:bag.filter(it=>it.id===d.id&&!!it.bind===!!bind&&!hasOwnState(it));
    if(stacks.reduce((n,it)=>n+limit-it.count,0)+(inv.pages*30-bag.length)*limit<count)return false;
    let left=count;
    for(const it of stacks){const n=Math.min(limit-it.count,left);it.count+=n;left-=n;}
    // A fresh instance carries the definition's preset forge state (task-items.json), so a bought or
    // granted weapon arrives with its stars/opts/innate. Stackable items never have presets.
    const preset=presetTail(d);
    for(let slot=100;left>0;slot++)if(!inv.slots.some(it=>it.slot===slot)){
      const n=Math.min(limit,left),state=own?mint(d):null;
      const opts=[...(preset.opts||[]),...(state?.opts||[]).map(o=>({...o}))].slice(0,equipQuality.MAX_LINES);
      inv.slots.push({slot,id:d.id,count:n,...preset,...(state?.quality?{quality:state.quality}:{}),...(opts.length?{opts}:{}),...(bind?{bind:true}:{})});left-=n;
    }
    return true;
  }
  function wallet(ws) {send(ws,850,w=>w.f64(ws.role.wallet.gold).f64(ws.role.wallet.locked).f64(0));}
  const mallRows=originalMall.tabs.flatMap(t=>t.rows.map(row=>({...row,tab:t.tab})));
  const mallLimits=new Map((originalMall.limits||[]).flatMap(t=>t.rows.map(row=>[row.id,row.limit])));
  const description=id=>saleDesc(id,mallRows.find(row=>row.itemId===id)?.desc || defById.get(id)?.desc || '');
  function limitState(r) {
    const day=new Date(Date.now()+7*3600000).toISOString().slice(0,10);
    if(r.mallPurchases?.day!==day)r.mallPurchases={day,rows:{}};
    return r.mallPurchases.rows;
  }
  function limitStateDay(r) { limitState(r);return r.mallPurchases.day; }
  function limits(ws,tab) {
    const purchases=limitState(ws.role),rows=mallRows.filter(row=>row.tab===tab&&mallLimits.has(row.id));
    send(ws,855,w=>{w.u8(tab).u32(Math.max(1,Math.ceil((Date.parse(limitStateDay(ws.role))+86400000-7*3600000-Date.now())/1000))).u16(rows.length);for(const row of rows)w.i32(row.id).i32(mallLimits.get(row.id)).i32(purchases[row.id]||0);});
  }
  function mall(ws,id,b) {
    // 843 Withdraw is i32 amount, u8 kind, i32 0 (chunk-GGPOOTDX.js withdraw(), the Rút TPoint panel).
    const sizes={840:5,841:8,842:5,843:9,844:0};
    if(b.length!==sizes[id])throw Error('mall packet length');
    if(id===843) { send(ws,112,w=>w.u8(1).str('TPoint local dùng thử, không hỗ trợ rút/nạp tiền thật.'));return true; }
    if(id===844){send(ws,854,w=>w.f64(0).f64(0).u8(0).i32(0));return true;}
    if(id===840) {
      const tab=b[0],captured=originalMall.tabs.find(t=>t.tab===tab),rows=captured?.rows||[];
      send(ws,851,w=>{w.u8(tab).u32(captured?.hash||1).u8(1).u16(rows.length);for(const row of rows)w.i32(row.id).i32(row.itemId).i32(row.price).i32(row.origin).u8(+row.hot).u8(+row.off).str(row.name).i32(row.iconBig).str(row.effect).str(saleDesc(row.itemId,row.desc));});
      limits(ws,tab);
      wallet(ws);return true;
    }
    const row=mallRows.find(row=>(id===841?row.id:row.itemId)===b.readInt32BE());
    if(!row)return true;
    const d=defById.get(row.itemId);
    if(id===842){send(ws,853,w=>w.i32(row.id).i32(d.id).i32(row.price).i32(mallLimits.has(row.id)?Math.max(0,mallLimits.get(row.id)-(limitState(ws.role)[row.id]||0)):-1).u8(row.tab).str(row.name).i32(row.iconBig).str(row.effect));return true;}
    const count=b.readInt32BE(4),cost=count*row.price,key=row.tab===5?'locked':'gold',purchases=limitState(ws.role);
    if(mallLimits.has(row.id)&&(purchases[row.id]||0)+count>mallLimits.get(row.id)){send(ws,112,w=>w.u8(1).str('Đã vượt giới hạn mua hôm nay.'));return true;}
    if(count<1||count>9999||cost>ws.role.wallet[key]||!add(ws.role,d,count,key==='locked')){
      send(ws,112,w=>w.u8(1).str('Không đủ TPoint hoặc chỗ trống trong túi.'));return true;
    }
    ws.role.wallet[key]-=cost;purchases[row.id]=(purchases[row.id]||0)+count;save();wallet(ws);snapshot(ws);limits(ws,row.tab);
    events.emit('item',ws,{action:'buy',item:d.id,count,source:'mall',tpoint:cost,currency:key});
    send(ws,852,w=>w.i32(d.id).u8(1).u8(key==='locked'?2:1).i32(count));return true;
  }
  function login(ws) {
    init(ws.role); definitions(ws);menus(ws);held(ws,ws.role.inventory.slots);
    // Keep expansion free on the local server, including the original paid tiers.
    send(ws, 1441, w => {
      w.u8(MAX_PAGES - 1);
      for (let page = 2; page <= MAX_PAGES; page++) w.u8(page).i32(900013).i32(0);
    });
    snapshot(ws);body(ws);wallet(ws);
  }
  const scenes = new Map();
  function merchant(r, id) {
    if (!scenes.has(r.scene)) {
      try { scenes.set(r.scene, require('../../../resolved-data/scene/' + r.scene + '.json')); }
      catch { return null; }
    }
    const n = scenes.get(r.scene).npcs?.find(n => n.id === id && Math.max(Math.abs(n.x-r.x),Math.abs(n.y-r.y)) <= 9); // the client keeps an NPC dialog open up to 9 tiles
    const info = merchantInfo(n);
    return info ? { ...n, ...info } : null;
  }
  // --- Publisher shops (docs/PUBLISHER-DATA.md). When the layer is present, a scene's merchants sell
  // exactly the ids in shop-items.json for that scene, split among the scene's merchant NPCs by the
  // existing NPC-type gating. The publisher's shopType (4 drug / 99 equipment) does not map 1:1 to the
  // five merchant kinds, so items are gated by position/kind instead, with an orphan-category fallback
  // (a scene missing a category's dedicated merchant assigns those items to a present one) so the union
  // across a scene's merchants equals the full publisher list. ---
  // Consumables are split: drugs (kind 3) to Thuốc, skill books (kind 5) to Bí Kíp, the rest (arrows,
  // town scrolls, stones...) to Tạp Hóa; a scene lacking that merchant falls back to any consumable one.
  const MERCHANT_CATS={'Thợ Rèn':['weapon'],'Vũ Khí':['weapon'],'Gấm Vóc':['armor'],'Trang Sức':['jewelry'],'Thuốc':['drug'],'Tạp Hóa':['misc'],'Bí Kíp':['book'],'Luyện Ngựa':['mount'],'Thú Cưỡi':['mount']};
  const CONSUMABLE=new Set(['drug','misc','book']);
  function shopCategory(d){
    if((d.kind||1)!==2) return d.kind===3?'drug':d.kind===5?'book':'misc';
    const p=d.position||0;
    if(p>=21&&p<=31) return 'mount';
    if(p>=1&&p<=2) return 'weapon';
    if(p>=3&&p<=6) return 'armor';
    return 'jewelry';                       // 7..20 trang sức / dây chuyền / nhẫn / thủ trạc / ngọc bội / phi phong
  }
  const shopAssign=new Map();               // scene -> Map(nickname -> Set(itemId))
  function sceneMerchantNicks(scene){
    try { return [...new Set((require('../../../resolved-data/scene/'+scene+'.json').npcs||[]).map(merchantInfo).filter(m=>m&&MERCHANT_CATS[m.kind]).map(m=>m.kind))]; }
    catch { return []; }
  }
  function publisherAssignment(scene){
    if(shopAssign.has(scene)) return shopAssign.get(scene);
    const ids=publisherShops.get(scene)||[], nicks=sceneMerchantNicks(scene), byNick=new Map(nicks.map(n=>[n,new Set()]));
    const present=cat=>nicks.find(n=>MERCHANT_CATS[n].includes(cat));
    const firstEquip=nicks.find(n=>['Thợ Rèn','Vũ Khí','Gấm Vóc','Trang Sức'].includes(n));
    const firstConsum=nicks.find(n=>['Tạp Hóa','Thuốc','Bí Kíp'].includes(n));
    const firstMount=nicks.find(n=>['Luyện Ngựa','Thú Cưỡi'].includes(n));
    for(const id of ids){ const d=defById.get(id); if(!d) continue; const cat=shopCategory(d);
      let nick=present(cat) || (CONSUMABLE.has(cat)?firstConsum:cat==='mount'?firstMount:firstEquip) || nicks[0];
      if(nick) byNick.get(nick).add(id);
    }
    shopAssign.set(scene,byNick); return byNick;
  }
  const publisherScene=scene=>!!publisherShops?.has(scene);
  function publisherGoods(scene,nickname){ const set=publisherAssignment(scene).get(nickname); return set?[...set].map(id=>defById.get(id)).filter(Boolean):[]; }
  // What a merchant NPC sells on a scene. npc.kind / npc.localType come from merchantInfo.
  function merchantGoods(scene,npc){
    if(npc.only) return npc.only.map(id=>defById.get(id)).filter(Boolean);
    const type=npc.localType, kind=npc.kind;
    const petIds=new Set([900020,900021,900022,900023,900024,1007,1008,1009,1011,1227,1230,1218,1224,9120]);
    return publisherScene(scene)?publisherGoods(scene,kind)
      :type===6?defs.filter(d=>petIds.has(d.id)).map(d=>({...d,buyPrice:d.id===900020?100:1000})):defs.filter(d=>!originalIds.has(d.id) && d.buyPrice && (d.shopType || 4)===(type===5?4:type) && (kind!=='Gấm Vóc'||d.position===3) && (kind!=='Trang Sức'||d.position===9));
  }
  // S320 shopNeed: the client shows its buy tip when this merchant sells something a quest still needs.
  function shopNeed(r,npc){const info=merchantInfo(npc);return info&&merchantGoods(r.scene,info).some(d=>needsItem(r,d.id))?1:0;}
  // A merchant anywhere on the scene that sells this item: { npc, def } or null.
  function sceneSeller(scene,itemId){
    let npcs; try { npcs=require('../../../resolved-data/scene/'+scene+'.json').npcs||[]; } catch { return null; }
    for(const n of npcs){const info=merchantInfo(n);if(!info)continue;
      const d=merchantGoods(scene,info).find(g=>g.id===itemId);if(d&&d.buyPrice)return {npc:n,def:d};}
    return null;
  }
  // Buys count of itemId from a seller on the role's scene, as C 267 would, without the shop window.
  // Returns { ok, cost, name, reason: 'seller' | 'copper' | 'bag' }.
  function buyFromScene(ws,itemId,count){
    const r=ws.role;init(r);
    const s=sceneSeller(r.scene,itemId);
    if(!s)return {ok:false,reason:'seller'};
    const cost=s.def.buyPrice*count,name=s.def.name;
    if(r.copper<cost)return {ok:false,reason:'copper',cost,name};
    if(!add(r,s.def,count))return {ok:false,reason:'bag',cost,name};
    r.copper-=cost;
    ledger.sink(r,'npcBuy',cost);
    save();held(ws,[s.def]);snapshot(ws);self(ws);sheet(ws);
    events.emit('item',ws,{action:'buy',item:itemId,count,source:'restock',copper:cost});
    return {ok:true,cost,name};
  }
  function shop(ws,id,b) {
    const sizes={300:4,266:4,267:12,268:14};
    if(b.length!==sizes[id]) throw Error('shop packet length');
    const r=ws.role, npc=merchant(r,b.readInt32BE());
    const notice=text=>send(ws,112,w=>w.u8(1).str(text));
    if(!npc) { notice('Hãy đến gần tiệm Thuốc hoặc Tạp Hóa để mua bán.'); return true; }
    // npc.kind / npc.localType: local merchant kind and shopType (goods rules); npc.shopType / npc.row: what
    // the client is told (the captured original when there is one).
    const type=npc.localType;
    const pub=publisherScene(r.scene);
    const goods=merchantGoods(r.scene,npc);
    if(id===300) {
      send(ws,320,w=>w.i32(npc.id).i32(npc.icon).i32(npc.shopType)
        .u8(1).i32(npc.row.id).str(npc.row.name).u8(npc.row.kind).u8(0).u8(0).u8(1).u8(shopNeed(r,npc)));
      return true;
    }
    if(id===266) {
      ws.itemShop={npcId:npc.id,scene:r.scene};
      // The client's shop list (chunk-ZA7VZY6M buildList) drops every row whose S240 definition it does
      // not hold, and the login S240 carries only the core catalog: publisher goods such as Linh Lộ
      // (30301, the Mua Thuốc quest item) were silently missing. Send their defs first.
      held(ws,goods);
      send(ws,246,w=>{w.i32(npc.id).u8(npc.shopType).u16(goods.length);for(const d of goods)w.i32(d.id).i32(d.buyPrice);});
      return true;
    }
    if(ws.itemShop?.npcId!==npc.id || ws.itemShop.scene!==r.scene) return true;
    const itemId=b.readInt32BE(4), count=b.readInt32BE(8),d=defById.get(itemId);
    if(!d || count<1 || count>9999) return true;
    const inv=r.inventory;
    let amount;
    if(id===267) {
      // Publisher scenes price from the definition's own buyPrice; the legacy type-6 pet shop keeps its
      // local fixed prices for items that have no buyPrice.
      const unit=pub?d.buyPrice:(type===6?(d.id===900020?100:1000):d.buyPrice);
      if(!unit) return true;
      amount=unit*count;
      if(r.copper<amount) {notice('Không đủ đồng.');return true;}
      if(!goods.some(g=>g.id===itemId)||!add(r,d,count)){notice('Túi đồ không đủ chỗ hoặc tiệm không bán vật phẩm này.');return true;}
      r.copper-=amount;
      ledger.sink(r,'npcBuy',amount);
    } else {
      const it=inv.slots.find(it=>it.slot===b.readInt16BE(12));
      if(!it || it.id!==itemId || it.count<count || !valid(r,it.slot)) return true;
      // The client sells anything whose def has flag bit 1 (chunk-QG56HPWB V=1); without a price (bit 2,
      // or salePrice 0 — most original defs) it asks "Món này bán không được đồng nào. Bán cho chủ tiệm?"
      // and still sends C268. Refusing salePrice 0 here made nearly every original item unsellable.
      if(!((d.flags??(salePriceOf(d)?3:0))&1)){notice('Vật phẩm này không thể bán.');return true;}
      // The client prices a bound item at half its salePrice and an unbound one in full (main.js shop sell).
      amount=Math.floor(salePriceOf(d)*count*(it.bind?0.5:1));
      if(!Number.isSafeInteger(r.copper+amount)) return true;
      it.count-=count;inv.slots=inv.slots.filter(it=>it.count>0);r.copper+=amount;
      ledger.source(r,'npcSell',amount);
    }
    save();snapshot(ws);self(ws);sheet(ws);
    events.emit('item',ws,{action:id===267?'buy':'sell',item:itemId,count,source:'shop',copper:amount});
    send(ws,247,w=>w.u8(id===267?1:2).i32(itemId).i32(count).f64(amount));
    return true;
  }
  function handle(ws,id,b) {
    if (![260,261,262,263,264,265,266,267,268,269,300,840,841,842,843,844,1663].includes(id)) return false;
    const r=ws.role; init(r);
    if([840,841,842,843,844].includes(id)) return mall(ws,id,b);
    if([266,267,268,300].includes(id)) return shop(ws,id,b);
    const inv=r.inventory, slots=inv.slots;
    const notice = text => send(ws,112,w=>w.u8(1).str(text));
    // C1663 DefAsk (chunk-LTSCT4IL): the client asks for defs of item ids it does not yet hold. Answer
    // with just those ids from the full catalog (the client merges them by id), plus their quality
    // colours. This is how the client fills in publisher items it meets in shops, bags, drops and mail.
    if(id===1663) { if(!b.length || b.length!==1+b[0]*4) throw Error('item definitions length');
      const asked=[]; for(let i=0;i<b[0];i++){const d=defById.get(b.readInt32BE(1+i*4)); if(d)asked.push(d);}
      definitions(ws,asked);menus(ws);qualities(ws,asked);
      const sent=ws.defsSent||(ws.defsSent=new Set(loginDefs.map(d=>d.id)));for(const d of asked)sent.add(d.id); return true; }
    if(id===269) { if(b.length!==4) throw Error('item desc length'); const itemId=b.readInt32BE();send(ws,249,w=>w.i32(itemId).str(description(itemId))); return true; }
    const sizes={260:10,261:5,262:2,263:6,264:0,265:0};
    if(b.length!==sizes[id]) throw Error('inventory packet length');
    if(id===265) {
      if(inv.pages >= MAX_PAGES) { notice('Rương đã mở tối đa 300 ô.'); return true; }
      inv.pages++;
      save();
      send(ws,248,w=>w.u8(inv.pages));
      snapshot(ws);
      notice('Đã mở rộng rương: ' + inv.pages * 30 + ' ô (miễn phí trên server local).');
      return true;
    }
    const slot = id===260?b.readInt16BE(4):b.length?b.readInt16BE(0):0;
    const item=slots.find(it=>it.slot===slot);
    const empty=()=>{for(let s=100;s<100+inv.pages*30;s++) if(!slots.some(it=>it.slot===s)) return s; return null;};
    if(id===261 && item) {
      const d=defById.get(item.id);
      // Bows (114101-114801) and Động Tiêu (118101-118701) are kind 2 / position 19 in the original's
      // S240, so the client's activate() sends C261 equip for them. They are the weapon panel's items:
      // using one grants or upgrades the bow/flute (weapon.use), exactly like C260, and it is never worn.
      if(b[2]===1 && valid(r,slot) && useWeapon?.(ws,item)) {
        inv.slots=inv.slots.filter(it=>it.count>0);save();snapshot(ws);return true;
      }
      if(b[2]===1 && valid(r,slot) && d?.kind===2 && bodyPosition(d.position)) {
        // Level: notice-table 508 (volamcm-licensed, the closest original source; the Mộng Chí Tôn
        // client defines no refusal text, it only greys the piece out). Sect/gender: refused silently,
        // because no original text exists for it.
        if((d.limitGrade||0)>(r.level||1)){notice('Trang bị này chỉ dùng cho cấp '+d.limitGrade+' trở lên.');return true;}
        if(!fits(d,r)) return true;
        const old=slots.find(it=>it.slot===d.position);
        if(old)old.slot=slot;item.slot=d.position;
        save();snapshot(ws);body(ws);self(ws);sheet(ws);if(d.look||defById.get(old?.id)?.look)look?.(ws);return true;
      }
      if(slot<100 && b[2]===2) {
        let target=b.readInt16BE(3);if(target===0)target=empty();
        if(valid(r,target)&&!slots.some(it=>it.slot===target)){
          item.slot=target;save();snapshot(ws);body(ws);self(ws);sheet(ws);if(d?.look)look?.(ws);
        }
        return true;
      }
    }
    if(id===264) {
      const worn=slots.filter(it=>it.slot<100);
      const bag=slots.filter(it=>it.slot>=100).sort((a,b)=>a.id-b.id||a.slot-b.slot);
      const merged=[];
      for(const it of bag) { let left=it.count;const limit=defById.get(it.id)?.stack||99; for(const old of merged) if(old.id===it.id && !!old.bind===!!it.bind && old.count<limit && !hasOwnState(old) && !hasOwnState(it)) { const n=Math.min(limit-old.count,left);old.count+=n;left-=n; } if(left) merged.push({...it,count:left}); }
      inv.slots=[...worn,...merged.map((it,i)=>({...it,slot:100+i}))];
    } else if(!item || !valid(r,slot)) return true;
    else if(id===262) slots.splice(slots.indexOf(item),1);
    else if(id===263) {
      const count=b.readInt32BE(2), target=empty();
      if(count<=0 || count>=item.count || target===null) return true;
      item.count-=count;slots.push({...item,slot:target,count});
    } else if(id===261) {
      let target=b.readInt16BE(3);
      // notice-table 351 (volamcm-licensed, closest original source). Mount gear (21-24) goes through
      // the mount panel (mountGear), so a C261 equip of it is dropped without a notice.
      if(b[2]!==2) { const d=defById.get(item.id); if(!(d?.kind===2&&d.position>=21)) notice('Vật phẩm này không phải trang bị'); return true; }
      if(target===0) target=empty();
      if(!valid(r,target)||target===slot) return true;
      const other=slots.find(it=>it.slot===target);
      // Bound and unbound stacks never merge (see add()); a drag between them swaps instead.
      if(other?.id===item.id && !!other.bind===!!item.bind && !hasOwnState(other) && !hasOwnState(item)) { const n=Math.min((defById.get(item.id)?.stack||99)-other.count,item.count);other.count+=n;item.count-=n; }
      else { if(other) other.slot=slot; item.slot=target; }
    } else if(id===260) {
      const d=defById.get(item.id), count=b.readInt32BE(6);
      if(!d || b.readInt32BE(0)!==item.id || count<1 || count>item.count) return true;
      if(useMount?.(ws,item)){inv.slots=inv.slots.filter(it=>it.count>0);snapshot(ws);return true;}
      if(useBuff?.(ws,item,d,description(item.id),count,notice)){
        inv.slots=inv.slots.filter(it=>it.count>0);snapshot(ws);return true;
      }
      if([1013,9249,1018,1019].includes(item.id)) {
        if(!ws.ready || !ws.entity || count!==1)return true;
        if(item.id===1013||item.id===9249){
          const next=inv.pages+1;
          if((item.id===1013&&next>5)||(item.id===9249&&(next<6||next>7))){notice('Bùa thường mở trang 2–5; bùa Cao mở trang 6–7.');return true;}
          inv.pages++;send(ws,248,w=>w.u8(inv.pages));
        } else if(item.id===1018){
          const worn=slots.filter(it=>it.slot<100&&it.durMax>0&&it.dur<it.durMax);
          if(!worn.length){notice('Trang bị không có độ bền cần hồi phục.');return true;}
          for(const it of worn)it.dur=it.durMax;body(ws);
        } else {
          if((r.combat?.pvpUntil||0)>Date.now() || Math.max(r.combat?.castUntil||0,r.combat?.inCombatUntil||0)>Date.now() || (r.combat?.hp??stats(r).hp)<=0){notice('Không thể hồi thành khi đang chiến đấu hoặc đã tử vong.');return true;}
          if(!transfer?.(ws,20002)){notice('Chưa tìm được điểm hồi thành hợp lệ.');return true;}
        }
        item.count--;inv.slots=slots.filter(it=>it.count>0);save();snapshot(ws);return true;
      }
      if(useDrug(ws,item,d,count))return true;
      if(d.kind===5&&skillBooks.use(ws,item,{notice,learn:learnSkill,gong:guildGong,consumed:()=>{inv.slots=inv.slots.filter(it=>it.count>0);save();snapshot(ws);}}))return true;
      notice(itemUseHints.hint(d));return true;
    }
    inv.slots=inv.slots.filter(it=>it.count>0);
    save();snapshot(ws);return true;
  }
  // Consumables driven by the catalog's own drug fields (drugType / drugValue / coolingTime / publicType):
  //   16 Sinh lực (Quy Đơn, Huyết Sâm...), 17 Nội lực (Ninh Hoàn...), 18 Thể lực (Linh Lộ...) restore up to the
  //   maximum; 12 Tu Đơn grants EXP; 14 Chân Khí Đơn grants chân khí. Lệnh Ân Sư (2007, also type 12) is the
  //   mentor system's item (mentor.cjs) and is never used from the bag. Restore drugs share a cooldown per
  //   (drugType, publicType) group, sent to the client as S245 for every id of the group, since the client
  //   keys its cooldowns by item id. Returns false for anything else so the caller keeps its own handling.
  const RESTORE={16:'hp',17:'mp',18:'pp'}, DRUG_EXP=12, DRUG_ZHENQI=14, NOT_FROM_BAG=new Set([2007]);
  const drugGroup=d=>d.drugType+':'+(d.publicType||0);
  function useDrug(ws,item,d,count){
    const type=d?.drugType, value=d?.drugValue??d?.value??0;
    if(!type||value<=0||NOT_FROM_BAG.has(d.id))return false;
    if(!RESTORE[type]&&type!==DRUG_EXP&&type!==DRUG_ZHENQI)return false;
    const r=ws.role,inv=r.inventory,notice=text=>send(ws,112,w=>w.u8(1).str(text));
    r.combat ||= {};
    let used;
    if(RESTORE[type]){
      const key=RESTORE[type],max=stats(r)[key],now=Date.now(),group=drugGroup(d);
      if((r.combat.hp??stats(r).hp)<=0){notice('Đã tử vong, không thể dùng thuốc.');return true;}
      inv.cooldowns ||= {};
      if((inv.cooldowns[group]||0)>now)return true;
      const current=key==='mp'?mana(ws):key==='pp'?Math.max(0,Math.min(max,r.combat.pp??max)):Math.min(max,r.combat.hp??max);
      if(current>=max){notice(key==='hp'?'Sinh lực đã đầy.':key==='mp'?'Nội lực đã đầy.':'Thể lực đã đầy.');return true;}
      used=Math.min(count,Math.ceil((max-current)/value));
      r.combat[key]=Math.min(max,current+value*used);
      const ms=d.coolingTime>0?d.coolingTime:1000,ids=defs.filter(x=>drugGroup(x)===group).map(x=>x.id);
      inv.cooldowns[group]=now+ms;
      send(ws,245,w=>{w.u8(ids.length);for(const id of ids)w.i32(id).i32(ms);});
      self(ws);sheet(ws);resources?.(ws);
    }else if(type===DRUG_EXP){
      used=count;
      const exp=require('./progression.cjs').pillExp(value,r.level)*used;
      const levels=gainExp?.(ws,exp);
      notice(`Nhận ${exp.toLocaleString('vi-VN')} EXP.${levels?` Đạt cấp ${r.level}!`:''}`);
    }else{
      r.zhenqi ||= {now:1000,max:1000000};     // same default as biguan/dugu/arena
      if(r.zhenqi.now>=r.zhenqi.max){notice('Chân khí đã đầy.');return true;}
      used=Math.min(count,Math.ceil((r.zhenqi.max-r.zhenqi.now)/value));
      r.zhenqi.now=Math.min(r.zhenqi.max,(r.zhenqi.now||0)+value*used);
      info?.(ws);
      notice(`Nhận ${(value*used).toLocaleString('vi-VN')} chân khí.`);
    }
    item.count-=used;inv.slots=inv.slots.filter(it=>it.count>0);
    save();snapshot(ws);
    return true;
  }
  function writeItem(w,it){w.i16(it.slot).i32(it.id).i32(it.count||1).u8(qualityOf(it)).u8(it.bind?1:0);writeInstanceTail(w,it);}
  function mountGear(ws,m,slot,equip){
    const r=ws.role;init(r);const inv=r.inventory;
    if(equip){const it=inv.slots.find(v=>v.slot===slot&&slot>=100),d=defById.get(it?.id);
      if(!it||it.count!==1||d?.kind!==2||d.position<21||d.position>31)return 'Cần chọn đúng trang bị thú cưỡi trong túi.';
      if((d.limitGrade||1)>(r.level||1))return 'Chưa đủ cấp mặc trang bị.';
      const old=m.gear.find(v=>v.slot===d.position);m.gear=m.gear.filter(v=>v!==old);inv.slots=inv.slots.filter(v=>v!==it);m.gear.push({...it,slot:d.position});if(old)inv.slots.push({...old,slot});
    }else{const it=m.gear.find(v=>v.slot===slot);if(!it)return 'Không tìm thấy trang bị thú.';let target;for(let i=100;i<100+inv.pages*30;i++)if(!inv.slots.some(v=>v.slot===i)){target=i;break;}if(target===undefined)return 'Túi đồ đã đầy.';m.gear=m.gear.filter(v=>v!==it);inv.slots.push({...it,slot:target});}
    return null;
  }
  function mountBonuses(m){const out=Array(9).fill(0);for(const it of m.gear||[]){const d=defById.get(it.id);if(!d)continue;for(const [i,key]of [[0,'hp'],[1,'mp'],[2,'sp'],[3,'attack'],[4,'defence'],[5,'crit'],[6,'dodge'],[8,'moveSpeed'],[7,'attackSpeed']])out[i]+=d[key]||0;for(const o of it.opts||[]){const i=equipQuality.MOUNT_STAT[o.type];if(i!==undefined)out[i]+=o.val||0;}}return out;}
  // Trade, mail and stall move whole item instances between bags. Both helpers are all-or-nothing:
  // take() removes exact {slot,id,count} stacks from the bag, receive() places instances (a plain
  // stack merges like a purchase, one carrying its own state keeps a slot of its own). On failure
  // the bag is left exactly as it was.
  function take(r,picks){init(r);const inv=r.inventory,found=picks.map(p=>inv.slots.find(it=>it.slot===p.slot&&valid(r,it.slot)&&it.id===p.id&&it.count>=p.count));
    if(found.some(it=>!it)||new Set(found).size!==found.length)return null;
    const out=found.map((it,i)=>({...it,count:picks[i].count}));
    found.forEach((it,i)=>{it.count-=picks[i].count;});inv.slots=inv.slots.filter(it=>it.count>0);return out;}
  function receive(r,items){init(r);const inv=r.inventory,before=inv.slots.map(it=>({...it}));
    for(const it of items){const d=defById.get(it.id);let ok=!!d&&Number.isSafeInteger(it.count)&&it.count>0;
      // A bare grant ({id,count} plus at most a bind flag, e.g. a system mail) is minted like a purchase,
      // so a catalog piece gets its preset stars/lines; anything else is an existing instance, kept as is.
      if(ok&&Object.keys(it).some(k=>!['slot','id','count','bind'].includes(k))){let s=100;while(s<100+inv.pages*30&&inv.slots.some(v=>v.slot===s))s++;ok=s<100+inv.pages*30;if(ok){const {slot,...rest}=it;inv.slots.push({...rest,slot:s});}}
      else if(ok)ok=add(r,d,it.count,!!it.bind);
      if(!ok){inv.slots=before;return false;}}
    return true;}
  // C 260 (use an item from the bag): the event log records what was actually consumed, so a refused
  // use or one that only opens a panel is not counted.
  const count=(r,itemId)=>(r?.inventory?.slots||[]).reduce((n,it)=>n+(it.id===itemId?it.count:0),0);
  function handleLogged(ws,id,b){
    if(!events.enabled||id!==260||b.length!==10)return handle(ws,id,b);
    const itemId=b.readInt32BE(0),before=count(ws.role,itemId),handled=handle(ws,id,b),used=before-count(ws.role,itemId);
    if(used>0)events.emit('item',ws,{action:'use',item:itemId,count:used,source:'bag'});
    return handled;
  }
  return {init,login,qualities,held,shopNeed,sceneSeller,buyFromScene,handle:handleLogged,snapshot,body,wallet,bonuses,writeItem,mountGear,mountBonuses,take,receive,grant(r,id,count,bind=true,mint=null){init(r);const d=defById.get(id);return !!d&&Number.isSafeInteger(count)&&count>0&&add(r,d,count,bind||isAlwaysBound(id),mint);}};
};

module.exports.itemDefinitions=defs;
module.exports.SHOP_TYPES=SHOP_TYPES;
module.exports.merchantInfo=merchantInfo;
// The project's own catalog BEFORE the publisher layer (task-items/goods) is applied. The publisher
// layer overrides captured/original defs, so tests that guard the project's own capture pipeline read
// this instead of itemDefinitions, and it equals itemDefinitions when the layer is absent.
module.exports.coreDefinitions=coreDefs;
// Exported so equip-upgrade.cjs and its tests can read/emit the same variable-length instance record.
module.exports.writeInstanceTail=writeInstanceTail;
// The catalog layering (captured > publisher > project), the client's wear rule and the preset forge
// state of a fresh instance, shared with the admin panel and the tests.
module.exports.layerCatalog=layerCatalog;
module.exports.fits=fits;
module.exports.bodyPosition=bodyPosition;
module.exports.presetTail=presetTail;
module.exports.qualityOf=qualityOf;

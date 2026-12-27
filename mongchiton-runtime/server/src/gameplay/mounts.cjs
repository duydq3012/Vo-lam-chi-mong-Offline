// Wire layout from chunk-GUVND3HU (gt/Tt/tt), build 7c1bebf98598.
const growth=require('./mount-growth.cjs');
const models = require('../../data/mount-models.json');
function init(r) {
  // Players acquire mounts by capturing wild horses on the map.
  r.mounts ||= {maxSlot:3, rideId:0, list:[]};
  r.mounts.fightId??=0;for(const m of r.mounts.list)growth.prepare(m);
  return r.mounts;
}
// The catalog has one entry per breed and quality: the tens digit of a horseId is the quality + 1
// (Đích Lô 12311 Thường, 12321 Tốt, 12331 Hiếm, 12341 Thần). The stored horseId keeps the breed and
// `quality` the tier, so the name the client shows follows the quality; movement keeps the breed's own entry.
function variant(id,quality){const t=Math.floor(id/10)%10;if(t<1||t>4)return id;const v=id+((quality||0)+1-t)*10;return models[v]?v:id;}
function model(m) { const [,,speed]=models[m.horseId],[name,avatar]=models[variant(m.horseId,m.quality)];return {name,avatar,speed:150+speed}; }
function ridden(r) {const s=init(r);return s.list.find(m=>m.id===s.rideId);}
// Mount skills with a working effect on this server: the only ones a mount can learn or be given, and the
// list the savvy panel's "Kỹ năng chưa lãnh ngộ" row shows (client-patches.cjs).
const LEARNABLE=Object.freeze([54001,54002,54003,54004,54005,54006,54007,54008,54009,55001,55002,55003,55004,55005,55006,55007]);
module.exports=function({send,save,onChange,canRide=()=>true,speed,world,inventory,combat,wildDefinitions=[],now=Date.now,random=Math.random}) {
  // Success chance (%) of raising a mount's quality one step (mount-rules.json qualityRates, LOCAL):
  // the step's base rate, plus each Đá May Mắn added and each earlier failure at this step.
  function qualityRate(m,lucky=0){const r=growth.rules;return Math.min(100,(r.qualityRates?.[m.quality]??100)+lucky*(r.qualityLuckyBonus||0)+(m.qualityFails||0)*(r.qualityFailBonus||0));}
  const notice=(ws,text)=>send(ws,112,w=>w.u8(1).str(text));
  function list(ws) {const s=init(ws.role);send(ws,360,w=>{
    w.u8(s.maxSlot).u8(s.list.length);
    for(const m of s.list){const d=model(m);w.i32(m.id).i32(m.horseId).str(d.name).i32(d.avatar).i32(m.icon||d.avatar).u8(m.quality).u16(m.grade).u16(m.statBase.useLevel).i16(growth.values(m)[8]).i32(growth.values(m)[3]).i32(growth.values(m)[4]).i32(growth.values(m)[5]).i32(growth.values(m)[6]).i32(growth.values(m)[0]).u8(1).f64(0).f64(0);}
  });}
  function state(ws){const s=init(ws.role);send(ws,361,w=>w.i32(s.rideId).u16(speed(ws)).u8(1));}
  function info(ws,m){growth.prepare(m);const d=model(m);send(ws,1350,w=>{
    w.i32(m.id).i32(m.horseId).str(d.name).i32(d.avatar).i32(m.icon||d.avatar).u8(init(ws.role).rideId===m.id?1:init(ws.role).fightId===m.id?2:0)
      .u8(m.quality).u16(m.grade).i32(m.savvy).i32(m.statBase.cost).f64(m.exp).f64(growth.expMax(m)).i32(100).i32(100);
    for(let i=0;i<4;i++)w.i32(m.pots[i]).i32(m.potMax[i]).i32(m.extra[i]);
    w.u8(m.skills.length);for(const id of m.skills)w.i32(id);
    const adds=growth.baseValues(m).map((v,i)=>v+(inventory?.mountBonuses(m)[i]||0));for(const v of adds)w.f64(v);for(const v of growth.dreamValues(m))w.f64(v);
    w.i32(m.dream).i32(m.dreamSavvy||0).i32(m.dreamSkill||0).i32(m.dreamPot||0).i32(m.dreamPills||0).u8(0).u8(1);
  });gearPacket(ws,m);send(ws,2510,w=>w.i32(m.id).u8(m.god?2:0).i16(0).f64(m.apt[0]).f64(m.apt[1]).f64(m.apt[3]).u8(0));}
  // Only breeds on the advance chain move up it; a god mount (12662) and side breeds have no next step.
  function nextBreed(m){const a=growth.rules.advances,i=a.indexOf(variant(m.horseId,0));return m.god||i<0?undefined:a[i+1];}
  function gearPacket(ws,m){if(!inventory)return;send(ws,1771,w=>{w.i32(m.id).u8(m.gear.length);for(const it of m.gear)inventory.writeItem(w,it);});}
  function fightState(ws){const s=init(ws.role),m=s.list.find(m=>m.id===s.fightId);send(ws,2090,w=>{w.i32(m?.id||0).i32(m?.horseId||0).u16(m?.grade||0).u8(m?.skills.length||0);for(const id of m?.skills||[]){const cd=Math.max(0,(m.cooldowns[id]||0)-now());w.i32(id).u32(cd).u32(cd);}});}
  function practice(ws,m,tab){const r=growth.rules,next=nextBreed(m),item=r.materials[tab];
    if(!item||tab===7&&!next||tab===9&&![12612,12662].includes(m.horseId)){send(ws,1351,w=>w.i32(m.id).u8(tab).u8(0).str('Thú chưa đủ điều kiện nâng cấp mục này.'));return;}
    send(ws,1351,w=>{w.i32(m.id).u8(tab).u8(1);if(tab===9){w.u8(m.spirit).i32(1).i32(100).u8(r.spiritStep).i32(m.made).u8(m.spirit===100&&now()>=(m.craftAt||0)?1:0);return;}
      w.i32(item).i16(1);if(tab===7)w.i32(next).str(models[variant(next,m.quality)][0]).i32(models[variant(next,m.quality)][1]).u16(1).i16(m.lucky||0).i16(10);
      else if(tab===1){const cap=growth.potCap(m,Math.min(3,m.quality+1));w.u8(Math.min(3,m.quality+1));for(let i=0;i<4;i++)w.i32(m.pots[i]).i32(cap[i]);}
      else if(tab===2)w.i32(r.maxSavvy);else if(tab===3||tab===4)w.f64(Math.max(...m.potMax));else if(tab===5)w.f64(0).f64(r.maxPot);else if(tab===6)w.f64(Math.max(...m.potMax)).f64(r.maxPot).f64(0);
      w.i32(r.practiceCopper).i16(tab===1?Math.round(qualityRate(m)*100):10000);
    });}
  function growthAction(ws,m,tab,extra){const r=growth.rules;
    if(!r.materials[tab]||extra<0||extra>10||tab===9&&extra>1||tab===7&&extra>1)return 'Tham số nâng cấp không hợp lệ.';
    const next=nextBreed(m);
    if(tab===7&&!next||tab===1&&m.quality>=3||tab===2&&m.savvy>=r.maxSavvy||tab>=3&&tab<=6&&m.pots[tab-3]>=m.potMax[tab-3])return 'Thuộc tính đã đạt giới hạn.';
    if(tab===9&&(![12612,12662].includes(m.horseId)||m.spirit>=100&&extra===0))return 'Chưa đủ điều kiện thông linh.';
    if(tab===9&&extra===1){if(m.spirit<100||now()<(m.craftAt||0))return 'Chưa thể chế tạo Long Đan.';const copy=structuredClone(ws.role);if(!inventory.grant(copy,r.spiritCraftItem,1))return 'Túi đã đầy hoặc chưa có định nghĩa Long Đan.';ws.role.inventory=copy.inventory;m.made++;m.craftAt=now()+r.spiritCraftMs;return;}
    const err=growth.pay(ws.role,r.practiceCopper,[[r.materials[tab],1],...(tab===7&&extra?[[r.advanceCharm,1]]:[]),...(tab>=1&&tab<=6&&extra?[[r.luckyItem,extra]]:[])]);if(err)return err;
    if(tab===1){if(random()*100>=qualityRate(m,extra)){m.qualityFails=(m.qualityFails||0)+1;return {fail:'Nâng phẩm chất thất bại. Lần sau tỷ lệ thành công sẽ cao hơn.'};}m.quality++;m.qualityFails=0;m.potMax=growth.potCap(m,m.quality);m.pots=m.pots.map((v,i)=>v+Math.floor(random()*(Math.max(v,m.potMax[i])-v+1)));}else if(tab===2){m.savvy++;const got=growth.learn(m,[...supportedSkills],'savvy',random);if(got)return {ok:learnText(got)};}else if(tab>=3&&tab<=6)m.pots[tab-3]=Math.min(m.potMax[tab-3],m.pots[tab-3]+10);else if(tab===7){const s=init(ws.role);s.skins ||= {};s.skins[m.horseId]=true;m.horseId=next;s.skins[next]=true;m.lucky=0;}else if(tab===9)m.spirit=Math.min(100,m.spirit+r.spiritStep);
  }
  function changed(ws){save();list(ws);state(ws);fightState(ws);inventory?.snapshot(ws);onChange(ws);}
  const wild=new Map(),respawnAt=new Map();
  function spawnWild(scene){for(const d of wildDefinitions.filter(v=>v.scene===scene)){
    if(wild.has(d.entityId)||!models[d.horseId]||(respawnAt.get(d.entityId)||0)>now())continue;
    const horse={...d};const model=models[d.horseId];
    horse.entity={id:d.entityId,scene:d.scene,x:d.x,y:d.y,write:w=>w.u32(d.entityId).u8(3).str(model[0]).i32(d.cfgId).i32(d.model||model[1]).u8(0).u16(1).i16(d.x).i16(d.y).u8(0).i32(1).i32(1).u8(0).u8(0).u16(0)};
    wild.set(d.entityId,horse);world.add(horse.entity);
  }}
  function cancel(ws){delete ws.mountCapture;send(ws,362,w=>w.u8(0).u16(0));}
  // The client starts a capture from 3 tiles (main.js y6) once it stops walking; one more tile covers the
  // server's copy of the role position trailing the client's by a step.
  const CAPTURE_RANGE=4;
  // Slots are free on this server (slotItem<=0, LOCAL): a full stable opens one more on its own rather than
  // refusing a catch, so a quest chain that asks for a fourth horse cannot stall on the default 3 slots.
  function room(ws){const s=init(ws.role),r=growth.rules;if(s.list.length<s.maxSlot)return true;if(r.slotItem>0||s.maxSlot>=r.maxSlots)return false;s.maxSlot++;save();return true;}
  function captureValid(ws,c){const r=ws.role,d=wild.get(c.entityId);return d&&r.scene===d.scene&&r.x===c.x&&r.y===c.y&&Math.max(Math.abs(r.x-d.x),Math.abs(r.y-d.y))<=CAPTURE_RANGE&&canRide(ws)&&init(r).list.length<init(r).maxSlot;}
  function capture(ws,id,b){
    if(b.length!==(id===354?4:0))throw Error('mount capture length');
    if(!ws.ready)return true;
    if(id===354){const d=wild.get(b.readUInt32BE());const c={entityId:d?.entityId,x:ws.role.x,y:ws.role.y,finishAt:now()+3000};
      if(d&&!room(ws)){notice(ws,'Chuồng thú đã đầy: hãy thả bớt thú trong bảng Thú của tôi rồi bắt lại.');return true;}
      if(!d||!captureValid(ws,c)){notice(ws,'Chưa đủ điều kiện bắt thú: thú ở quá xa hoặc đang cưỡi/bị khống chế.');return true;}
      ws.mountCapture=c;send(ws,362,w=>w.u8(2).u16(3000));return true;
    }
    const c=ws.mountCapture;if(!c)return true;
    if(!captureValid(ws,c)){cancel(ws);return true;}
    if(now()<c.finishAt)return true;
    const d=wild.get(c.entityId),s=init(ws.role);s.nextId=Math.max(s.nextId||1,...s.list.map(m=>m.id+1));
    s.list.push({id:s.nextId++,horseId:d.horseId,grade:1});
    respawnAt.set(d.entityId,now()+30000);wild.delete(d.entityId);world.remove(d.entity);save();list(ws);cancel(ws);
    const timer=setTimeout(()=>spawnWild(d.scene),30000);timer.unref();return true;
  }
  const learnText=({learned,forgot})=>'Thú cưỡi lĩnh ngộ kỹ năng mới: '+(skillDefs.get(learned)?.name||learned)+(forgot?', quên '+(skillDefs.get(forgot)?.name||forgot):'')+'.';
  const skillDefs=new Map(require('../../data/mount-skills.json').map(d=>[d.id,d]));
  const supportedSkills=new Set(LEARNABLE);
  function dan(ws,m,kind){const d=model(m);send(ws,1772,w=>{w.u8(kind).i32(m.id).i32(m.horseId).str(d.name).i32(m.icon||d.avatar).u8(init(ws.role).rideId===m.id?1:init(ws.role).fightId===m.id?2:0).u8(m.quality).u16(m.grade).i32(m.dream).i32(m.dreamSavvy||0).i32(m.dreamSkill||0).i32(m.dreamPot||0).i32(m.dreamPills||0).u8(0);
    if(kind===1){w.u8(m.skills.length);for(const id of m.skills)w.i32(id);}
    else if(kind===2){for(let i=0;i<4;i++)w.i32(m.pots[i]).i32(0).i32(m.potMax[i]).i32(m.extra[i]).i32(5);}
    else if(kind===3){const vals=growth.values(m);for(const n of vals)w.i32(n);w.i32(m.dream<growth.rules.maxDream?1:0);for(const n of vals)w.i32(n+Math.max(1,Math.floor(n/100)));}
  });}
  function pill(ws,id,b){const sizes={1762:5,1763:16,1764:9,1765:4};if(b.length!==sizes[id])throw Error('mount pill length');if(!ws.ready)return true;
    const s=init(ws.role),mid=b.readInt32BE(id===1762?1:0),m=s.list.find(v=>v.id===mid);if(!m)return true;
    if(id===1762){if([1,2,3].includes(b[0]))dan(ws,m,b[0]);return true;}
    if(now()<(s.nextActionAt||0))return true;s.nextActionAt=now()+growth.rules.actionDelayMs;
    let err,kind=id===1763?1:id===1764?2:3;
    if(id===1763){const old=b.readInt32BE(4),next=b.readInt32BE(8);if(b.readInt32BE(12)!==1218||!m.skills.includes(old)||m.skills.includes(next)||!supportedSkills.has(next))err='Kỹ năng thay thế không hợp lệ.';else{err=growth.pay(ws.role,0,[[1218,1]]);if(!err)m.skills[m.skills.indexOf(old)]=next;}}
    if(id===1764){const i=b[8]-1;if(b.readInt32BE(4)!==1224||i<0||i>3||m.extra[i]>=1000)err='Tiềm năng không hợp lệ hoặc đã tối đa.';else{err=growth.pay(ws.role,0,[[1224,1]]);if(!err)m.extra[i]=Math.min(1000,m.extra[i]+5);}}
    if(id===1765){if(m.horseId<12511||m.dream>=growth.rules.maxDream)err='Mộng Huyễn Đơn cần thú từ Sư Tử trở lên và chưa đạt tối đa.';else{err=growth.pay(ws.role,0,[[9120,1]]);if(!err){m.dream++;m.dreamPills=(m.dreamPills||0)+1;}}}
    if(err)notice(ws,err);else{changed(ws);info(ws,m);send(ws,1773,w=>w.u8(kind).i32(m.id));}dan(ws,m,kind);return true;
  }
  function illusion(ws,act,id){const s=init(ws.role);s.skins ||= {};for(const m of s.list)s.skins[m.horseId]=true;
    if(act!==0){if(act>4||act<1)return;if(act<=2&&!s.skins[id])return;s[act===1||act===3?'rideSkin':'fightSkin']=act<=2?id:0;changed(ws);}
    send(ws,2530,w=>{const ids=Object.keys(s.skins).map(Number).filter(id=>models[id]);w.i32(s.rideSkin||0).i32(s.fightSkin||0).u8(ids.length);for(const id of ids){const d=models[id];w.i32(id).i32(id).str(d[0]).i32(d[1]).u8(0).f64(0).i32(0).i32(0).i32(0).i32(0);}w.u8(act===0?1:0);});
  }
  function handle(ws,id,b){
    if(id===2520){if(b.length!==5)throw Error('mount illusion length');if(ws.ready)illusion(ws,b[0],b.readInt32BE(1));return true;}

    if([1762,1763,1764,1765].includes(id))return pill(ws,id,b);
    if(id===357||id===354)return capture(ws,id,b);
    const sizes={351:4,352:0,353:4,1760:6,1761:6,1346:9,2080:4,1340:4,1341:5,1342:7,1343:4,1344:5,1345:1,1347:5};
    if(sizes[id]===undefined)return false;
    if(b.length!==sizes[id])throw Error('mount packet length');
    if(!ws.ready)return true;
    const s=init(ws.role);
    if(id===2080){const m=s.list.find(m=>m.id===s.fightId);if(m)combat?.cast(ws,m,b.readInt32BE());return true;}
    if(id===352){s.rideId=0;changed(ws);return true;}
    // The client opens its confirm dialog (which sends u8(1)) only for a real itemId, so a free expansion
    // (slotItem<=0, LOCAL) has to happen on the kind-0 request itself.
    if(id===1345){const r=growth.rules;if(b[0]===0&&r.slotItem>0){send(ws,1353,w=>w.u8(0).u8(s.maxSlot).i32(r.slotItem).u16(r.slotCount));return true;}if(b[0]>1||s.maxSlot>=r.maxSlots){notice(ws,'Chuồng đã đạt giới hạn.');return true;}const err=growth.pay(ws.role,0,[[r.slotItem,r.slotCount]]);if(err)notice(ws,err);else{s.maxSlot++;changed(ws);notice(ws,'Đã mở thêm ô thú cưỡi (miễn phí trên bản local).');send(ws,1353,w=>w.u8(1).u8(s.maxSlot).i32(r.slotItem).u16(r.slotCount));}return true;}
    let mid=b.readInt32BE(),m=s.list.find(m=>m.id===mid);
    // The client sends -1 by itself on long walks; pick a mount that is not out fighting, and stay quiet if none is.
    if(id===351&&mid===-1){m=s.list.find(v=>v.id!==s.fightId);if(!m)return true;}
    if(!m){notice(ws,'Không tìm thấy thú cưỡi của bạn.');return true;}
    if(id===1340){info(ws,m);return true;}
    if(id===351){
      if(!canRide(ws)){notice(ws,'Không thể cưỡi khi đang nhảy, bị khống chế hoặc đã tử vong.');return true;}
      if((ws.role.level||1)<1)return true;
      if(s.fightId===m.id){notice(ws,'Cất thú trợ chiến trước khi cưỡi.');return true;}s.rideId=m.id;changed(ws);return true;
    }
    if(id===353){if(s.rideId===m.id||s.fightId===m.id){notice(ws,'Cất thú cưỡi trước khi thả.');return true;}if(m.gear?.length){notice(ws,'Tháo trang bị thú trước khi thả.');return true;}s.list=s.list.filter(v=>v!==m);save();list(ws);return true;}
    if(id===1343){if(m.god||m.horseId!==12612||m.quality<3){notice(ws,'Cần Long Lân phẩm Thần để tiến hóa Truyền Thuyết.');return true;}if(now()<(s.nextActionAt||0))return true;s.nextActionAt=now()+500;const err=growth.pay(ws.role,50000,[[1227,1]]);if(err)notice(ws,err);else{m.horseId=12662;m.god=true;changed(ws);info(ws,m);}return true;}
    // The client offers this on the quality and savvy tabs too; god aptitude only exists for the four stat tabs.
    if(id===1347){const tab=b[4],i=tab-3;if(tab===1||tab===2){notice(ws,'Tư chất Thần chỉ nâng được ở các mục Công, Thủ, Thân Pháp và Sinh Lực.');return true;}if(!m.god||i<0||i>3||m.apt[i]>=1000){notice(ws,'Chưa đủ điều kiện nâng tư chất Thần.');return true;}if(now()<(s.nextActionAt||0))return true;s.nextActionAt=now()+500;const err=growth.pay(ws.role,1000,[[1227,1]]);if(err)notice(ws,err);else{m.apt[i]=Math.min(1000,m.apt[i]+10);changed(ws);info(ws,m);}return true;}
    if(id===1344){if(b[4]>1||b[4]===1&&s.rideId===m.id){notice(ws,'Cần xuống ngựa trước khi xuất chiến.');return true;}s.fightId=b[4]?m.id:0;changed(ws);return true;}
    if(id===1341){practice(ws,m,b[4]);return true;}
    if(id===1342){if(now()<(s.nextActionAt||0))return true;s.nextActionAt=now()+growth.rules.actionDelayMs;const tab=b[4],res=growthAction(ws,m,tab,b.readInt16BE(5)),err=typeof res==='string'?res:'',fail=res?.fail||'',ok=res?.ok||'';if(!err){changed(ws);info(ws,m);}send(ws,1352,w=>w.i32(m.id).u8(tab).u8(err||fail?0:1).str(err||fail||ok||'Nâng cấp thú cưỡi thành công.'));practice(ws,m,tab);return true;}
    if(id===1760||id===1761){const err=inventory?.mountGear(ws,m,b.readInt16BE(4),id===1760);if(err)notice(ws,err);else{changed(ws);info(ws,m);}return true;}
    notice(ws,'Tính năng thú này chưa có đủ dữ liệu.');return true;
  }
  return {init,handle,list,state,info,use(ws,item){if([1218,1224,9120].includes(item.id)){send(ws,1770,w=>w.i32(item.id));return true;}if(item.id===900020){const s=init(ws.role),m=s.list.find(m=>m.id===s.rideId)||s.list.find(m=>m.id===s.fightId)||s.list[0];if(!m){notice(ws,'Chưa có thú để cho ăn.');return true;}if(m.grade>=growth.rules.maxGrade){notice(ws,'Thú đã đạt cấp tối đa.');return true;}item.count--;growth.gain(m,100);changed(ws);info(ws,m);return true;}return false;},bonuses:bonuses,gain(ws,exp){const s=init(ws.role);const hit=s.list.filter(m=>m.id&&(m.id===s.rideId||m.id===s.fightId));for(const m of hit)if(growth.gain(m,exp)>0){const got=growth.learn(m,[...supportedSkills],'grade',random);if(got)notice(ws,learnText(got));}if(hit.length){save();list(ws);fightState(ws);}},tick(ws){if(ws.mountCapture&&!captureValid(ws,ws.mountCapture))cancel(ws);},login(ws){spawnWild(ws.role.scene);list(ws);state(ws);fightState(ws);send(ws,363,w=>{const ids=[...new Set(wildDefinitions.map(d=>d.cfgId))];w.u16(ids.length);for(const id of ids)w.i32(id);});}};
};
module.exports.init=init;module.exports.ridden=ridden;module.exports.model=model;

// Movement speed (index 8) belongs to riding: a mount out fighting is not ridden, so it adds no speed.
function bonuses(r){const s=init(r),out=Array(9).fill(0),defs=require('./inventory.cjs').itemDefinitions;for(const m of s.list)if(m.id===s.rideId||m.id===s.fightId){const add=(i,v)=>{if(i!==8||m.id===s.rideId)out[i]+=v;};growth.values(m).forEach((v,i)=>add(i,v));for(const it of m.gear){const d=defs.find(d=>d.id===it.id);if(d)for(const [i,k]of [[0,'hp'],[1,'mp'],[2,'sp'],[3,'attack'],[4,'defence'],[5,'crit'],[6,'dodge'],[7,'attackSpeed'],[8,'moveSpeed']])add(i,d[k]||0);for(const o of it.opts||[]){const i=require('./equip-quality.cjs').MOUNT_STAT[o.type];if(i!==undefined)add(i,o.val||0);}}}return out;}
module.exports.bonuses=bonuses;
module.exports.learnable=LEARNABLE;

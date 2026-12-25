// Nhiệm vụ (quests). Protocol decoded from the shipped client, build 7c1bebf98598:
// chunk-2VQ6R7QO (ids, constants, parsers), chunk-BL6TMPPL (quest panel/tracker), main.js (NPC dialog,
// TaskResult chaining, auto-pathing). The client ships no quest table: every definition, text and
// dialog arrives from the server in S 321 TaskInfo, and the client warns when a TaskUpdate arrives
// before its TaskInfo. Definitions therefore live in server/data/tasks.json.
//
// Packets
//   C 300 Talk          i32 npcId                      open the NPC menu (answered with S 320)
//   C 301 Transfer      i32 npcId, i32 func            NPC teleport row (not handled here)
//   C 302 TaskAccept    i32 npcId, i32 taskId
//   C 303 TaskTalk      i32 npcId, i32 taskId          finish a kind-2 "Tìm" objective at that NPC
//   C 304 TaskComplete  i32 npcId, i32 taskId
//   C 305 TaskAbandon   i32 taskId
//   C 306 TaskDebug     u8 op (1 skip, 2 get), i32 taskId   tester buttons; refused
//   C 307 TaskAcceptable (empty)                       client asks once for the acceptable list
//   C 1940 LoopComplete i32 npcId, i32 taskId, i16 slot, i32 mountId, u8 quick   loop-quest hand-in
//                       (quest types 3, 5, 6); handled as C 304, the instant finish (quick 1) is refused
//   C 1941/1942 LoopEasier/LoopRicher i32 taskId       refused
//   S 320 Menu      i32 npcId, i32 bigIcon, i32 shopType, u8 n×{i32 id, str name, u8 kind},
//                   u8 n×{i32 taskId, u8 state}, u8 n×{transfer row}, u8 face, u8 shopNeed
//                   menu task state: 0 nhận (accept), 1 đang làm (doing), 2 giao (hand in), 3 đối thoại (talk)
//   S 321 TaskInfo  the definition below, in field order (see writeInfo)
//   S 322 TaskUpdate i32 id, u8 state, u8 n×i32 counts
//                   state: 0 acceptable, 1 doing, 2 ready, 3 completed (removed), 4 abandoned (removed)
//   S 323 TaskMarks u16 n×{i32 npcId, u8 mark}        head marks 1..4 (effects eid2481/2479/2478/2476)
//   S 324 TaskResult u8 act, i32 taskId, u8 ok, i32 npcId
//                   act: 1 accept, 2 talk, 3 complete, 4 abandon. After act 2/3 with npcId the client
//                   re-sends C 300 and opens the hand-in (act 2) or the follow-up whose premise is the
//                   finished task (act 3), which is how chains continue at the same NPC.
//   S 325 TaskSelf  u8 party
//   S 326 Event     event NPC list (not used)
//
// Catalog schema (server/data/tasks.json: an array of these). Fields marked [wire] are sent in S 321
// exactly as the client parses them; fields marked [server] never leave the server.
// {
//   "id": int32 [wire], "type": u8 [wire] (1 = chính tuyến/main, anything else = phụ tuyến/side),
//   "name": str [wire],
//   "level": u16 [wire]     minimum level to accept,
//   "upLevel": u16 [wire]   maximum level to accept, 0 = none,
//   "endLevel": u16 [wire]  level needed to hand in ("Cấp hoàn thành"), 0 = none,
//   "canAbandon": bool [wire], "premise": int32 [wire] id of the quest that must be completed first, 0 = none,
//   "acceptNpc"/"endNpc": {"id", "name", "sceneId", "sceneName", "x", "y"} [wire],
//   "exp": number [wire], "copper": number [wire],
//   "rewards": [{"id": item id, "count", "party": 0 = everyone or the party id that receives it,
//                "name", "icon"}] [wire], granted through the inventory catalog,
//   "objectives": [{"kind", "id", "need", "name", "sceneId", "sceneName", "x", "y"} [wire],
//                  plus optional [server] fields named per kind below],
//   "publishDes", "unEndDes", "endDes", "targetDes": str [wire] (may hold {link#scene:..,npc:..}..{/link}),
//   "dialogs": [{"type": 1 accept | 2 hand in | 3 talk, "npcId",
//                "pages": [{"speakerId", "speakerName", "speakerIcon", "text", "reply"}]}] [wire],
//   "repeat": "daily" [server, optional]  may be done again the next day (Vietnam, UTC+7, midnight),
//   "source": str [server, optional]      where the definition was captured
// }
// Objective kinds (from the tracker in chunk-BL6TMPPL):
//   1  Đánh bại  kill `need` monsters with cfgId `id` (in sceneId when set).
//   2  Tìm       talk to NPC `id` (C 303). `need` is 1.
//   3  Thu thập  hold `need` of item `id` in the bag; they are taken at hand-in. Optional [server]
//                "drop": {"monsters": [cfgId...], "chance": 0..1} makes those kills drop the item.
//                A drop marked "source":"local" is an invented rule on a captured quest: the item,
//                the monster and the objective point are captured data; which monster drops it and
//                how often are not (16227 and 17843 have no captured drop or seller).
//   8  Bắt       own `need` mounts with horseId `id`.
//   9  Mua       hold `need` of item `id` (name is "a#b#display name"); not taken at hand-in.
//   51 Tích lũy nạp thẻ (recharge). There is no recharge system, so this only moves through event().
//   52, 53       generic condition shown as "name (Hoàn thành/Chưa xong)". Progress through event(),
//                or with the optional [server] "reach": {"sceneId", "x", "y", "radius"} (tiles) when the
//                player stands there.
const fs=require('fs'),path=require('path');
const events=require('../monitoring/event-log.cjs');
const catalogFile=path.join(__dirname,'../../data/tasks.json');
// NEAR matches the client's NPC dialog range (main.js mX = 9, Chebyshev): the dialog stays open up
// to 9 tiles, so accept/talk/hand-in from it must be accepted that far too.
const KINDS=new Set([1,2,3,8,9,51,52,53]),MAX_ACTIVE=30,NEAR=9;
const ACT={accept:1,talk:2,complete:3,abandon:4};
function init(r){return r.tasks ||= {active:{},completed:{}};}
function writeNpc(w,n={}){w.i32(n.id||0).str(n.name||'').i32(n.sceneId||0).str(n.sceneName||'').i16(n.x||0).i16(n.y||0);}
function writeInfo(w,d){
 w.i32(d.id).u8(d.type).str(d.name).u16(d.level).u16(d.upLevel||0).u16(d.endLevel||0).u8(d.canAbandon?1:0).i32(d.premise||0);
 writeNpc(w,d.acceptNpc);writeNpc(w,d.endNpc);w.f64(progression.questExp(d.exp,d.level)).f64(d.copper||0).u8(d.rewards.length);
 for(const v of d.rewards)w.i32(v.id).i32(v.count).u8(v.party||0).str(v.name||'').i32(v.icon||0);
 w.u8(d.objectives.length);for(const v of d.objectives)w.u8(v.kind).i32(v.id).i32(v.need).str(v.name||'').i32(v.sceneId||0).str(v.sceneName||'').i16(v.x||0).i16(v.y||0);
 for(const key of ['publishDes','unEndDes','endDes','targetDes'])w.str(d[key]||'');
 w.u8((d.dialogs||[]).length);for(const v of d.dialogs||[]){w.u8(v.type).i32(v.npcId).u8(v.pages.length);for(const p of v.pages)w.i32(p.speakerId).str(p.speakerName).i32(p.speakerIcon).str(p.text).str(p.reply);}
}
// Throws on a catalog the client could not parse or the server could not run.
function validate(defs){
 if(!Array.isArray(defs))throw Error('tasks: catalog must be an array');
 const ids=new Set(),int=(v,min,max,what)=>{if(!Number.isInteger(v)||v<min||v>max)throw Error(`tasks: ${what} = ${v}`);};
 const npc=(n,what)=>{if(!n||typeof n!=='object')throw Error(`tasks: ${what} missing`);int(n.id,0,2**31-1,what+'.id');int(n.sceneId||0,0,2**31-1,what+'.sceneId');};
 for(const d of defs){
  int(d.id,1,2**31-1,'id');if(ids.has(d.id))throw Error('tasks: duplicate id '+d.id);ids.add(d.id);
  const at=`task ${d.id}`;int(d.type,0,255,at+' type');if(typeof d.name!=='string')throw Error(at+': name');
  for(const k of ['level','upLevel','endLevel'])int(d[k]||0,0,65535,`${at} ${k}`);
  int(d.premise||0,0,2**31-1,at+' premise');npc(d.acceptNpc,at+' acceptNpc');npc(d.endNpc,at+' endNpc');
  if(!Array.isArray(d.rewards)||d.rewards.length>255)throw Error(at+': rewards');
  for(const v of d.rewards){int(v.id,1,2**31-1,at+' reward id');int(v.count,1,2**31-1,at+' reward count');}
  if(!Array.isArray(d.objectives)||d.objectives.length>255)throw Error(at+': objectives');
  for(const v of d.objectives){if(!KINDS.has(v.kind))throw Error(`${at}: objective kind ${v.kind} is not one the client knows`);int(v.id,0,2**31-1,at+' objective id');int(v.need,1,2**31-1,at+' objective need');}
  for(const v of d.dialogs||[]){if(![1,2,3].includes(v.type))throw Error(`${at}: dialog type ${v.type}`);if(!Array.isArray(v.pages))throw Error(at+': dialog pages');}
  if(d.repeat!==undefined&&d.repeat!=='daily')throw Error(`${at}: repeat ${d.repeat}`);
 }
 for(const d of defs)if(d.premise&&!ids.has(d.premise))throw Error(`tasks: task ${d.id} premise ${d.premise} is not in the catalog`);
 return defs;
}
// server/data/tasks.json plus the optional volamcm layer (resolved-data/volamcm-licensed/tasks.json,
// built by scripts/volamcm-import-tasks.cjs). The original catalog wins every id; a layer quest that
// does not validate, repeats an id, or whose premise is missing is dropped, and so is its chain.
function loadCatalog(layer=require('./volamcm-layer.cjs').read('tasks.json')){
 const base=fs.existsSync(catalogFile)?JSON.parse(fs.readFileSync(catalogFile)):[];
 if(!Array.isArray(layer))return base;
 const ids=new Set(base.map(d=>d.id));
 let extra=layer.filter(d=>{try{validate([{...d,premise:0}]);}catch{return false;}return !ids.has(d.id)&&(ids.add(d.id),true);});
 for(let n=-1;n!==extra.length;){n=extra.length;const have=new Set([...base,...extra].map(d=>d.id));extra=extra.filter(d=>!d.premise||have.has(d.premise));}
 return [...base,...extra];
}
// The last Vietnam (UTC+7) midnight at or before t, as the mall, feast, mentor and stall daily limits
// use, so the dailies reset with them whatever the host's timezone.
const VN=7*3600000,DAY=86400000;
function midnight(t){const v=t+VN;return v-((v%DAY)+DAY)%DAY-VN;}
// The loop-quest headers (3001 Nhiệm Vụ Tuần, 3002 Nhiệm Vụ Ngày) carry no objective and no reward:
// their content comes from the client's looptask state (S 1960), which this server does not send.
// Offered as they are, they finish at once and pay nothing, then never come back. LOCAL: such
// empty loop-type (3, 5, 6) definitions stay in the catalog but are never offered until that loop
// system exists.
const placeholder=d=>[3,5,6].includes(d.type)&&!d.objectives.length&&!d.rewards.length&&!d.exp&&!d.copper;
// onComplete(ws, definition) runs after a hand-in is recorded: the side quests whose reward is a
// system rather than an item (508 Ám khí, 509 Cung, 510 Đan điền, all rewards:[]) are paid there.
// A kill objective's captured point can sit far from where its monster actually spawns (Chiến Trường:
// Loạn Quân 111 tiles off). The client's self-play fights around that point, so it would wait forever.
// Points more than AIM_RANGE from every spawn of that monster on that map are moved, as sent to the
// client, to the nearest spawn. LOCAL: only the point moves; the monster and its spawns stay captured.
const AIM_RANGE=15;
function aimAtSpawns(defs,spots){
 const cache=new Map(),at=id=>{if(!cache.has(id))cache.set(id,spots(id)||[]);return cache.get(id);};
 const aim=v=>{
  if(v.kind!==1||!v.sceneId)return v;
  const near=at(v.sceneId).filter(m=>m.cfgId===v.id).map(m=>[Math.max(Math.abs(m.x-v.x),Math.abs(m.y-v.y)),m]).sort((a,b)=>a[0]-b[0])[0];
  return !near||near[0]<=AIM_RANGE?v:{...v,x:near[1].x,y:near[1].y};
 };
 return defs.map(d=>{const objectives=d.objectives.map(aim);return objectives.every((v,i)=>v===d.objectives[i])?d:{...d,objectives};});
}
// A collect objective whose target text says the item comes from beating the quest's own kill target
// ("Nhận được khi đánh bại Thủ Lĩnh Thương Binh") has no captured drop from that monster: the publisher
// drop table names only field monsters elsewhere on the map, while self-play waits at the boss point.
// LOCAL: such an objective gets that kill target as a sure drop, so the boss is spawned again until
// the item is held. Captured drops stay as they are.
function bossDrops(defs){
 return defs.map(d=>{
  const kills=d.objectives.filter(v=>v.kind===1&&v.name&&(d.targetDes||'').includes(v.name));
  const objectives=d.objectives.map(v=>{
   if(v.kind!==3||v.drop?.monsters?.length)return v;
   const k=kills.find(k=>!k.sceneId||!v.sceneId||k.sceneId===v.sceneId);
   return k?{...v,drop:{monsters:[k.id],chance:1,source:'local'}}:v;
  });
  return objectives.every((v,i)=>v===d.objectives[i])?d:{...d,objectives};
 });
}
// Quest EXP is capped by the LOCAL leveling pace (progression.questExp); the panel shows the capped value.
const progression=require('./progression.cjs');
module.exports=function({send,save,scenes,reward,onChange,onComplete=()=>{},inventory,definitions,questDrops=[],spots=()=>[],now=Date.now,random=Math.random}){
 const defs=bossDrops(aimAtSpawns(validate(definitions||loadCatalog()),spots)),dropped=new Set(defs.filter(placeholder).map(d=>d.id));
 const byId=new Map(defs.map(d=>[d.id,d]));
 const notice=(ws,text)=>send(ws,112,w=>w.u8(1).str(text));
 function near(r,id){return scenes.get(r.scene)?.npcs?.find(n=>n.id===id&&Math.max(Math.abs(n.x-r.x),Math.abs(n.y-r.y))<=NEAR);}
 function done(s,d){const t=s.completed[d.id];return !!t&&!(d.repeat==='daily'&&t<midnight(now()));}
 function available(r,d){const s=init(r);return !dropped.has(d.id)&&!s.active[d.id]&&!done(s,d)&&r.level>=(d.level||0)&&(!d.upLevel||r.level<=d.upLevel)&&(!d.premise||!!s.completed[d.premise]);}
 const held=(r,id)=>(r.inventory?.slots||[]).filter(it=>it.id===id&&it.slot>=100).reduce((n,it)=>n+it.count,0);
 function at(r,p){return p&&r.scene===p.sceneId&&Math.max(Math.abs(r.x-p.x),Math.abs(r.y-p.y))<=(p.radius??1);}
 function counts(r,d){const s=init(r).active[d.id];return d.objectives.map((v,i)=>{
  if(v.kind===3||v.kind===9)return Math.min(v.need,held(r,v.id));
  if(v.kind===8)return Math.min(v.need,(r.mounts?.list||[]).filter(m=>m.horseId===v.id).length);
  if(v.reach&&at(r,v.reach)&&s)s.counts[i]=v.need;
  return Math.min(v.need,s?.counts?.[i]||0);
 });}
 const met=(r,d)=>counts(r,d).every((n,i)=>n>=d.objectives[i].need);
 // May be handed in right now (menu row, head mark). The S 322 state does not depend on endLevel:
 // the client shows the "Cấp hoàn thành" line and holds the hand-in back itself.
 function ready(r,d){return r.level>=(d.endLevel||0)&&met(r,d);}
 const talkPending=(r,d,npc)=>{const c=counts(r,d);return d.objectives.some((v,i)=>v.kind===2&&v.id===npc&&c[i]<v.need);};
 // Why the main story is stalled on the character's level, for the notice when Tự chơi goes training:
 // a finished quest whose hand-in level is not reached, else the next main quest that needs a higher level.
 function levelWait(r){const s=init(r),lv=r.level||1;
  for(const id of Object.keys(s.active)){const d=byId.get(Number(id));if(d?.type===1&&lv<(d.endLevel||0)&&met(r,d))return {name:d.name,level:d.endLevel,handin:true};}
  let next=null;for(const d of defs)if(d.type===1&&!s.active[d.id]&&!done(s,d)&&!dropped.has(d.id)&&lv<(d.level||0)&&(!d.premise||!!s.completed[d.premise])&&(!next||d.level<next.level))next=d;
  return next?{name:next.name,level:next.level,handin:false}:null;}
 function stateOf(r,d){return init(r).active[d.id]?(met(r,d)?2:1):0;}
 function* unmet(r){for(const id of Object.keys(init(r).active)){const d=byId.get(Number(id));if(!d)continue;const c=counts(r,d);for(const [i,v]of d.objectives.entries())if(c[i]<v.need)yield v;}}
 // Does an active, unfinished objective ask the player to hold this item?
 // Unfinished objectives of active quests, with how much is done: [{ task, objective, have }].
 function openObjectives(r){const out=[];for(const id of Object.keys(init(r).active)){const d=byId.get(Number(id));if(!d)continue;const c=counts(r,d);for(const [i,v]of d.objectives.entries())if(c[i]<v.need)out.push({task:d,objective:v,have:c[i]});}return out;}
 function needsItem(r,itemId){for(const v of unmet(r))if((v.kind===3||v.kind===9)&&v.id===itemId)return true;return false;}
 // Monster cfgIds whose kills advance an unfinished objective on the role's current scene.
 function targets(r){const out=new Set();for(const v of unmet(r)){
  if(v.sceneId&&v.sceneId!==r.scene)continue;
  if(v.kind===1)out.add(v.id);
  if(v.kind===3){for(const c of v.drop?.monsters||[])out.add(c);for(const q of questDrops)if(q.item===v.id&&q.sceneId===r.scene)out.add(q.cfgId);}
 }return out;}
 function update(ws,d,state){const c=state===0||state>2?d.objectives.map(()=>0):counts(ws.role,d);send(ws,322,w=>{w.i32(d.id).u8(state).u8(c.length);for(const n of c)w.i32(n);});}
 function progressed(ws,d){if(events.enabled)events.emit('quest_progress',ws,{quest:d.id,questName:d.name,counts:counts(ws.role,d),need:d.objectives.map(v=>v.need)});}
 function info(ws,d){send(ws,321,w=>writeInfo(w,d));}
 function marks(ws){const r=ws.role,s=init(r),m=new Map();for(const d of defs){if(s.active[d.id]&&ready(r,d))m.set(d.endNpc.id,2);else if(available(r,d)&&m.get(d.acceptNpc.id)!==2)m.set(d.acceptNpc.id,1);}send(ws,323,w=>{w.u16(m.size);for(const [id,mark]of m)w.i32(id).u8(mark);});}
 // Sends every active or acceptable quest, and removes from the client what is neither any more
 // (an admin edit, a daily reset), since the client only drops a quest on update state 3 or 4.
 function sync(ws){
  const r=ws.role,s=init(r),shown=new Set();
  // A placeholder accepted before it was left out would hold a quest slot for good.
  for(const id of Object.keys(s.active))if(dropped.has(Number(id)))delete s.active[id];
  for(const d of defs)if(s.active[d.id]||available(r,d)){info(ws,d);update(ws,d,stateOf(r,d));shown.add(d.id);}
  for(const id of ws.taskShown||[])if(!shown.has(id)&&byId.has(id))update(ws,byId.get(id),s.completed[id]?3:4);
  ws.taskShown=shown;ws.taskCounts={};marks(ws);
 }
 function result(ws,act,id,ok,npc){send(ws,324,w=>w.u8(act).i32(id).u8(ok?1:0).i32(npc||0));}
 function menu(ws,npc){
  const r=ws.role,s=init(r),rows=[];
  for(const d of defs){
   if(s.active[d.id]){
    if(talkPending(r,d,npc.id))rows.push([d,3]);
    else if(d.endNpc.id===npc.id&&ready(r,d))rows.push([d,2]);
    else if(d.acceptNpc.id===npc.id||d.endNpc.id===npc.id)rows.push([d,1]);
   }else if(d.acceptNpc.id===npc.id&&available(r,d))rows.push([d,0]);
  }
  return rows.slice(0,255);
 }
 function complete(ws,d,npc){
  const r=ws.role,s=init(r);
  if(!s.active[d.id]||npc!==d.endNpc.id||!near(r,npc))return 'Hãy đến đúng NPC trả nhiệm vụ.';
  if(r.level<(d.endLevel||0))return `Cần đạt cấp ${d.endLevel} mới có thể trả nhiệm vụ.`;
  if(!ready(r,d))return 'Chưa hoàn thành mục tiêu nhiệm vụ.';
  const staged=JSON.parse(JSON.stringify(r));
  for(const v of d.objectives){
   if(v.kind!==3)continue;
   let left=v.need;for(const it of staged.inventory?.slots||[])if(it.slot>=100&&it.id===v.id&&left){const n=Math.min(left,it.count);it.count-=n;left-=n;}
   if(left)return 'Không đủ vật phẩm để nộp.';staged.inventory.slots=staged.inventory.slots.filter(it=>it.count>0);
  }
  for(const v of d.rewards){if(v.party&&v.party!==r.party)continue;if(!inventory.grant(staged,v.id,v.count))return 'Túi đồ đã đầy hoặc thiếu định nghĩa vật phẩm thưởng.';}
  if(!Number.isSafeInteger((r.copper||0)+(d.copper||0)))return 'Vượt giới hạn tiền đồng.';
  if(staged.inventory)r.inventory=staged.inventory;
  reward(r,progression.questExp(d.exp,d.level),d.copper||0,'quest');s.completed[d.id]=now();delete s.active[d.id];
  events.emit('quest_complete',ws,{quest:d.id,questName:d.name,exp:d.exp||0,copper:d.copper||0});
  for(const v of d.rewards)if(!v.party||v.party===r.party)events.emit('item',ws,{action:'grant',item:v.id,count:v.count,source:'quest',quest:d.id});
  update(ws,d,3);if(d.rewards.length||d.objectives.some(v=>v.kind===3))inventory.snapshot(ws);onChange(ws);onComplete(ws,d);
  return null;
 }
 const NPC_MENUS=require('../data/npc-menus.cjs').load();
 function handle(ws,id,b){
  // Loop quests (types 3 Hàng ngày, 5 Hàng tuần, 6; the client's looptask module) hand in through C 1940
  // instead of C 304. Without the item/mount pick or the instant finish (u8 quick) it is the same hand-in.
  if(id===1941||id===1942){if(b.length!==4)throw Error('task packet length');if(ws.ready)notice(ws,'Chưa mở đổi độ khó hay phần thưởng nhiệm vụ vòng.');return true;}
  if(id===1940){
   if(b.length!==15)throw Error('task packet length');
   if(!ws.ready)return true;
   if(b[14]){notice(ws,'Chưa mở hoàn thành nhanh nhiệm vụ vòng.');result(ws,ACT.complete,b.readInt32BE(4),false,b.readInt32BE(0));return true;}
   id=304;b=b.subarray(0,8);
  }
  if(![300,302,303,304,305,306,307].includes(id))return false;
  const length=({300:4,302:8,303:8,304:8,305:4,306:5,307:0})[id];if(b.length!==length)throw Error('task packet length');
  if(!ws.ready)return true;const r=ws.role,s=init(r);
  if(id===307){sync(ws);return true;}
  if(id===306){notice(ws,'Không mở lệnh bỏ qua nhiệm vụ.');return true;}
  if(id===300){const npc=near(r,b.readInt32BE());if(!npc)return false;
   const rows=menu(ws,npc);
   // A merchant with no quest rows keeps the shop handler's own menu (inventory.cjs).
   const shop=require('./inventory.cjs').merchantInfo(npc);
   if(!rows.length&&shop)return false;
   for(const [d] of rows)info(ws,d);
   // Function rows (Thủ Khố, Cường hóa, Ghép, Đá Quý...): captured menus first, then the local table (data/npc-menus.cjs).
   // A merchant that also has quest rows keeps its shop row and shopType: otherwise a "buy X" quest
   // (e.g. Mua Thuốc at Lưu Thủ Nghĩa) hides the very shop it needs and can never be finished.
   const funcs=shop?[shop.row,...NPC_MENUS.rows(npc.id)]:NPC_MENUS.rows(npc.id);
   send(ws,320,w=>{w.i32(npc.id).i32(npc.icon||0).i32(shop?shop.shopType:0).u8(funcs.length);for(const f of funcs)w.i32(f.id).str(f.name).u8(f.kind);w.u8(rows.length);for(const [d,st] of rows)w.i32(d.id).u8(st);w.u8(0).u8(1).u8(inventory.shopNeed?.(r,npc)||0);});return true;
  }
  const npc=id===305?0:b.readInt32BE(),tid=b.readInt32BE(id===305?0:4),d=byId.get(tid);
  const act=({302:ACT.accept,303:ACT.talk,304:ACT.complete,305:ACT.abandon})[id];
  const fail=text=>{notice(ws,text);result(ws,act,tid,false,npc);return true;};
  if(!d)return fail('Không tìm thấy nhiệm vụ này.');
  if(id===302){
   if(npc!==d.acceptNpc.id||!near(r,npc)||!available(r,d))return fail('Chưa đủ điều kiện nhận nhiệm vụ.');
   if(Object.keys(s.active).length>=MAX_ACTIVE)return fail(`Chỉ có thể nhận ${MAX_ACTIVE} nhiệm vụ cùng lúc.`);
   s.active[tid]={counts:d.objectives.map(()=>0)};ws.taskShown?.add(tid);update(ws,d,stateOf(r,d));
   events.emit('quest_accept',ws,{quest:tid,questName:d.name});
  }else if(id===305){
   if(!s.active[tid]||!d.canAbandon)return fail('Không thể bỏ nhiệm vụ này.');
   delete s.active[tid];update(ws,d,4);
   events.emit('quest_abandon',ws,{quest:tid,questName:d.name});
  }else if(id===303){
   if(!s.active[tid]||!near(r,npc)||!talkPending(r,d,npc))return fail('Hãy đến đúng NPC của nhiệm vụ.');
   d.objectives.forEach((v,i)=>{if(v.kind===2&&v.id===npc)s.active[tid].counts[i]=v.need;});update(ws,d,stateOf(r,d));
   progressed(ws,d);
  }else{const error=complete(ws,d,npc);if(error)return fail(error);}
  save();result(ws,act,tid,true,npc);sync(ws);return true;
 }
 // Progress from the rest of the game: kind 1 kills (gameplay.cjs passes the monster cfgId), and any
 // other kind a module reports. A kill also rolls the drops of kind-3 objectives that name it.
 function event(ws,kind,id,scene,amount=1){
  const r=ws.role,s=init(r),touched=new Set();let bag=false;
  for(const [tid,t]of Object.entries(s.active)){
   const d=byId.get(Number(tid));if(!d)continue;
   d.objectives.forEach((v,i)=>{
    if(v.kind===kind&&v.id===id&&(!v.sceneId||v.sceneId===scene)&&t.counts[i]<v.need){t.counts[i]=Math.min(v.need,t.counts[i]+amount);touched.add(d);}
    if(kind===1&&v.kind===3&&v.drop?.monsters?.includes(id)&&(!v.sceneId||v.sceneId===scene)&&held(r,v.id)<v.need&&random()<(v.drop.chance??1)&&inventory.grant(r,v.id,1)){bag=true;touched.add(d);events.emit('item',ws,{action:'grant',item:v.id,count:1,source:'quest_drop',quest:d.id});}
   });
  }
  if(bag)inventory.snapshot(ws);
  for(const d of touched){update(ws,d,stateOf(r,d));progressed(ws,d);}
  if(touched.size){save();marks(ws);}
 }
 // Per-tick: objectives counted from owned state (bag, stable, position) change without a packet.
 function refresh(ws){const s=init(ws.role);ws.taskCounts ||= {};let changed=false;for(const id of Object.keys(s.active)){const d=byId.get(Number(id));if(!d)continue;const signature=JSON.stringify([counts(ws.role,d),ready(ws.role,d)]);if(ws.taskCounts[id]!==signature){const known=ws.taskCounts[id]!==undefined;ws.taskCounts[id]=signature;update(ws,d,stateOf(ws.role,d));changed=true;if(known)progressed(ws,d);}}if(changed){save();marks(ws);}}
 return {init,handle,sync,event,refresh,needsItem,targets,openObjectives,levelWait,login(ws){send(ws,325,w=>w.u8(ws.role.party||0));sync(ws);},definitions:defs};
};
module.exports.init=init;module.exports.writeInfo=writeInfo;module.exports.validate=validate;module.exports.KINDS=KINDS;module.exports.loadCatalog=loadCatalog;module.exports.aimAtSpawns=aimAtSpawns;module.exports.bossDrops=bossDrops;

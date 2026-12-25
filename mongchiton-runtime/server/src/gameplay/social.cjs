// Wire layouts follow the original team and social client readers.
module.exports = function ({send,clients,roles,save,scenes,stats,solo=null}) {
  // Team ids come from their own counter: a team outlives its creator's membership, so the creator's id may still be taken.
  const teams=new Map(), invites=new Map(), requests=new Map();let revision=0,teamSeq=0;
  const online=id=>[...clients].find(p=>p.ready&&p.role?.id===id);
  const team=ws=>[...teams.values()].find(t=>t.members.includes(ws.role.id));
  const role=id=>roles().find(r=>r.id===id);
  function read(b){let p=0;const take=n=>{if(p+n>b.length)throw Error('social length');const a=p;p+=n;return a;};return {u8:()=>b.readUInt8(take(1)),u16:()=>b.readUInt16BE(take(2)),u32:()=>b.readUInt32BE(take(4)),i32:()=>b.readInt32BE(take(4)),str:()=>{const n=b.readUInt16BE(take(2));return b.toString('utf8',take(n),p);},end:()=>{if(p!==b.length)throw Error('social length');}};}
  function info(ws){const t=team(ws);send(ws,435,w=>{w.u32(++revision).i32(t?.id??-1).u8(t?.flags?.[0]??1).u8(t?.flags?.[1]??1).u8(t?.flags?.[2]??1).u8(7).str(t?.declare||'').i32(t?.leader||0).u8(t?.members.length||0);for(const id of t?.members||[]){const r=role(id),s=stats(r),on=online(id);w.i32(id).str(r.name).u8(r.party||0).u8(r.head||0).u16(r.level).i32(r.combat?.hp??s.hp).i32(s.hp).str('').i32(r.scene).str(scenes.get(r.scene)?.name||'').i16(r.x).i16(r.y).u8((r.scene===ws.role.scene?1:0)|(on?2:0));}});}
  function sync(t){for(const id of t.members){const p=online(id);if(p)info(p);}}
  function create(ws){let t=team(ws);if(!t){t={id:++teamSeq,leader:ws.role.id,members:[ws.role.id],flags:[1,1,1],declare:''};teams.set(t.id,t);}return t;}
  function leave(ws){const t=team(ws);if(!t)return;t.members=t.members.filter(id=>id!==ws.role.id);if(!t.members.length)teams.delete(t.id);else {if(t.leader===ws.role.id)t.leader=t.members[0];sync(t);}info(ws);}
  function row(w,r){w.u32(r.id).str(r.name).u16(r.level).u8(online(r.id)?1:0).str(online(r.id)?scenes.get(r.scene)?.name||'':'');}
  function add(a,b){a.friends||=[];if(!a.friends.includes(b.id))a.friends.push(b.id);const p=online(a.id);if(p)send(p,402,w=>{w.u8(0);row(w,b);});}
  function handle(ws,id,b){if(!ws.ready)return false;const q=read(b),r=ws.role,t=team(ws);
    if(id===420){q.end();sync(create(ws));}
    else if(id===421){const mode=q.u8(),value=mode===0?q.i32():q.str(),target=mode===0?online(value):[...clients].find(p=>p.ready&&p.role?.name===value);q.end();if(!target||target===ws||team(target))return true;if(require('./settings.cjs').refuses(target.role,require('./settings.cjs').REFUSE.team)){send(ws,112,w=>w.u8(1).str('Người chơi này đã từ chối lời mời tổ đội.'));return true;}const own=create(ws);if(own.leader!==r.id||own.members.length>=7)return true;invites.set(target.role.id+':'+r.id,{team:own.id,until:Date.now()+60000});send(target,437,w=>w.u8(1).i32(r.id).str(r.name).u16(r.level));sync(own);}
    else if(id===423){const target=q.i32();q.end();const own=teams.get(target),leader=own&&online(own.leader);if(leader&&!t&&own.members.length<7){invites.set(own.leader+':'+r.id,{team:own.id,applicant:r.id,until:Date.now()+60000});send(leader,437,w=>w.u8(3).i32(r.id).str(r.name).u16(r.level));}}
    else if(id===422||id===427){const accept=q.u8(),from=q.i32();q.end();const key=r.id+':'+from,inv=invites.get(key);invites.delete(key);if(!accept||!inv||inv.until<Date.now())return true;const own=teams.get(inv.team);const joining=id===427?online(inv.applicant):ws;if(own&&joining&&!team(joining)&&own.members.length<7){own.members.push(joining.role.id);sync(own);}}
    else if(id===424){q.end();leave(ws);}
    else if(id===425||id===426){const target=q.i32();q.end();if(t?.leader===r.id&&target!==r.id&&t.members.includes(target)){if(id===426)t.leader=target;else {t.members=t.members.filter(n=>n!==target);const p=online(target);if(p)info(p);}sync(t);}}
    else if(id===428){const kind=q.u8(),value=q.u8();q.end();if(t&&kind<3){t.flags[kind]=value?1:0;sync(t);}}
    else if(id===429){const text=q.str();q.end();if(t?.leader===r.id){t.declare=text.slice(0,100);sync(t);}}
    else if(id===430){q.end();info(ws);}
    else if(id===431){const page=q.u16();q.end();const all=[...teams.values()],rows=all.slice(Math.max(0,page-1)*20,page*20);send(ws,438,w=>{w.u16(page).u16(Math.max(1,Math.ceil(all.length/20))).u8(7).u8(rows.length);for(const x of rows){const leader=role(x.leader);w.i32(x.id).i32(x.leader).str(leader.name).u16(leader.level).u8(x.members.length).str(x.declare);}});}
    else if(id===432){const page=q.u16(),name=q.str();q.end();const all=[...clients].filter(p=>p.ready&&p!==ws&&p.role.scene===r.scene&&p.role.name.includes(name)),rows=all.slice(Math.max(0,page-1)*20,page*20);send(ws,439,w=>{w.u16(page).u16(Math.max(1,Math.ceil(all.length/20))).u8(rows.length);for(const p of rows)w.i32(p.role.id).str(p.role.name).u16(p.role.level).u8(p.role.party||0).str('').i32(0).str('').u8(0);});}
    else if(id===433){const target=q.i32();q.end();const own=teams.get(target);send(ws,440,w=>{w.i32(target).u8(own?.members.length||0);for(const n of own?.members||[]){const a=role(n);w.i32(n).str(a.name).u16(a.level).u8(a.party||0);}});}
    else if(id===392||id===409){const kind=q.u8(),key=id===392?q.str():q.u32();q.end();const other=id===392?roles().find(a=>a.name===key):role(key);if(!other||other.id===r.id)return true;
      // Kind 2 is the blacklist tab ("Sổ đen"); kind 0 the friend list.
      if(kind===2){r.blacklist||=[];if(!r.blacklist.includes(other.id)){r.blacklist.push(other.id);save();}send(ws,402,w=>{w.u8(2);row(w,other);});return true;}
      if(kind!==0)return true;const p=online(other.id);if(p&&require('./settings.cjs').refuses(other,require('./settings.cjs').REFUSE.friend)){send(ws,112,w=>w.u8(1).str('Người chơi này đã từ chối kết bạn.'));return true;}if(p){requests.set(other.id+':'+r.id,Date.now()+60000);send(p,405,w=>w.u32(r.id).str(r.name).u16(r.level).u8(r.head||0).u8(r.party||0).str(''));}
      // Solo play (data/solo-rules.json offlineConsent, LOCAL): an offline character that may be answered for accepts.
      else if(solo?.consent(ws,other)&&!(r.friends||[]).includes(other.id)){add(r,other);add(other,r);save();send(ws,112,w=>w.u8(1).str(`${other.name} đang ngoại tuyến, đã tự đồng ý kết bạn.`));}}
    else if(id===394){const target=q.u32(),accept=q.u8();q.end();const key=r.id+':'+target,until=requests.get(key);requests.delete(key);const other=role(target);if(accept&&until>Date.now()&&other){add(r,other);add(other,r);save();}}
    else if(id===393){const kind=q.u8(),target=q.u32();q.end();if(kind===0){r.friends=(r.friends||[]).filter(n=>n!==target);send(ws,403,w=>w.u8(0).u32(target));save();}else if(kind===2){r.blacklist=(r.blacklist||[]).filter(n=>n!==target);send(ws,403,w=>w.u8(2).u32(target));save();}}
    // Player search of the add-friend/blacklist window: u16 page,str name -> S415; the client pages by 5 rows.
    else if(id===408){const page=Math.max(1,q.u16()),name=q.str();q.end();const all=name?roles().filter(a=>a.id!==r.id&&a.name.includes(name)):[],rows=all.slice((page-1)*5,page*5);send(ws,415,w=>{w.u16(page).str(name).u8(rows.length);for(const a of rows)w.u32(a.id).str(a.name).u16(a.level||1).u8(a.party||0);});}
    else if(id===407){const kind=q.u8(),flags=q.u8(),token=q.u32(),offset=q.u16(),count=q.u8(),query=q.str();q.end();const all=(kind===0?r.friends||[]:kind===2?r.blacklist||[]:[]).map(role).filter(a=>a&&a.name.includes(query)),rows=all.slice(offset,offset+Math.min(count,64));send(ws,414,w=>{w.u8(kind).u32(token).u8(flags).str(query).u16(all.length).u16(offset).u8(rows.length);for(const a of rows)row(w,a);});}
    else return false;
    return true;
  }
  function presence(ws,isOnline){for(const peer of clients)if(peer.ready&&peer!==ws&&peer.role?.friends?.includes(ws.role.id))send(peer,404,w=>w.u32(ws.role.id).u8(isOnline?1:0).u16(ws.role.level).str(isOnline?scenes.get(ws.role.scene)?.name||'':''));}
  // members(roleId) -> team member ids or []; members(ws) -> team member ids, or [own id] when not in a team.
  const members=x=>{if(typeof x==='number')return [...teams.values()].find(t=>t.members.includes(x))?.members.slice()||[];return team(x)?.members.slice()||[x.role.id];};
  return {handle,info,members,team,login:ws=>{info(ws);presence(ws,true);},tick:ws=>{if(team(ws)&&Date.now()-(ws.socialUpdated||0)>2000){ws.socialUpdated=Date.now();info(ws);}},logout:ws=>{leave(ws);presence(ws,false);}};
};

const {test}=require('node:test');const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');const {once}=require('node:events');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');const {WebSocket}=require('ws');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
function frame(id,body){const b=Buffer.alloc(6+body.length);b.writeUInt16BE(b.length);b.writeInt32BE(id,2);body.copy(b,6);return b;}
async function until(fn){for(let i=0;i<300;i++){if(fn())return;await delay(10);}throw Error('Timed out waiting for packet');}
const u8=v=>Buffer.from([v]);
const i32=v=>{const b=Buffer.alloc(4);b.writeInt32BE(v);return b;};
const str=v=>{const s=Buffer.from(v),n=Buffer.alloc(2);n.writeUInt16BE(s.length);return Buffer.concat([n,s]);};
const say=(channel,text)=>frame(4,Buffer.concat([u8(channel),str(text)]));
const chat=(channel,target,text)=>frame(390,Buffer.concat([u8(channel),str(target),str(text)]));

function reader(packet){
  let p=6;
  return {
    u8:()=>packet.readUInt8(p++),
    u32:()=>{const v=packet.readUInt32BE(p);p+=4;return v;},
    str:()=>{const n=packet.readUInt16BE(p);p+=2+n;return packet.toString('utf8',p-n,p);},
  };
}
const of=(peer,id)=>peer.messages.filter(m=>m.readInt32BE(2)===id);
const nearLines=peer=>of(peer,108).map(m=>{const q=reader(m);return {channel:q.u8(),fromId:q.u32(),from:q.str(),text:q.str()};});
const lines=peer=>of(peer,400).map(m=>{const q=reader(m);return {channel:q.u8(),flags:q.u8(),fromId:q.u32(),from:q.str(),toId:q.u32(),to:q.str(),text:q.str()};});
const notices=peer=>of(peer,112).map(m=>{const q=reader(m);q.u8();return q.str();});

test('chat is routed by channel',{timeout:60000},async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mct-chat-')),port=43881,state=path.join(dir,'state.json');
  let child;const sockets=[];
  const start=async()=>{
    child=spawn(process.execPath,['server/index.cjs'],{env:{...process.env,OPEN_LOGIN:'1',MYSQL_URL:'',REDIS_URL:'',PORT:String(port),STATE_FILE:state,CDN_MISS_LOG:path.join(dir,'miss.json')},stdio:['ignore','pipe','pipe']});
    await once(child.stdout,'data');
  };
  const stop=async()=>{if(child&&child.exitCode===null&&child.signalCode===null){const exit=once(child,'exit');child.kill();await exit;}};
  const api=async(route,body)=>(await fetch(`http://127.0.0.1:${port}/api/${route}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})).json();
  try {
    await start();
    for(const account of ['aa','bb','cc','dd']){
      const {token}=await api('login',{account});
      await api('role/create',{token,name:account,party:1,head:10});
    }
    await stop();
    // Seed what packets cannot set up quickly: a guild (aa, dd), a refuse-whisper setting (cc)
    // and a character in another scene (dd).
    const saved=JSON.parse(await fs.readFile(state,'utf8'));
    const byName=name=>saved.roles.find(r=>r.name===name);
    const member=(name,rank)=>({id:byName(name).id,rank,title:'',gong:0,copper:0,at:Date.now()});
    byName('aa').guildData={id:byName('aa').id,name:'Bang',notice:'',flagName:'',flagImg:0,at:Date.now(),autoJoin:false,copper:0,applies:[],members:[member('aa',1),member('dd',3)]};
    byName('cc').settings={8:1};
    byName('dd').scene=20002;
    await fs.writeFile(state,JSON.stringify(saved));
    await start();

    const peers={};
    for(const name of ['aa','bb','cc','dd']){
      const {token,roles}=await api('login',{account:name}),role=roles[0];
      const ws=new WebSocket(`ws://127.0.0.1:${port}/ws`);sockets.push(ws);await once(ws,'open');
      const messages=[];ws.on('message',m=>messages.push(m));
      const peer=peers[name]={ws,messages,role};
      ws.send(frame(1,Buffer.concat([u8(0),u8(3),str(token),i32(role.id)])));
      await until(()=>of(peer,102).length);
      ws.send(frame(2,i32(name==='dd'?20002:20001)));
      await until(()=>of(peer,116).length);
    }
    const {aa,bb,cc,dd}=peers,all=[aa,bb,cc,dd];
    const clear=()=>{for(const peer of all)peer.messages.length=0;};
    // Sends one packet and returns once every expected receiver has it (and strays had time to land).
    const send=async(packet,id,receivers)=>{clear();aa.ws.send(packet);await until(()=>receivers.every(p=>of(p,id).length));await delay(60);};
    const got=read=>all.map(p=>read(p).length);

    await send(say(0,'gần'),108,[aa,bb,cc]);
    assert.deepEqual(got(nearLines),[1,1,1,0]);
    assert.deepEqual(nearLines(bb)[0],{channel:0,fromId:aa.role.id,from:'aa',text:'gần'});

    await send(say(1,'x'.repeat(400)),108,all);
    assert.deepEqual(got(nearLines),[1,1,1,1]);
    assert.equal(nearLines(dd)[0].channel,1);
    assert.equal(nearLines(dd)[0].text.length,300);

    await send(chat(2,'dd','mật'),400,[aa,dd]);
    assert.deepEqual(got(lines),[1,0,0,1]);
    const whisper={channel:2,flags:0,fromId:aa.role.id,from:'aa',toId:dd.role.id,to:'dd',text:'mật'};
    assert.deepEqual(lines(aa)[0],whisper);
    assert.deepEqual(lines(dd)[0],whisper);

    for(const [target,pattern] of [['cc',/từ chối/],['nobody',/không trực tuyến/],['aa',/chính mình/]]){
      await send(chat(2,target,'hi'),112,[aa]);
      assert.match(notices(aa)[0],pattern);
      assert.deepEqual(got(lines),[0,0,0,0]);
    }

    await send(chat(4,'','bang'),400,[aa,dd]);
    assert.deepEqual(got(lines),[1,0,0,1]);
    assert.equal(lines(dd)[0].channel,4);

    await send(chat(3,'','đội'),112,[aa]);
    assert.match(notices(aa)[0],/tổ đội/);
    assert.deepEqual(got(lines),[0,0,0,0]);

    clear();
    aa.ws.send(frame(421,Buffer.concat([u8(0),i32(bb.role.id)])));
    await until(()=>of(bb,437).length);
    bb.ws.send(frame(422,Buffer.concat([u8(1),i32(aa.role.id)])));
    await until(()=>of(bb,435).length);
    await send(chat(3,'','đội'),400,[aa,bb]);
    assert.deepEqual(got(lines),[1,1,0,0]);
    assert.equal(lines(bb)[0].channel,3);

    await send(chat(6,'','loa'),400,all);
    assert.deepEqual(got(lines),[1,1,1,1]);

    // Channels the client never sends on a packet are not relayed.
    clear();
    aa.ws.send(say(5,'giả hệ thống'));
    aa.ws.send(chat(5,'','giả hệ thống'));
    await delay(150);
    assert.deepEqual(got(nearLines),[0,0,0,0]);
    assert.deepEqual(got(lines),[0,0,0,0]);
  } finally {
    for(const ws of sockets)ws.terminate();
    await stop();
    await fs.rm(dir,{recursive:true,force:true});
  }
});

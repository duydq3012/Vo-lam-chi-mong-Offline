const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs');
const {World}=require('../src/world/world.cjs');
const {CollisionMaps}=require('../src/map/collision.cjs');
const {Writer}=require('../src/network/codec.cjs');
const {reward,requiredExp}=require('../src/gameplay/progression.cjs');
test('EXP carries over multiple levels and respects level cap',()=>{
 const r={level:1,exp:90,free:10,copper:0};
 assert.equal(reward(r,requiredExp(1)+requiredExp(2)+10,20),2);
 assert.equal(r.level,3);assert.equal(r.exp,100);assert.equal(r.free,20);assert.equal(r.copper,20);
 r.level=200;reward(r,1e9,0);assert.equal(r.level,200);assert.equal(r.exp,requiredExp(200));
});
test('only original monsters spawn with correct resources; kills reward once and update level packets',()=>{
 const scenes=new Map(fs.readdirSync('resolved-data/scene').map(f=>{const s=JSON.parse(fs.readFileSync('resolved-data/scene/'+f));return [s.id,s];}));
 const collision=new CollisionMaps(scenes,'resolved-data/map'),world=new World({enter:()=>{},leave:()=>{}}),packets=[];
 const ws={ready:true,role:{id:100001,level:1,exp:90,party:1,head:10,scene:20001,x:85,y:92}};
 const game=require('../src/gameplay/gameplay.cjs')({send:(p,id,fn)=>{const w=new Writer();fn(w);packets.push({id,b:w.bytes()});},clients:new Set([ws]),world,collision,scenes,save:()=>{}});
 try {
  game.init(ws.role);
  const original=require('../../resolved-data/original-monsters.json');
  for(const [id] of scenes){
    if(!collision.maps.has(id))continue;
    game.dummy({role:{scene:id}});
    const mobs=[...world.instance(id).entities.values()].filter(e=>e.actor);
    assert.equal(mobs.length,require('../src/gameplay/monsters.cjs').spawns(id,collision.maps.get(id)).length);
    for(const e of mobs){
      assert.equal(collision.maps.get(id).solid(e.x,e.y),false);
      const reference=require('../../resolved-data/volamcm/monster-models.json')[e.actor.cfgId];
      assert.ok(Object.values(original.scenes).flat().some(row=>row.cfgId===e.actor.cfgId&&row.model===e.actor.model&&row.name===e.actor.name)||(reference?.avatarId===e.actor.model&&reference?.name===e.actor.name));
      if(e.actor.placement==='reference-pack')assert.ok(require('../../resolved-data/volamcm/monster-points.json')[id].some(p=>p.monsterId===e.actor.cfgId));
      if(e.actor.placement==='local-walkable')assert.ok(require('../../resolved-data/original-monster-spots.json').spots.some(s=>s.sceneID===id&&s.monsterID===e.actor.cfgId&&s.monsterName===e.actor.name));
      const w=new Writer();e.write(w);const bytes=w.bytes(),offset=7+Buffer.byteLength(e.actor.name);
      assert.equal(bytes.readInt32BE(offset),e.actor.cfgId);assert.equal(bytes.readInt32BE(offset+4),e.actor.model);
      assert.notEqual(e.actor.model,143);
      const spot=require('../../resolved-data/original-monster-spots.json').spots.find(s=>s.sceneID===id&&s.monsterID===e.actor.cfgId);
      if(spot)assert.ok(mobs.filter(other=>other.actor.cfgId===e.actor.cfgId).length<=spot.count);
    }
  }
  assert.ok([...world.instance(20002).entities.values()].every(e=>e.actor.name.endsWith('Vệ')&&!e.actor.exp),'Tương Dương has only original guards with no farming rewards');
  assert.equal(world.instance(20001).entities.has(500001),false,'no invented training NPC in original map');
  const mob=[...world.instance(20001).entities.values()].find(e=>e.actor.exp);
  ws.role.x=mob.x;ws.role.y=mob.y;ws.entity={id:ws.role.id,scene:20001,x:mob.x,y:mob.y,peer:ws};world.add(ws.entity);
  const count=world.instance(20001).entities.size;game.dummy(ws);assert.equal(world.instance(20001).entities.size,count);
  const expected={level:ws.role.level,exp:ws.role.exp,free:ws.role.free,copper:ws.role.copper};reward(expected,mob.actor.exp,mob.actor.copper);
  mob.actor.hp=1;const b=Buffer.alloc(4);b.writeUInt32BE(mob.id);game.handle(ws,6,b);
  // The kill pays exactly what progression.reward gives (the LOCAL leveling curve decides whether it levels up).
  assert.equal(mob.actor.hp,0);assert.equal(ws.role.level,expected.level);assert.equal(ws.role.exp,expected.exp);assert.equal(ws.role.free,expected.free);
  const copper=ws.role.copper;game.handle(ws,6,b);assert.equal(ws.role.copper,copper);
  assert.ok(packets.some(p=>p.id===113&&p.b.readUInt16BE()===expected.level&&p.b.readDoubleBE(10)===requiredExp(expected.level)));
 } finally {game.effects.close();game.jump.close();}
});
test('catalog-backed packs use verified models and fill only declared original map membership',()=>{
 const original=require('../../resolved-data/original-monsters.json');
 const fs=require('node:fs'),{Grid}=require('../src/map/collision.cjs'),{spawns}=require('../src/gameplay/monsters.cjs');
 const scene=require('../../resolved-data/scene/20173.json'),grid=new Grid(fs.readFileSync('resolved-data/map/'+scene.pathName+'.vmap'));
 const rows=spawns(scene.id,grid),spots=require('../../resolved-data/original-monster-spots.json').spots.filter(s=>s.sceneID===scene.id);
 assert.equal(new Set(rows.map(r=>r.id)).size,rows.length);
 for(const spot of spots){
  const template=Object.values(original.scenes).flat().find(r=>r.cfgId===spot.monsterID&&r.level===spot.level&&r.name===spot.monsterName);
  if(!template)continue;
  const pack=rows.filter(r=>r.cfgId===spot.monsterID);assert.equal(pack.length,spot.count);
  assert.ok(pack.every(r=>r.model===template.model&&!grid.solid(r.x,r.y)));
 }
 assert.equal(spawns(20028,grid).length,0,'no random monsters in an undeclared safe interior');
});

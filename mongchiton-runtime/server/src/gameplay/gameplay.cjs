const {selectTargets,mayHit}=require('../combat/targets.cjs');
const timing=require('../combat/timing.cjs');
const { support, attackSkill, learned } = require("./skill-rules.cjs");
const definitions = require("../../data/skills.json");
const { requiredExp, reward } = require("./progression.cjs");
const events = require("../monitoring/event-log.cjs");
const ledger = require("../monitoring/economy.cjs");
const itemBuffRules = require("./item-buffs.cjs");
const DUMMY_MAX_HP = 2_000_000_000;
const { passiveStats, drainAmount, level: skillLevel } = require("../combat/skill-stats.cjs");
const combatPower = require("./combat-power.cjs");
// S109 Attack in the client's field order (attacker, target, skill, dmg, flags, hp).
const { writeAttack, FLAG: HIT } = require("../combat/attack-packet.cjs");
const hitRoll = require("../combat/hit-roll.cjs");
const byId = new Map(definitions.map((d) => [d.id, d]));
// MP cost of the Giáng Long chưởng tiers (88001-88003, gl18.cjs), which have no skill-runtime
// rule: the original client's tooltip formula, chunk-YK442HTZ `ut` = round(10 + res.depValue *
// level / 10) (the client uses it when the server's mpCost is 0). The chưởng's level is the thức
// count, so 16..21 (88001), 106..146 (88002), 1054 (88003). S211 sends it and a cast charges it,
// so the tooltip and the deduction agree. null for every other skill.
const CHUONG = new Set(require("./gl18.cjs").rows.map((v) => v.skill).filter(Boolean));
const chuongMp = (id, level) =>
  CHUONG.has(id) ? Math.round(10 + ((byId.get(id)?.depValue || 0) * (level || 0)) / 10) : null;
module.exports = function gameplay({ send, clients, save, world, collision, roles = () => [...clients].map(p=>p.role).filter(Boolean), scenes = new Map(), transfer, landing = () => null, trainingDummy = !scenes.size, createRole = null, random = Math.random }) {
  const dummies = new Map();
  // Monsters are kept per world place: the scene ID, or a private dungeon copy (instances.cjs).
  const where = ws => ws.place?.scene === ws.role.scene ? ws.place.key : ws.role.scene;
  // Item grants by a system, recorded in the event log with their source.
  const grantAs = source => (r, id, n, bind, mint) => {
    const ok = inventory.grant(r, id, n, bind, mint);
    if (ok) events.emit('item', r, { action: 'grant', item: id, count: n, source });
    return ok;
  };
  const combo = require("./pve-combo.cjs").createCombo({send,changed:ws=>{
    if(ws.entity)for(const peer of world.observers(ws.entity))
      send(peer,116,w=>{w.u32(ws.role.id);require('./appearance.cjs').write(w,ws.role);});
  }});
  const { Effects, acupoint } = require("../combat/effects.cjs");
  const effects = new Effects({ send, world, onPulse: (entity,e,elapsed) => {
    if(itemBuffRules.recover(entity.peer,e,elapsed,{stats,mana})){sheet(entity.peer);self(entity.peer);jump.state(entity.peer);send(entity.peer,212,w=>w.i32(entity.peer.role.combat.mp??stats(entity.peer.role).mp).i32(stats(entity.peer.role).mp));save();return;}
    // Damage-over-time on a PLAYER victim (poison 53012, ám khí 5003-5006, etc.): the monster branch
    // below has no actor for a player, so route it through pvp.dot, which respects PK rules. (Bug fix.)
    if(entity.peer){if((e.perSecond||e.dps)&&pvp.dot(entity,e,elapsed)&&e.anqi){const by=online(e.sourceId);if(by)weapon.counted(by,'pvp');}return;}
    const actor=entity.actor;
    if(!actor || actor.hp<=0)return;
    // Ám khí damage-over-time (weapon.cjs buffSpec): HP per second from the shot, sent as S109 with the
    // DOT flag (the client's landDot) so the tick shows like the original's.
    if(e.dps){
      const exact=(e.fractionalDamage||0)+e.dps*elapsed/1000,damage=Math.min(actor.hp,Math.floor(exact));
      e.fractionalDamage=exact-Math.floor(exact);if(damage<=0)return;actor.hp-=damage;
      for(const peer of world.observers(entity)){send(peer,109,w=>writeAttack(w,{attacker:e.sourceId||0,target:entity.id,skill:e.id,dmg:damage,flags:HIT.DOT,hp:actor.hp}));send(peer,110,w=>w.u32(entity.id).i32(actor.hp).i32(actor.maxHp||DUMMY_MAX_HP));}
      if(actor.hp===0){const by=online(e.sourceId);if(by&&e.anqi&&actor.cfgId)weapon.counted(by,'kill');killed(actor,e.sourceId||0);}
      save();return;
    }
    const exact=(e.fractionalDamage||0)+(actor.maxHp||DUMMY_MAX_HP)*e.perSecond*elapsed/1000;
    const damage=Math.min(actor.hp,Math.floor(exact));e.fractionalDamage=exact-Math.floor(exact);
    actor.hp-=damage;
    for(const peer of world.observers(entity)) send(peer,110,w=>w.u32(entity.id).i32(actor.hp).i32(actor.maxHp||DUMMY_MAX_HP));
    if(actor.hp===0) killed(actor,e.sourceId||0);
    save();
  }, onChange: entity => {
    if(entity.peer){const ws=entity.peer;ws.role.combat.hp=Math.min(currentHp(ws.role),stats(ws.role).hp);mana(ws);jump.pp(ws);sheet(ws);self(ws);send(ws,614,w=>w.u16(movementSpeed(ws)));jump.state(ws);save();}
  } });
  const { SkillRuntime } = require("../combat/skill-runtime.cjs");
  const runtime = new SkillRuntime({ effects, definitions: byId, random, knock:(caster,target,distance) => {
    const dx=Math.sign(target.x-caster.x),dy=Math.sign(target.y-caster.y);
    const x=target.x+dx*distance,y=target.y+dy*distance;
    if((!dx&&!dy)||!collision?.canStep(target.scene,target.x,target.y,x,y))return false;
    world.move(target,x,y);
    if(target.actor){target.actor.x=x;target.actor.y=y;}
    if(target.peer){target.peer.role.x=x;target.peer.role.y=y;save();}
    for(const peer of world.observers(target))send(peer,217,w=>w.u32(target.id).i16(x).i16(y).u8(0));
    return true;
  } });
  const jump = new (require("../movement/jump.cjs").Jump)({send,world,collision,stats,effects,save,speed:movementSpeed});
  const status = (r,id) => (r.combat?.effects?.[id]?.until||0)>Date.now();
  // 53021 and the ám khí status 5001 "Ám Khí Trì" (its 0.7 is a LOCAL value, weapon.cjs) slow walking.
  function movementSpeed(ws) {const api=require('./mounts.cjs');return Math.floor((150+api.bonuses(ws.role)[8])*(status(ws.role,53021)||status(ws.role,5001)?.7:1));}
  const online = id => id ? [...clients].find(p => p.ready && p.role?.id === id) : undefined;
  // Càn Khôn Đại Nã Di (58005, SkillRuntime.redirect) moves a hit onto "người chơi khác ở phạm vi 10 ô":
  // the other players in the victim's place, nearest first; only ones the victim may attack (PK rules) count.
  function redirectCandidates(victim) {
    if(!victim?.entity||!skillLevel(victim.role,58005))return [];
    const r=victim.role,place=victim.entity.place??r.scene;
    return [...clients].filter(p=>p!==victim&&p.ready&&p.role&&p.entity&&p.role.scene===r.scene&&(p.entity.place??p.role.scene)===place&&!jump.flying(p))
      .map(p=>({peer:p,role:p.role,distance:Math.max(Math.abs(p.role.x-r.x),Math.abs(p.role.y-r.y)),alive:currentHp(p.role)>0,validEnemy:pvp.reason(victim,p)===""}))
      .sort((a,b)=>a.distance-b.distance);
  }
  const monsterAI=require('./monster-ai.cjs')({world,collision,effects,send,
    alive:ws=>currentHp(ws.role)>0,
    hurt:(ws,d)=>{
      if(jump.flying(ws))return;
      // Né: the player's dodge against the monster's level (hit-roll.cjs); a miss lands nothing.
      if(hitRoll.dodged({dodge:stats(ws.role).dodge,attackerLevel:d.level,random})){
        const hp=currentHp(ws.role);
        for(const peer of world.observers(ws.entity))send(peer,109,w=>writeAttack(w,{attacker:d.id,target:ws.role.id,skill:50000,dmg:0,flags:HIT.MISS,hp}));
        return;
      }
      const damage=Math.max(1,Math.floor(12+(d.level||1)*3-stats(ws.role).def*.2));
      // Càn Khôn Đại Nã Di (58005): the hit may move onto another player within 10 tiles.
      const moved=runtime.redirect(ws.role,redirectCandidates(ws),damage);
      if(moved)ws=moved.target.peer;
      const before=currentHp(ws.role),hp=Math.max(0,before-damage);
      ws.role.combat.hp=hp;ws.role.combat.inCombatUntil=Date.now()+10000;
      for(const peer of world.observers(ws.entity)){
        send(peer,109,w=>writeAttack(w,{attacker:d.id,target:ws.role.id,skill:50000,dmg:before-hp,hp}));
        send(peer,110,w=>w.u32(ws.role.id).i32(hp).i32(stats(ws.role).hp));
        if(hp===0)send(peer,111,w=>w.u32(ws.role.id).u32(d.id));
      }
      if(hp===0)afkDied(ws,{id:d.id,name:d.name});
      self(ws);resources(ws);save();
    },
  });
  function killed(d,killer) {
    if(d.respawning)return;d.respawning=true;effects.clear(d.entity);
    broadcast(d,111,w=>w.u32(d.id).u32(killer));
    if (d.exp) {
      const ws = [...clients].find(peer => peer.ready && peer.role?.id === killer && peer.role.scene === d.entity.scene);
      if (ws) {
        combo.kill(ws,d.id);
        tasks.event(ws,1,d.cfgId||d.id,d.entity.scene);
        mounts.gain(ws,require("../../data/mount-rules.json").killExp);
        const gainedExp = d.exp * itemBuffRules.expMultiplier(ws.role);
        if (events.enabled) events.emit('kill', ws, { cfgId: d.cfgId || 0, monster: d.name, level: d.level, exp: gainedExp, copper: d.copper });
        const levels = reward(ws.role, gainedExp, d.copper, 'monster');
        troChien.killed(ws, d, gainedExp);
        welfare.count(ws, 'kill');
        if (levels) { ws.role.combat.hp = stats(ws.role).hp; ws.role.combat.mp = stats(ws.role).mp; state(ws); }
        sheet(ws); self(ws);
        notice(ws, `Hạ ${d.name}: +${gainedExp} EXP, +${d.copper} đồng.${levels ? ` Đạt cấp ${ws.role.level}, +${levels * 5} điểm tiềm năng!` : ""}`);
        drops.killed(ws, d);
        save();
      }
    }
    activity.killed(d,killer);
    if(d.arenaBot){arena.botDown(d,killer);return;}
    if(d.dungeon!==undefined){instances.killed(d);return;}
    const timer=setTimeout(()=>{
      // The client removes monster corpses after 3 seconds. S115 only revives
      // an entity still in its cache, so respawn needs a full AOI leave/enter.
      world.remove(d.entity);
      d.hp=d.maxHp||DUMMY_MAX_HP;d.respawning=false;d.ai=null;
      d.x=d.spawnX;d.y=d.spawnY;d.entity.x=d.x;d.entity.y=d.y;
      world.add(d.entity);
    },5000);timer.unref();
  }
  const autoSpot = require("./auto-spot.cjs")({ collision, isBoss: d => drops.isBoss(d) });
  const auto = require("./auto.cjs").createAuto({
    send,
    save,
    definitions,
    targets: (ws) => {
      return [...(dummies.get(where(ws))?.values() || [])].filter(d =>
        !d.respawning && (!ws.entity?.visible || ws.entity.visible.has(d.entity)));
    },
    cast: (ws, id, b) => {autoCasting=true;let ok;try{ok=handle(ws,id,b);}finally{autoCasting=false;}const skill=ws.role.autoConfig?.mountSkill;if(id===200&&skill>0){const packet=Buffer.alloc(4);packet.writeInt32BE(skill);mounts.handle(ws,2080,packet);}return ok;},
    mana,
    needsHealing: (ws) => currentHp(ws.role) < stats(ws.role).hp,
    supply,
    loot: (ws, c, a, t) => drops.autoPick(ws, c, a, t),
    // Private dungeon copies are left alone: there the client is told to fight where it stands.
    spot: ws => where(ws) === ws.role.scene ? autoSpot(ws.role) : null,
    questTargets: ws => tasks.targets(ws.role),
    isBoss: d => drops.isBoss(d),
    finished: ws => comeBack(ws),
  });
  // Death while fighting. With "Chết thì hồi sinh tại chỗ bằng Hoa Hồng" (isAutoUseFlower) ticked, a role
  // that was in auto-combat stands up in place (paying the rose the normal revive asks for) and fights on.
  // LOCAL: the revive waits FLOWER_REVIVE_MS so the client shows the death first.
  const FLOWER_REVIVE_MS=3000;
  function afkDied(ws,killer){
    const fighting=!!ws.auto,c=ws.role.autoConfig;
    auto.stop(ws);meditation.stop(ws);death.died(ws,killer);troChien.died(ws);
    if(!fighting||!c?.isAutoUseFlower)return;
    const timer=setTimeout(()=>{
      if(ws.readyState!==1||!death.dead(ws)||!death.revive(ws,0))return;
      auto.handle(ws,1121,Buffer.from([1]));
    },FLOWER_REVIVE_MS);timer.unref?.();
  }
  // "Đóng tự đánh, về thành ngồi" (isAfkOverComeback): back to town, then sit once the scene is up.
  // LOCAL: the town is Tương Dương, or the starter map below Tương Dương's level limit.
  function comeBack(ws) {
    const r = ws.role;
    if (currentHp(r) <= 0 || where(ws) !== r.scene || arena.inArena(ws) || duel.inDuel(ws) || (r.combat.pvpUntil || 0) > Date.now()) return;
    const town = autoSpot.open(death.TOWN, r.level) ? death.TOWN : 20001;
    if (r.scene !== town && !transfer?.(ws, town)) { notice(ws, "Chưa thể về thành lúc này."); return; }
    ws.sitIn = town;
  }
  const death = require("./death.cjs")({send,world,stats,save,landing,notice,
    transfer:(ws,scene)=>transfer?.(ws,scene),stay:ws=>arena.inArena(ws)||duel.inDuel(ws),
    refresh:(ws,bag)=>{self(ws);sheet(ws);resources(ws);if(bag)inventory.snapshot(ws);}});
  const guild = require("./guild.cjs")({send,clients,roles,save,changed:ws=>{self(ws);inventory.snapshot(ws);}});
  // Solo play: offline consent, stand-ins and arena bots. Every rule is in data/solo-rules.json (LOCAL).
  const solo = require("./solo.cjs")({clients,roles,save,createRole,init:r=>init(r)});
  const social = require("./social.cjs")({send,clients,roles,save,scenes,stats,solo});
  // Tỷ võ (1v1 consent duel): server-driven, no real death (death-notice mode 3 then revive in place).
  const duel = require("./duel.cjs")({send,clients,world,save,notice,hp:r=>currentHp(r),maxHp:r=>stats(r).hp,
    placeKey:ws=>where(ws),revive:ws=>death.revive(ws,0,true),
    restore:ws=>{const r=ws.role;r.combat.hp=stats(r).hp;r.combat.mp=stats(r).mp;delete r.combat.inCombatUntil;
      if(ws.entity)for(const peer of world.observers(ws.entity))send(peer,110,w=>w.u32(r.id).i32(r.combat.hp).i32(stats(r).hp));self(ws);resources(ws);}});
  const pvp = require("./pvp.cjs")({send,clients,world,scenes,roles,save,notice,members:id=>social.members(id),
    hp:r=>currentHp(r),maxHp:r=>stats(r).hp,locked:ws=>arena.pkLocked(ws),def:r=>stats(r).def,flying:ws=>jump.flying(ws),
    duelOpp:(ws,id)=>duel.isOpp(ws,id),duelMatch:(ws,peer)=>duel.inMatch(ws,peer),onDuelDeath:peer=>duel.onDeath(peer),
    arenaMatch:(ws,peer)=>arena.inArena(ws)&&arena.inArena(peer),arenaFoe:(ws,peer)=>arena.foe(ws,peer),
    died:(ws,killer,mode=0)=>{auto.stop(ws);meditation.stop(ws);death.died(ws,killer,mode);
      const by=[...clients].find(p=>p.ready&&p.role?.id===killer.id);troChien.died(ws);if(by)events.emit('player_kill',by,{victim:ws.role.id,victimName:ws.role.name,mode});if(by){troChien.pkDied(ws,by);troChien.pkKilled(by,ws);}if(by&&!arena.kill(by,ws))huashan.kill(by,ws);},refresh:ws=>{self(ws);resources(ws);sheet(ws);}});
  const meditation = require("./meditation.cjs")({send,world,auto,notice,
    allowed: ws => currentHp(ws.role)>0 && !jump.flying(ws) && !effects.blocked(ws.entity)
      && !require('./mounts.cjs').ridden(ws.role)
      && !((collision?.maps?.get(ws.role.scene)?.cells[ws.role.y*collision.maps.get(ws.role.scene).w+ws.role.x]||0)&8),
  });
  const itemBuffs = itemBuffRules.create({effects,stats,mana,save});
  const inventory = require("./inventory.cjs")({
    send,
    save,
    stats,
    mana,
    self,
    sheet,
    // Items that open a panel or grant a weapon, tried before the generic buff rules.
    useMount:(ws,item)=>mounts.use(ws,item)||tuteng.use(ws,item)||weapon.use(ws,item)||dck.use(ws,item)||luckycard.use(ws,item)||squirrel.use(ws,item)||meridian.use(ws,item),
    // A bow / Động Tiêu (kind 2, position 19) activated from the bag arrives as C261 equip.
    useWeapon:(ws,item)=>weapon.use(ws,item),
    useBuff: (ws,item,def,desc,count,notice) => require('../movement/jump-appearance.cjs').use(ws,item,count,{notify:notice,save,changed:syncJumpAppearance}) || itemBuffs.use(ws,item,def,desc,count,notice),
    transfer,
    resources,
    // Skill books (kind 5): grant the skill at level 1 and refresh the skill panel.
    learnSkill: (ws, id) => { ws.role.known[id] ||= { level: 1, slot: 0 }; state(ws); },
    guildGong: r => guild.gong(r),
    needsItem: (r, id) => tasks.needsItem(r, id),
    // Tu Đơn (drugType 12) from the bag: same level-up handling as a kill's EXP.
    gainExp: (ws, exp) => {
      const levels = reward(ws.role, exp, 0, 'pill');
      if (levels) { ws.role.combat.hp = stats(ws.role).hp; ws.role.combat.mp = stats(ws.role).mp; state(ws); }
      sheet(ws); self(ws);
      return levels;
    },
    // Chân Khí Đơn (drugType 14): S1210 carries the chân khí bar.
    info: ws => info(ws),
    // Gear with a known model changes the S116 look (appearance.cjs gearLooks).
    look: ws => { const look = w => { w.u32(ws.role.id); require('./appearance.cjs').write(w, ws.role); }; if (ws.entity) for (const peer of world.observers(ws.entity)) send(peer, 116, look); else send(ws, 116, look); },
    // Publisher-authoritative per-scene shop lists when the optional layer is present, plus the LOCAL
    // level 80-120 rows (server/data/local-shop-items.json; docs/PUBLISHER-DATA.md).
    publisherShops: require("../data/shops.cjs").shops,
  });
  const meridian = require("./meridian.cjs")({
    send,
    save,
    onChange: (ws) => {
      sheet(ws);
      self(ws);
      inventory.snapshot(ws);
      if(ws.entity)for(const peer of world.observers(ws.entity))send(peer,116,w=>{w.u32(ws.role.id);require("./appearance.cjs").write(w,ws.role)});
    },
  });
  const mounts = require("./mounts.cjs")({send,save,world,speed:movementSpeed,
    inventory,combat:require("./mount-combat.cjs")({send,world,stats,
      targets:ws=>dummies.get(where(ws))?.values()||[],
      canAct:ws=>ws.ready&&!jump.flying(ws)&&!effects.blocked(ws.entity)&&currentHp(ws.role)>0,
      heal:(ws,id,n)=>{if(id===55001){if(!grantAs('mount')(ws.role,900025,1)){notice(ws,'Túi đầy, không thể nhận sữa ngựa.');return;}inventory.snapshot(ws);}else if(id===55006)ws.role.combat.mp=Math.min(stats(ws.role).mp,mana(ws)+n);else if(id===55007)ws.role.combat.pp=Math.min(stats(ws.role).pp,jump.pp(ws)+n);else ws.role.combat.hp=Math.min(stats(ws.role).hp,currentHp(ws.role)+n);resources(ws);self(ws);save();},
      hurt:(ws,d,id,n)=>{monsterAI.engage(d,ws);n=Math.min(combo.damage(ws,d,n),d.hp);d.hp-=n;broadcast(d,109,w=>writeAttack(w,{attacker:ws.role.id,target:d.id,skill:id,dmg:n,hp:d.hp}));broadcast(d,110,w=>w.u32(d.id).i32(d.hp).i32(d.maxHp));if(d.hp===0)killed(d,ws.role.id);save();}
    }),
    wildDefinitions:(()=>{const fs=require('fs'),p=require('path').join(__dirname,'../../data/wild-mounts.json'),local=fs.existsSync(p)?JSON.parse(fs.readFileSync(p)):[];const grid=collision?.maps?.get(20030);const horses=require('./monsters.cjs').allSpawns(20030,grid).filter(row=>require('./wild-horses.cjs').horseId(20030,row.cfgId)).map(row=>({entityId:row.id,scene:20030,cfgId:row.cfgId,horseId:require('./wild-horses.cjs').horseId(20030,row.cfgId),model:row.model,x:row.x,y:row.y}));return [...local,...horses];})(),
    canRide:ws=>!jump.flying(ws)&&!effects.blocked(ws.entity)&&currentHp(ws.role)>0,
    onChange:ws=>{sheet(ws);self(ws);resources(ws);jump.state(ws);send(ws,614,w=>w.u16(movementSpeed(ws)));if(ws.entity)for(const peer of world.observers(ws.entity)){send(peer,116,w=>{w.u32(ws.role.id);require("./appearance.cjs").write(w,ws.role)});}}
  });
  // Side quests whose reward is a system: 508 Ám khí, 509 Cung (weapon.cjs), 510 Đan điền (dantian.cjs).
  const tasks = require("./tasks.cjs")({send,save,scenes,reward,inventory,spots:scene=>require("./monsters.cjs").spawns(scene,collision?.maps?.get(scene)),onChange:ws=>{sheet(ws);self(ws);},questDrops:require("../data/publisher.cjs").questDrops,
    onComplete:(ws,d)=>{weapon.questDone(ws,d.id);dantian.questDone(ws,d.id);welfare.count(ws,'task');}});
  // Self-play buys the item of a buy-at-shop quest instead of grinding for it (quest-buy.cjs).
  const questBuy = require("./quest-buy.cjs")({send,tasks,inventory,stopAuto:ws=>auto.stop(ws)});
  const drops = require("./drops.cjs")({send,world,save,collision,notice,members:ws=>social.members(ws),grant:(r,id,n,mint)=>inventory.grant(r,id,n,false,mint),changed:ws=>{self(ws);inventory.snapshot(ws);},picked:(ws,item)=>troChien.picked(ws,item),questDrops:require("../data/publisher.cjs").questDrops,wants:(ws,id)=>tasks.needsItem(ws.role,id)});
  // Systems read out of the original client; each one's protocol and provenance is in docs/PROTOCOL-*.md.
  const refreshAll = ws => { sheet(ws); self(ws); inventory.snapshot(ws); };
  const roleById = id => roles().find(r => r.id === id);
  // Showing or hiding a cung/ống tiêu changes the S116 look (appearance.weaponLooks), so its change
  // also re-broadcasts the look, the way equipping gear does.
  const refreshWeaponLook = ws => { refreshAll(ws); if(ws.entity)for(const peer of world.observers(ws.entity))send(peer,116,w=>{w.u32(ws.role.id);require("./appearance.cjs").write(w,ws.role)}); };
  const weapon = require("./weapon.cjs")({send,save,inventory,world,roleById,statsOf:r=>stats(r),onChange:refreshWeaponLook,
    random:()=>runtime.random()}); // the same roll source as every other combat proc
  // Ám khí rides every attack its owner lands (weapon.fire): S792, then one S109 + S110 per target
  // with the row's skill id (2001-2028), its status effects, and the kill counters of achievements
  // 61/62. Guards and training dummies are never picked as extra targets.
  function anqiProc(ws, primary) {
    const r=ws.role,visible=e=>!!e?.entity&&(!ws.entity?.visible||ws.entity.visible.has(e.entity));
    const monsters=[...(dummies.get(where(ws))?.values()||[])].filter(a=>a.cfgId&&![2456,2457].includes(a.cfgId)&&!a.respawning&&visible(a));
    const main=primary?.player?pvp.victim(ws,primary.id):primary;
    const shot=weapon.fire(ws,{atk:stats(r).atk,primary:main&&visible(main)?main:null,others:[...monsters,...pvp.candidates(ws)]});
    if(!shot)return;
    for(const t of shot.targets){
      if(t.player){
        if(!pvp.hit(ws,t.player,shot.damage,shot.skill,{pure:true}))continue;
        if(currentHp(t.player.role)===0)weapon.counted(ws,'pvp');
        else for(const b of shot.buffs)effects.apply(t.entity,b);
        continue;
      }
      if(t.hp<=0||t.respawning)continue;
      monsterAI.engage(t,ws);
      const n=Math.min(t.hp,shot.damage);t.hp-=n;
      broadcast(t,109,w=>writeAttack(w,{attacker:r.id,target:t.id,skill:shot.skill,dmg:n,hp:t.hp}));
      broadcast(t,110,w=>w.u32(t.id).i32(t.hp).i32(t.maxHp||DUMMY_MAX_HP));
      if(t.hp===0){if(t.cfgId)weapon.counted(ws,'kill');killed(t,r.id);}
      else for(const b of shot.buffs)effects.apply(t.entity,b);
    }
  }
  const dugu = require("./dugu.cjs")({send,save,onChange:refreshAll,onZhenqi:ws=>meridian.qi(ws)});
  // The other two tabs of the Công pháp panel; both grant skills, so 211/1212 follow a change.
  const dck = require("./dck.cjs")({send,save,onChange:refreshAll,onSkills:ws=>state(ws)});
  const gl18 = require("./gl18.cjs")({send,save,onChange:refreshAll,onSkills:ws=>state(ws)});
  const dantian = require("./dantian.cjs")({send,save,onChange:refreshAll,
    learnSkill:(ws,id)=>{const r=ws.role;r.known[id] ||= {level:1,slot:0};state(ws);}});
  const jingjie = require("./jingjie.cjs")({send,save,onChange:refreshAll});
  const tuteng = require("./tuteng.cjs")({send,save,inventory});
  const prestige = require("./prestige.cjs")({send,save,inventory,onChange:ws=>sheet(ws),
    arenaPool:{get:r=>arena.state(r).prestige,set:(r,v)=>{arena.state(r).prestige=v;}}});
  const mentor = require("./mentor.cjs")({send,clients,roles,save,stats,solo,
    writeItem:inventory.writeItem,grant:grantAs('mentor'),changed:ws=>{self(ws);state(ws);}});
  const wedding = require("./wedding.cjs")({send,clients,roles,save,scenes,stats,solo,
    grant:grantAs('wedding'),changed:ws=>{self(ws);state(ws);},
    warp:(ws,scene,x,y)=>{if(!transfer?.(ws,scene))return false;Object.assign(ws.role,{x,y});return true;}});
  const arena = require("./arena.cjs")({send,clients,roles,save,party:id=>social.members(id),
    writeItem:inventory.writeItem,snapshot:inventory.snapshot,self,sheet,resources,
    transfer:(ws,scene)=>transfer?.(ws,scene),
    // Solo play (data/solo-rules.json `arena`, LOCAL): bot opponents fought through the normal cast path.
    bots:solo.rules.arena,isStandIn:solo.isStandIn,world,collision,stats,appearance:require('./appearance.cjs'),
    place:scene=>{if(!dummies.has(scene))dummies.set(scene,new Map());return dummies.get(scene);},
    hurt:(ws,amount,by)=>{const before=currentHp(ws.role),hp=Math.max(0,before-amount);ws.role.combat.hp=hp;ws.role.combat.inCombatUntil=Date.now()+10000;
      for(const peer of world.observers(ws.entity)){send(peer,109,w=>writeAttack(w,{attacker:by.id,target:ws.role.id,skill:50000,dmg:before-hp,hp}));
        send(peer,110,w=>w.u32(ws.role.id).i32(hp).i32(stats(ws.role).hp));if(hp===0)send(peer,111,w=>w.u32(ws.role.id).u32(by.id));}
      if(hp===0)afkDied(ws,by);self(ws);resources(ws);save();return hp===0;},
    revive:ws=>death.revive(ws,0,true)});
  const huashan = require("./huashan.cjs")({send,clients,roles,save,world,
    transfer:(ws,scene)=>transfer?.(ws,scene),
    earn:(role,gain)=>{const a=arena.state(role);a.pending.exp+=gain.exp||0;a.pending.prestige+=gain.prestige||0;},
    hurt:(ws,amount)=>{const max=stats(ws.role);ws.role.combat.hp=Math.max(0,currentHp(ws.role)-amount);
      for(const peer of world.observers(ws.entity))send(peer,110,w=>w.u32(ws.role.id).i32(ws.role.combat.hp).i32(max.hp));
      if(ws.role.combat.hp===0){auto.stop(ws);meditation.stop(ws);death.died(ws,{id:0,name:'Hỏa Pháo Chiến Trường'});}
      self(ws);resources(ws);save();},
    maxHp:ws=>stats(ws.role).hp,
    grant:grantAs('huashan')});
  // Giao dịch, Phi Cáp Truyền Thư, bày bán: economy.cjs.
  const economy = require("./economy.cjs")({send,clients,roles,save,inventory,refresh:ws=>{self(ws);sheet(ws);}});
  const instances = require("./instances.cjs")({send,clients,save,world,scenes,collision,
    team:ws=>social.team(ws),actors:key=>dummies.get(key),alive:ws=>currentHp(ws.role)>0,
    stop:ws=>{meditation.stop(ws);auto.stop(ws);jump.stop(ws);},
    reward:(r,exp,copper)=>reward(r,exp,copper,'activity'),
    refresh:(ws,levels)=>{if(levels){ws.role.combat.hp=stats(ws.role).hp;ws.role.combat.mp=stats(ws.role).mp;state(ws);}sheet(ws);self(ws);},
    drop:key=>{for(const d of dummies.get(key)?.values()||[]){effects.clear(d.entity);world.remove(d.entity);}dummies.delete(key);monsterAI.forget(key);}});
  const activity = require("./activity.cjs")({send,clients,collision,actors:key=>dummies.get(key)});
  // Hiệu ứng bay (newer build 29ee050459b0, fresh pair C 0xc9e / S 0xc9f). Dormant for the mirrored
  // build 7c1bebf98598, which has no such panel. See docs/BUILD-29ee050459b0.md.
  const flying = require("./flying-effects.cjs")({send,save});
  // Hộ Thân Phù, Yến tiệc, Thẻ may mắn — read out of the client; see docs/PROTOCOL-HO-PHU.md,
  // docs/PROTOCOL-YEN-TIEC.md, docs/PROTOCOL-THE-MAY-MAN.md.
  const amulet = require("./amulet.cjs")({send,save,inventory,onChange:refreshAll});
  const feast = require("./feast.cjs")({send,save,roles,wedding,reward,onChange:ws=>{sheet(ws);self(ws);},onZhenqi:ws=>meridian.qi(ws)});
  // Thủ Khố item depot (NPC function 8): C 1480-1487 / S 1470-1474, docs/NPC-FUNCTIONS.md.
  const depot = require("./depot.cjs")({send,save,inventory,defs:new Map(require("./inventory.cjs").itemDefinitions.map(d=>[d.id,d])),onChange:ws=>{sheet(ws);self(ws);}});
  const luckycard = require("./luckycard.cjs")({send,save,inventory,onChange:ws=>inventory.snapshot(ws)});
  // Rèn trang bị: cường hóa / khảm ngọc / tẩy luyện / thiên sinh / thăng cấp on an equipped item.
  // Mutates the instance record (stars/gems/opts/innate/ascend); bonuses() reaches combat via stats().
  const equipUpgrade = require("./equip-upgrade.cjs")({send,save,inventory,self,sheet,resources});
  // Đục lỗ / book-arrow-box merges / max-option card: answered with a refusal (no captured rules).
  const gemWorkshop = require("./gem-workshop.cjs")({send});
  // Skill-bar item keys (C1403 -> S1404) and the Tâm pháp pick (C1402 -> S1405).
  const quickbar = require("./quickbar.cjs")({send,save,skill:id=>byId.get(id)});
  // Thiết lập values and tân thủ guide progress, restored at login (S595/S598).
  const settings = require("./settings.cjs")({send,save});
  // Trang bị tổ hợp: S1214 counts for the character panel's combination list; stats() applies the effects.
  const equipSets = require("./equip-sets.cjs")({send});
  // Newer-build 29ee050459b0 ADD-SAFE modules (fresh packet ranges). Each is dormant for the mirrored
  // build 7c1bebf98598, which ships none of these panels. See docs/BUILD-29ee050459b0.md + PROTOCOL-*.md.
  const doiPhai = require("./doi-phai.cjs")({send,save,onChange:ws=>{self(ws);sheet(ws);}});
  const honHoan = require("./hon-hoan.cjs")({send,save,onChange:ws=>{self(ws);sheet(ws);}});
  const lucLong = require("./luc-long.cjs")({send,save});
  const thienPhu = require("./thien-phu.cjs")({send,save});
  const yuanpan = require("./yuanpan.cjs")({send,save,grant:grantAs('yuanpan'),onChange:ws=>inventory.snapshot(ws)});
  const vanBao = require("./van-bao.cjs")({send,save});
  const squirrel = require("./squirrel.cjs")({send,save,grant:grantAs('squirrel'),defs:(ws,ids)=>inventory.held(ws,ids.map(id=>({id}))),onChange:ws=>inventory.snapshot(ws)});
  // Bế Quan (biguan): passive seclusion cultivation (mirrored build). Shares packet 740 (system 4)
  // with the Mạch family; claimed for exp (progression.reward) + chân khí (r.zhenqi). docs/PROTOCOL-BE-QUAN.md.
  const biguan = require("./biguan.cjs")({send,save,reward,onChange:refreshAll,onZhenqi:ws=>meridian.qi(ws),zhenqiMultiplier:r=>itemBuffRules.zhenqiMultiplier(r)});
  // Thoại trong game (voice): recorded push-to-talk clips relayed over chat channels. docs/PROTOCOL-THOAI.md.
  const voice = require("./voice.cjs")({send,clients,save});
  // Phúc lợi (điểm danh / quà online / giftcode), read out of the client; see docs/PROTOCOL-WELFARE.md.
  const welfare = require("./welfare.cjs")({send,save,roles,grant:grantAs('welfare'),mail:economy.mail,
    onChange:ws=>{sheet(ws);self(ws);inventory.snapshot(ws);inventory.wallet(ws);}});
  // Thành tựu (achievement half of the unified "Thành tựu và danh hiệu" panel). Owns the shared
  // Catalog(570->580)/Info(571->581) packets plus Claim/Search/Compare; see docs/PROTOCOL-THANH-TUU.md.
  const achievements = require("./achievements.cjs")({send,roles,clients,save,
    grant:grantAs('achievement'),notice,onChange:ws=>inventory.snapshot(ws)});
  // Trợ Chiến (C 50611-50699): Train quái, Nhật Trình, Thu Lộc, Hành Trang, Ân Oán, general flags.
  // docs/PROTOCOL-TRO-CHIEN.md.
  // Về thành mua thuốc when treo máy runs low on the potions it is set to drink (restock.cjs, LOCAL rules).
  const restock = require("./restock.cjs")({send,notice,auto,
    transfer:(ws,scene)=>!!transfer?.(ws,scene),dead:ws=>death.dead(ws),
    field:ws=>where(ws)===ws.role.scene&&!arena.inArena(ws)&&!duel.inDuel(ws),
    choices:{get hp(){return HP_CHOICES;},get mp(){return MP_CHOICES;}},
    seller:(scene,id)=>inventory.sceneSeller(scene,id),buy:(ws,id,n)=>inventory.buyFromScene(ws,id,n),
    town:r=>autoSpot.open(death.TOWN,r.level||1)?death.TOWN:20001,
    defs:new Map(require("./inventory.cjs").itemDefinitions.map(d=>[d.id,d]))});
  const troChien = require("./tro-chien.cjs")({send,save,notice,auto,busy:ws=>restock.active(ws),
    transfer:(ws,scene)=>!!transfer?.(ws,scene),dead:ws=>death.dead(ws),
    spots:scene=>require("./monsters.cjs").spawns(scene,collision?.maps?.get(scene)),isBoss:d=>drops.isBoss(d),
    scenes:require("../../../resolved-data/world.json").scenes,open:(scene,level)=>autoSpot.open(scene,level),suggest:r=>autoSpot(r),levelWait:r=>tasks.levelWait(r),
    inventory,defs:new Map(require("./inventory.cjs").itemDefinitions.map(d=>[d.id,d])),biguan,welfare,
    onChange:(ws,gear)=>{sheet(ws);self(ws);inventory.snapshot(ws);inventory.wallet(ws);if(gear)inventory.body(ws);}});
  // Xem tin (C1500 -> S1510): another character's sheet, online or not.
  const lookInfo = require("./look.cjs")({send,clients,roles,stats,currentHp,mana,pp:ws=>jump.pp(ws),moveSpeed:movementSpeed,
    held:inventory.held,writeItem:inventory.writeItem,achievements,prestige:r=>prestige.siege(r)});
  // Quái theo nhiệm vụ (server-side only, no client packet); see docs/PROTOCOL-QUEST-SPAWNS.md.
  const questSpawns = require("./quest-spawns.cjs")({send,world,collision,save,effects,
    actors:key=>dummies.get(key),placeKey:ws=>where(ws),definitions:tasks.definitions});
  function syncJumpAppearance(ws) {
    const flags=require('../movement/jump-appearance.cjs').flags(ws.role);
    ws.lastJumpAppearance=flags;jump.state(ws);
    if(ws.entity)for(const peer of world.observers(ws.entity))send(peer,116,w=>{w.u32(ws.role.id);require('./appearance.cjs').write(w,ws.role);});
  }
  function init(r) {
    tasks.init(r);
    mounts.init(r);
    inventory.init(r);
    meridian.init(r);
    // weapon spends r.zhenqi, so it has to see the meridian state first.
    weapon.init(r);
    dugu.init(r);
    dck.init(r);
    gl18.init(r);
    dantian.init(r);
    jingjie.init(r);
    r.points ||= [0, 0, 0, 0];
    r.free ??= 10;
    r.copper ??= 10000;
    r.known ||= {};
    r.combat ||= { cooldowns: {}, castUntil: 0 };
    r.combat.buffs ||= {};
    const starter = definitions.find(
      (d) => d.party === r.party && d.needLevel === 1 && d.mode === 1,
    );
    r.known[50000] ||= { level: 1, slot: 2 };
    if (starter) r.known[starter.id] ||= { level: 1, slot: 1 };
  }
  function stats(r) {
    init(r);
    const gear = inventory.bonuses(r);
    if(status(r,52005))gear.atk-=gear.weaponAtk||0;
    if(status(r,52004))gear.def-=gear.armorDef||0;
    const pet=mounts.bonuses(r);
    gear.hp+=pet[0];gear.atk+=pet[3];gear.def+=pet[4];
    const passive = passiveStats(r);
    passive.mp+=pet[1];passive.pp+=pet[2];passive.crit+=pet[5];passive.dodge+=pet[6];
    const meridianAdd = status(r,58004) ? Array(7).fill(0) : meridian.add(r);
    // Công pháp (Dịch Cân Kinh, Độc Cô, Giáng Long), Đan Điền and Cảnh giới use the same
    // [atk,def,crit,dodge,hp,mp,pp] shape as meridian.add; Binh khí reports the equipped bow/flute
    // lines in its own named shape.
    const systems = [dck.add(r), dugu.add(r), gl18.add(r), dantian.add(r), jingjie.add(r), amulet.add(r)]
      .reduce((sum, add) => sum.map((v, i) => v + (add[i] || 0)), Array(7).fill(0));
    const bk = weapon.bonuses(r);
    gear.hp += bk.hp; gear.atk += bk.atk; gear.def += bk.def;
    passive.mp += bk.mp; passive.pp += bk.sp; passive.crit += bk.crit;
    // Rèn trang bị: enhancement (stars), gems, opts, innate and ascend on worn gear.
    const equipUp = equipUpgrade.bonuses(r);
    gear.atk += equipUp.atk; gear.def += equipUp.def; gear.hp += equipUp.hp;
    passive.crit += equipUp.crit; passive.dodge += equipUp.dodge; passive.mp += equipUp.mp; passive.pp += equipUp.pp;
    // Base crit/dodge/mp/sp of the worn pieces (real once captured stats reach the catalog).
    passive.crit += gear.crit || 0; passive.dodge += gear.dodge || 0; passive.mp += gear.mp || 0; passive.pp += gear.sp || 0;
    const active = (id) => (r.combat.buffs[id]?.until || 0) > Date.now();
    // Trang bị tổ hợp (S1214, equip-sets.cjs): the five set effects raise the final stats by a percentage.
    return clampStats(itemBuffRules.modify(r, equipSets.apply(r, {
      hp: Math.floor(
        (1000 + (r.level - 1) * 40 + gear.hp + r.points[3] * 8 + passive.hp + meridianAdd[4] + systems[4]) *
          (active(58002) ? 1.25 : 1),
      ),
      mp: 500 + (r.level - 1) * 10 + r.points[3] * 4 + passive.mp + meridianAdd[5] + systems[5],
      pp: 100 + r.points[3] + passive.pp + meridianAdd[6] + systems[6],
      atk: Math.floor(
        (50 + (r.level - 1) * 5 + gear.atk + r.points[0] * 2 + passive.atk + meridianAdd[0] + systems[0]) *
          (active(52008) ? 1+Math.min(1,(r.known[52008]?.level||0)*.01) : 1) *
          (active(58001) ? 1.5 : 1),
      ),
      def: Math.floor(
        (10 + (r.level - 1) * 2 + gear.def + r.points[1] * 2 + passive.def + meridianAdd[1] + systems[1]) *
          (active(52009) ? 1+Math.min(1,(r.known[52009]?.level||0)*.01) : 1) *
          (active(58001) ? 0.75 : 1),
      ),
      crit: Math.floor((r.points[2] + passive.crit + meridianAdd[2] + systems[2])*(status(r,53025)?.8:1)),
      dodge: Math.floor((r.points[2] * 2 + passive.dodge + meridianAdd[3] + systems[3])*(status(r,53023)?.8:1)*(active(58002)?.75:1)),
    })));
  }
  // Every stat goes out as an i32 (S113, S212, S822, ...), and a value past it makes the writer throw,
  // which closes the socket on every login while the piece is worn. Some catalog gear (test pieces such as
  // Phong Lôi Phù 113901) carries stats in the trillions, so the totals are clamped here.
  const I32_MAX = 2 ** 31 - 1;
  function clampStats(s) {
    for (const k of Object.keys(s)) if (typeof s[k] === 'number') s[k] = Math.max(-I32_MAX, Math.min(I32_MAX, s[k]));
    return s;
  }
  // Lực chiến (combat power): a single rankable number from the same stats() the server computes,
  // weighted by a LOCAL formula (combat-power.cjs). Used by the ranking "Lực chiến" board so the client
  // shows the player's own power and other players' power (inspect). docs/PROTOCOL-LUC-CHIEN.md.
  function power(r) { return combatPower.compute(r, stats(r)); }
  function resources(ws) {
    send(ws,212,w=>w.i32(mana(ws)).i32(stats(ws.role).mp));
    send(ws,822,w=>w.i32(jump.pp(ws)).i32(stats(ws.role).pp));
  }
  // Auto-supply candidates from the catalog's own restore drugs (16 sinh lực, 17 nội lực, 18 thể lực):
  // [id, value] pairs, so Quy Đơn / Ninh Hoàn / Linh Lộ bought in shops are used too.
  const CATALOG_DRUGS=Object.fromEntries([16,17,18].map(t=>[t,require("./inventory.cjs").itemDefinitions
    .filter(d=>d.drugType===t&&(d.drugValue??d.value)>0&&![900001,900002].includes(d.id)).map(d=>[d.id,d.drugValue??d.value])]));
  const HP_CHOICES=[[900001,300],[2014,30000],...CATALOG_DRUGS[16]],MP_CHOICES=[[900002,150],[2015,30000],...CATALOG_DRUGS[17]];
  function supply(ws,c) {
    const r=ws.role,max=stats(r);
    if(currentHp(r)<=0 || effects.blocked(ws.entity))return;
    for(const item of itemBuffRules.autoPills(r,c))useFromBag(ws,item);
    // "Tự sửa đồ bằng Đá Mài khi đồ hết độ bền" (isAutoUseDaMoShi): Đá Mài 1018 restores every worn piece.
    if(c.isAutoUseDaMoShi&&r.inventory.slots.some(it=>it.slot<100&&it.durMax>0&&it.dur<=0)){
      const stone=r.inventory.slots.find(it=>it.id===1018&&it.slot>=100&&it.count>0);if(stone)useFromBag(ws,stone);
    }
    const plans=[['hp','isSupplyHP','hpCount','hpType',HP_CHOICES],
      ['mp','isSupplyMP','mpCount','mpType',MP_CHOICES],
      ['pp','isSupplySP','spCount','spType',[[2016,1000],...CATALOG_DRUGS[18]]]];
    for(const [key,flag,threshold,order,choices] of plans){
      const current=key==='hp'?currentHp(r):key==='mp'?mana(ws):jump.pp(ws);
      if(!c[flag] || !c[threshold] || current*100>=max[key]*c[threshold])continue;
      if(choices.some(([id])=>itemBuffRules.active(r,id)))continue;
      const ordered=[...choices].sort((a,b)=>c[order]===1?a[1]-b[1]:b[1]-a[1]);
      const item=ordered.map(([id])=>r.inventory.slots.find(it=>it.id===id&&it.slot>=100&&it.count>0)).find(Boolean);
      if(!item)continue;
      useFromBag(ws,item);
    }
  }
  // One item from the bag, exactly as the client's own C260 use.
  function useFromBag(ws,item){
    const b=Buffer.alloc(10);b.writeInt32BE(item.id);b.writeInt16BE(item.slot,4);b.writeInt32BE(1,6);
    inventory.handle(ws,260,b);
  }
  function currentHp(r) {
    return Math.min(stats(r).hp, r.combat.hp ?? stats(r).hp);
  }
  // A support cast the server refuses sets no cooldown, so treo máy (auto.cjs) would pick the same skill
  // on every tick and never reach its attack. While the auto loop is casting, a refusal therefore puts the
  // skill on a short server-side wait instead: until enough NL has regenerated (5 NL/s, mana()), at most
  // 30 s, or 60 s for a skill that cannot be cast yet. LOCAL pacing values.
  let autoCasting = false;
  function refuseSupport(ws, skill, wait) {
    if (autoCasting) ws.role.combat.cooldowns[skill] = Date.now() + wait;
    return false;
  }
  function supportCast(ws, skill, target) {
    const r = ws.role,
      d = byId.get(skill),
      rule = support[skill],
      now = Date.now();
    if (!learned(r, d) || (target !== r.id && target !== 0)) return false;
    if(skill===6003){notice(ws,"Thủ Hộ cần phối ngẫu và hệ thống hồi sinh phối ngẫu; chưa thể kích hoạt.");return refuseSupport(ws,skill,60000);}
    const cost=skill===58001?1000:10;
    const p=runtime.rule(skill)?.parameters || {};
    if (
      now < r.combat.castUntil ||
      now < (r.combat.cooldowns[skill] || 0)
    )
      return false;
    const mp=mana(ws);
    if(mp<cost){notice(ws,"Không đủ nội lực: kỹ năng cần "+cost+" NL.");return refuseSupport(ws,skill,Math.min(30000,Math.ceil((cost-mp)/5)*1000));}
    if (rule.kind === "heal" && currentHp(r) >= stats(r).hp) return false;
    r.combat.mp -= cost;
    r.combat.castUntil = now + timing.actionDelay(r);
    const cd = timing.cooldown(r,d);
    r.combat.cooldowns[skill] = now + cd;
    if (rule.kind === "heal")
      r.combat.hp = Math.min(
        stats(r).hp,
        currentHp(r) + Math.max(1, Math.floor(stats(r).hp * Math.min(1,skillLevel(r,skill)*(p.max_hp_ratio_per_level||0)))),
      );
    else {
      if(skill===58002)r.combat.hp=currentHp(r);
      const duration=p.duration_ms || Math.min(p.max_duration_ms||120000,(p.duration_per_level_ms||1000)*(skillLevel(r,skill)||1));
      r.combat.buffs[skill] = { until: now + duration };
      if (ws.entity)
        effects.apply(ws.entity, {
          id: skill,
          icon: d.icon,
          name: d.name,
          desc: d.desc,
          duration,
          status: 0,
        });
    }
    for (const peer of world.observers(ws.entity))
      send(peer, 214, (w) => w.u32(r.id).i32(skill).u8(1).u32(r.id).u16(0));
    send(ws, 213, (w) => w.u8(1).i32(skill).u32(cd).u32(cd));
    send(ws, 212, (w) => w.i32(r.combat.mp).i32(stats(r).mp));
    send(ws, 112, (w) => w.u8(0).str("Đã dùng " + d.name));
    sheet(ws);
    self(ws);
    save();
    return true;
  }
  function mana(ws) {
    const max = stats(ws.role).mp,
      now = Date.now();
    const combat = ws.role.combat;
    combat.mp ??= max;
    combat.mpAt ??= now;
    const elapsed = Math.max(0, Math.floor((now - combat.mpAt) / 1000));
    combat.mp = Math.min(max, combat.mp + elapsed * 5);
    combat.mpAt += elapsed * 1000;
    return combat.mp;
  }
  function sheet(ws) {
    const r = ws.role,
      s = stats(r);
    send(ws, 380, (w) => {
      w.u16(r.level)
        .f64(r.exp || 0)
        .f64(requiredExp(r.level))
        .i32(currentHp(r))
        .i32(s.hp)
        .i32(s.mp)
        .i32(s.pp)
        .i32(s.atk)
        .i32(s.def)
        .i32(s.crit)
        .i32(s.dodge)
        .u16(timing.attackSpeed(r))
        .u16(movementSpeed(ws))
        .i32(r.free);
      for (const p of r.points) w.i32(p);
      w.f64(r.copper);
    });
    info(ws);
    // Every worn-gear change (equip, unequip, upgrade) ends in sheet(); S1214 goes out only on a change.
    equipSets.sync(ws);
  }
  function info(ws) {
    let r = ws.role,
      s = stats(r);
    send(ws, 1210, (w) =>
      w
        .u8(r.party)
        .u8(r.head)
        .str("")
        .str("")
        .i32(0)
        .i32(r.zhenqi.now)
        .i32(r.zhenqi.max)
        .i32(mana(ws))
        .i32(s.mp)
        .i32(jump.pp(ws))
        .i32(s.pp)
        // 12th field: DV Thành Chiến, the siege half of Danh vọng (the arena half rides packet 936).
        .i32(prestige.siege(r))
        .u8(0),
    );
  }
  function self(ws) {
    let r = ws.role,
      s = stats(r);
    send(ws, 113, (w) =>
      w
        .u16(r.level)
        .f64(r.exp || 0)
        .f64(requiredExp(r.level))
        .i32(currentHp(r))
        .i32(s.hp)
        .i32(s.atk)
        .i32(s.def)
        .f64(r.copper),
    );
  }
  function catalog(ws) {
    send(ws, 210, (w) => {
      w.u16(definitions.length);
      for (const d of definitions)
        w.i32(d.id)
          .str(d.name)
          .str(d.desc)
          .i32(d.icon)
          .u8(d.party)
          .u16(d.needLevel)
          .u8(d.mode)
          .u8(d.range)
          .u8(d.maxTargets)
          .i32(d.e0)
          .i32(d.e1)
          .i32(d.e2)
          .i32(d.sound)
          .u8(d.tab)
          .u8(d.showOrder)
          .u8(d.scope);
    });
    send(ws, 1400, (w) => {
      w.u16(definitions.length);
      for (const d of definitions)
        w.i32(d.id)
          .i32(d.book || 0)
          .i32(d.bookIcon || 0)
          .i32(d.iconBig || d.icon)
          .u8(d.skillType || 2)
          .u8(d.depParam || 0)
          .u16(d.depValue || 0)
          .u16(d.bangGong || 0)
          .u32(d.cdOwn || 0)
          .u8(d.flags || 0);
    });
    state(ws);
    settings.login(ws);
  }
  function state(ws) {
    const r = ws.role,
      s = stats(r),
      known = Object.entries(r.known);
    send(ws, 211, (w) => {
      w.u8(r.party).u8(0).i32(mana(ws)).i32(s.mp).u8(known.length);
      for (const [id, k] of known)
        w.i32(+id)
          .u16(k.level)
          .u8(k.slot)
          .u16(+id === 50000 ? 0 : (chuongMp(+id, k.level) ?? (runtime.rule(+id)?.parameters.mp_cost || 10)))
          .u32(timing.cooldown(r,byId.get(+id)||{id:+id}))
          .u32(Math.max(0, (ws.role.combat.cooldowns?.[id] || 0) - Date.now()))
          .u32(timing.cooldown(r,byId.get(+id)||{id:+id}));
    });
    send(ws, 1212, (w) => {
      w.f64(known.reduce((sum, [, k]) => sum + k.level, 0)).u8(known.length);
      for (const [id, k] of known)
        w.i32(+id)
          .u16(k.level)
          .u16(k.level + 1)
          .f64(100 * k.level)
          .i32(0)
          .i32(0)
          .u8(k.level >= r.level ? 1 : 0);
    });
    quickbar.state(ws);
    if(ws.entity)for(const peer of world.observers(ws.entity))send(peer,116,w=>{w.u32(r.id);require('./appearance.cjs').write(w,r)});

  }
  function broadcast(d, id, fn) {
    if (!d) return;
    for (const ws of world.observers(d.entity)) send(ws, id, fn);
  }
  function dummy(ws) {
    const r = ws.role, place = where(ws);
    if (dummies.has(place)) return;
    const actors = new Map();
    dummies.set(place, actors);
    function spawn(d) {
      d.spawnX = d.x; d.spawnY = d.y; d.hp = d.maxHp;
      if (place !== r.scene) d.dungeon = place;
      d.entity = { id: d.id, actor: d, scene: r.scene, place, x: d.x, y: d.y,
        write: w => w.u32(d.id).u8(3).str(d.name).i32(d.cfgId || 0).i32(d.model || 143)
          .u8(0).u16(d.level ?? 1).i16(d.x).i16(d.y).u8(d.direction || 0)
          .i32(d.hp).i32(d.maxHp).u8(d.hp <= 0 ? 1 : 0).u8(0).u16(0) };
      actors.set(d.id, d); world.add(d.entity);
    }
    if (r.scene === 20001 && trainingDummy) spawn({ id: 500001, x: 91, y: 94, name: "Mộc Nhân Luyện Công", maxHp: DUMMY_MAX_HP });
    const scene = scenes.get(r.scene), grid = collision?.maps?.get(r.scene);
    if (!scene || !grid) return;
    // A dungeon floor without verified monsters borrows them from another floor (instances.cjs, LOCAL).
    for (const row of (place !== r.scene && instances.spawns(r.scene)) || require("./monsters.cjs").spawns(r.scene, grid)) spawn(row);
  }

  function notice(ws, text) {
    send(ws, 112, (w) => w.u8(1).str(text));
  }
  function handle(ws, id, b) {
    const r = ws.role;
    init(r);
    if (death.handle(ws,id,b)) return true;
    // A dead player can only choose how to revive.
    if (death.dead(ws) && [6,200,819,351,1120].includes(id)) return true;
    if (guild.handle(ws,id,b)) return true;
    if (social.handle(ws,id,b)) return true;
    if (lookInfo.handle(ws,id,b)) return true;
    if (pvp.handle(ws,id,b)) return true;
    if (meditation.handle(ws,id,b)) return true;
    if ([3,10061,10051,819,200,6,351].includes(id)) meditation.stop(ws);
    if(id===819){jump.handle(ws,b);return true;}
    if ((id === 200 || id === 6) && jump.flying(ws))return true;
    if ((id === 200 || id === 6) && (effects.blocked(ws.entity) || (id===200 && b.readInt32BE()!==50000 && status(r,52002)))) return true;
    if (instances.handle(ws, id, b) || activity.handle(ws, id, b)) return true;
    if (tasks.handle(ws, id, b)) return true;
    if (mounts.handle(ws, id, b)) return true;
    if (meridian.handle(ws, id, b)) return true;
    // Đan Điền and Cảnh giới share packet 740 and tell each other apart by its `system` byte, so
    // either order works; both return false for the other's system.
    if (dantian.handle(ws, id, b)) return true;
    if (jingjie.handle(ws, id, b)) return true;
    if (dugu.handle(ws, id, b) || dck.handle(ws, id, b) || gl18.handle(ws, id, b)) return true;
    if (weapon.handle(ws, id, b)) return true;
    if (tuteng.handle(ws, id, b)) return true;
    if (equipUpgrade.handle(ws, id, b)) return true;
    if (gemWorkshop.handle(ws, id, b)) return true;
    if (quickbar.handle(ws, id, b) || settings.handle(ws, id, b)) return true;
    if (prestige.handle(ws, id, b)) return true;
    if (mentor.handle(ws, id, b)) return true;
    if (wedding.handle(ws, id, b)) return true;
    if (arena.handle(ws, id, b)) return true;
    if (huashan.handle(ws, id, b)) return true;
    if (amulet.handle(ws, id, b)) return true;
    if (feast.handle(ws, id, b)) return true;
    if (luckycard.handle(ws, id, b)) return true;
    if (depot.handle(ws, id, b)) return true;
    if (drops.handle(ws, id, b)) return true;
    if (economy.handle(ws, id, b)) return true;
    if (flying.handle(ws, id, b)) return true;
    if (doiPhai.handle(ws, id, b)) return true;
    if (honHoan.handle(ws, id, b)) return true;
    if (lucLong.handle(ws, id, b)) return true;
    if (thienPhu.handle(ws, id, b)) return true;
    if (yuanpan.handle(ws, id, b)) return true;
    if (squirrel.handle(ws, id, b)) return true;
    if (vanBao.handle(ws, id, b)) return true;
    if (biguan.handle(ws, id, b)) return true;
    if (voice.handle(ws, id, b)) return true;
    if (welfare.handle(ws, id, b)) return true;
    if (troChien.handle(ws, id, b)) return true;
    if (achievements.handle(ws, id, b)) return true;
    if (inventory.handle(ws, id, b)) return true;
    if (id === 1121 && b.length === 1 && b[0] === 1 && questBuy.onAutoStart(ws)) return true;
    if (auto.handle(ws, id, b)) return true;
    if (id === 370) {
      sheet(ws);
      return true;
    }
    if (id === 371 || id === 372) {
      if (b.length !== 16) throw Error("points length");
      let pts = Array.from({ length: 4 }, (_, i) => b.readInt32BE(i * 4)),
        total = pts.reduce((a, b) => a + b, 0);
      let valid =
        pts.every((n, i) => n >= 0 && (id === 371 || n <= r.points[i])) &&
        (id === 372 || total <= r.free);
      if (valid) {
        r.points = r.points.map((n, i) => n + (id === 371 ? pts[i] : -pts[i]));
        r.free += id === 371 ? -total : total;
        save();
        sheet(ws);
        self(ws);
      }
      send(ws, 381, (w) =>
        w
          .u8(id === 371 ? 1 : 2)
          .u8(valid ? 0 : 1)
          .str(valid ? "Đã cập nhật tiềm năng" : "Điểm tiềm năng không hợp lệ"),
      );
      return true;
    }
    if (id === 1200) {
      if (b.length !== 1) throw Error("head length");
      if (b[0] >= 10 && b[0] <= 39) {
        r.head = b[0];
        save();
        send(ws, 1211, (w) => w.u8(r.head));
        info(ws);
      }
      return true;
    }
    if (id === 201) {
      if (b.length !== 5) throw Error("slot length");
      let skill = b.readInt32BE(),
        slot = b[4];
      if (r.known[skill] && slot <= 10) {
        for (const k of Object.values(r.known))
          if (slot && k.slot === slot) k.slot = 0;
        quickbar.clear(r, slot);
        r.known[skill].slot = slot;
        save();
        state(ws);
      }
      return true;
    }
    if (id === 1201) {
      if (b.length !== 5) throw Error("upgrade length");
      let skill = b.readInt32BE(),
        k = r.known[skill];
      if (k && k.level < r.level && r.copper >= 100 * k.level) {
        r.copper -= 100 * k.level;
        ledger.sink(r, 'upgrade', 100 * k.level);
        k.level++;
        save();
        state(ws);
        self(ws);
      } else
        notice(ws, "Cần tăng cấp nhân vật hoặc đủ tiền đồng để nâng võ công.");
      return true;
    }
    if (id === 200 || id === 6) {
      if (!ws.ready) return true;
      // C6 Attack: main.js sends u32 target (4 B); the fallback attack in chunk-RULH24N7.js sends
      // u32 target + u16 0 (6 B). Both carry the target first; the trailing u16 is ignored.
      if (id === 200 ? b.length !== 8 : b.length !== 4 && b.length !== 6) throw Error("cast length");
      let skill = id === 200 ? b.readInt32BE() : 50000,
        target = b.readUInt32BE(id === 200 ? 4 : 0),
        k = r.known[skill],
        d = dummies.get(where(ws))?.get(target) || (target === 0 ? [...(dummies.get(where(ws))?.values() || [])].filter(actor => actor.hp > 0 && mayHit(r, actor)).sort((a,b) => Math.hypot(a.x-r.x,a.y-r.y)-Math.hypot(b.x-r.x,b.y-r.y))[0] : pvp.victim(ws,target)),
        def = byId.get(skill);
      if(d&&!d.player&&mayHit(r,d))ws.mountTarget=d.id;
      if(skill===90001 && learned(r,def)) {
        const stance=r.training?.dichCanKinhStance;
        const duration=runtime.rule(90001).parameters.duration_by_training_stance_ms[stance];
        if(!duration){notice(ws,"Chưa có dữ liệu thức Dịch Cân Kinh để xác minh thời gian miễn nhiễm.");return true;}
        if(Date.now()<r.combat.castUntil||Date.now()<(r.combat.cooldowns[skill]||0)||mana(ws)<10)return true;
        effects.remove(ws.entity,52003);runtime.emit(r,ws.entity,90001,{duration});r.combat.mp-=10;r.combat.cooldowns[skill]=Date.now()+timing.cooldown(r,def);r.combat.castUntil=Date.now()+timing.actionDelay(r);state(ws);save();return true;
      }
      if ([6004].includes(skill) && learned(r,def)){notice(ws,"Kỹ năng cần dữ liệu phối ngẫu đã xác minh.");return true;}
      if (support[skill]) {
        supportCast(ws, skill, target);
        return true;
      }
      if (
        !learned(r, def) ||
        !attackSkill(def) ||
        !d ||
        (d.id !== target && !(def.mode===0 && target===0)) ||
        d.hp <= 0 || d.respawning ||
        (ws.entity?.visible && !ws.entity.visible.has(d.entity))
      ) {
        notice(ws, "Chọn quái còn sống để tấn công.");
        return true;
      }
      if(d.player){const why=pvp.reason(ws,d.player);if(why){pvp.refuse(ws,d.player,why);return true;}}
      if (Math.max(Math.abs(r.x - d.x), Math.abs(r.y - d.y)) > def.range + 1) {
        notice(ws, "Mục tiêu ở quá xa.");
        return true;
      }
      const victims=selectTargets(r,d,def,[...(dummies.get(where(ws))?.values()||[]),...pvp.candidates(ws)]);
      if(!victims.length){notice(ws,"Không có mục tiêu trong phạm vi chiêu.");return true}
      const now = Date.now();
      // S215 Fail tells the client why a cast did not go out (its k9 table, main.js): 2 "Kỹ năng đang
      // chờ" for the skill's own cooldown, 7 "Đang chờ phục hồi" for the shared action delay, 3 "Điểm NL
      // không đủ". A bare drop left a skill press lost with no message.
      const fail = (reason) => { send(ws, 215, (w) => w.i32(skill).u8(reason)); return true; };
      if (now < (ws.role.combat.cooldowns?.[skill] || 0)) return fail(2);
      if (now < (ws.role.combat.castUntil || 0)) return fail(7);
      const cost = skill === 50000 ? 0 : (chuongMp(skill, r.known?.[skill]?.level) ?? 10);
      if (mana(ws) < cost) return fail(3);
      ws.role.combat.mp -= cost;
      ws.role.combat.cooldowns ||= {};
      const cooldown = timing.cooldown(r,def);
      ws.role.combat.cooldowns[skill] = now + cooldown;
      ws.role.combat.castUntil = now + timing.actionDelay(r);
      ws.role.combat.inCombatUntil=now+10000;
      send(ws, 212, (w) => w.i32(ws.role.combat.mp).i32(stats(r).mp));
      info(ws);
      // The client keeps only per-skill cooldowns (S213) and resends once one ends; advertise the shared
      // action delay too when it is the longer wait, so it does not resend a cast the server would drop.
      const shown = Math.max(cooldown, ws.role.combat.castUntil - now);
      send(ws, 213, (w) => w.u8(1).i32(skill).u32(shown).u32(shown));
      const viewers=new Set([ws]);
      for(const victim of victims)for(const peer of world.observers(victim.entity))viewers.add(peer);
      for(const peer of viewers)send(peer,214,w=>{w.u32(r.id).i32(skill).u8(victims.length);for(const victim of victims)w.u32(victim.id).u16(200)});
      // Giáng Long tổ hợp: the skills in its open slots ride a cast of the learned chưởng.
      const mix=gl18.mix(r,skill),drains=skill===52001||mix.includes(52001);
      const procDef=mix.includes(53010)?{...def,party:r.party,showOrder:2}:def;
      for(const d of victims){
      const utility = runtime.direct(r,d.entity,skill);
      if(utility && ![53019,53021,53023,53025].includes(skill))continue;
      let damage = Math.floor((stats(r).atk + skillLevel(r,skill) * 10)*runtime.beforeHit(r,d.entity,def)*runtime.mix(r,d.entity,mix));
      // Bạo kích and né tránh (hit-roll.cjs). Monsters have no dodge stat, so only a player victim dodges.
      const victimRole=d.player?.role;
      if(victimRole&&hitRoll.dodged({dodge:stats(victimRole).dodge,attackerLevel:r.level,random})){
        const hp=currentHp(victimRole),seen=new Set([ws,d.player,...world.observers(d.player.entity)]);
        for(const peer of seen)send(peer,109,w=>writeAttack(w,{attacker:r.id,target:d.id,skill,dmg:0,flags:HIT.MISS,hp}));
        continue;
      }
      const crit=hitRoll.critical({crit:stats(r).crit,defenderLevel:victimRole?victimRole.level:d.level,defender:victimRole,random});
      if(crit)damage=Math.floor(damage*hitRoll.CRIT_MULTIPLIER);
      if(d.player){
        // Càn Khôn Đại Nã Di (58005): the victim's passive moves the hit onto another player near it.
        const moved=runtime.redirect(victimRole,redirectCandidates(d.player),damage);
        if(moved){pvp.hit(d.player,moved.target.peer,damage,skill);continue;}
        const removed=pvp.hit(ws,d.player,damage,skill);
        if(drains){r.combat.hp=Math.min(stats(r).hp,currentHp(r)+drainAmount(r,d.player.role,removed));self(ws);}
        if(currentHp(d.player.role)>0&&removed){if(runtime.onHit(r,d.entity,def))pvp.hit(ws,d.player,damage,skill);
          const proc=acupoint({caster:r,target:d.entity,skill:procDef,definitions:byId});
          if(proc&&currentHp(d.player.role)>0){effects.apply(d.entity,proc);broadcast(d,216,w=>w.u32(d.id).i32(53010));}}
        continue;}
      damage = combo.damage(ws,d,damage);
      monsterAI.engage(d,ws);
      const removedHp = Math.min(d.hp, damage);
      d.hp = Math.max(0, d.hp - damage);
      if (drains) {
        r.combat.hp = Math.min(
          stats(r).hp,
          currentHp(r) + drainAmount(r, d.entity.peer?.role, removedHp),
        );
        self(ws);
      }
      broadcast(d, 109, (w) => writeAttack(w, { attacker: r.id, target: d.id, skill, dmg: removedHp, flags: crit ? HIT.CRIT : 0, hp: d.hp }));
      broadcast(d, 110, (w) => w.u32(d.id).i32(d.hp).i32(d.maxHp));
      if (d.hp > 0) {
        const double=runtime.onHit(r,d.entity,def);
        if(double){const extra=Math.min(d.hp,damage);d.hp-=extra;broadcast(d,109,w=>writeAttack(w,{attacker:r.id,target:d.id,skill,dmg:extra,hp:d.hp}));broadcast(d,110,w=>w.u32(d.id).i32(d.hp).i32(d.maxHp));}
        const proc = acupoint({
          caster: r,
          target: d.entity,
          skill: procDef,
          definitions: byId,
        });
        if (proc && d.hp>0) {
          effects.apply(d.entity, proc);
          broadcast(d, 216, (w) => w.u32(d.id).i32(53010));
        }
      }
      if (d.hp === 0) killed(d,r.id);
      }
      anqiProc(ws,d);
      save();
      return true;
    }
    return false;
  }
  // S1190 feature list; see docs/FEATURE-UNLOCKS.md.
  const unlocks = require("./unlocks.cjs")({send});
  // mana() regenerates nội lực lazily and the client has no regeneration of its own (it sets the NL bar
  // only from S211/S212), so push S212 about once a second while the value has moved, as jump.regen does
  // for thể lực.
  function pushMana(ws) {
    const now = Date.now();
    if (!ws.role.combat || now < (ws.mpPushAt || 0)) return;
    ws.mpPushAt = now + 1000;
    const mp = mana(ws);
    if (ws.mpPushed !== undefined && mp !== ws.mpPushed) send(ws, 212, (w) => w.i32(mp).i32(stats(ws.role).mp));
    ws.mpPushed = mp;
  }
  function tick(ws) {
    economy.tick(ws);
    if(ws.ready&&ws.role){jump.regen(ws);tasks.refresh(ws);questBuy.retry(ws);mounts.tick(ws);mentor.tick(ws);wedding.tick(ws);arena.tick(ws);huashan.tick(ws);pvp.tick(ws);duel.tick();}
    instances.tick(ws);
    if (ws.sitIn && ws.ready) { if (ws.sitIn === ws.role.scene) meditation.sit(ws); ws.sitIn = 0; }
    vanBao.tick(ws);                              // Vạn Bảo Các giám-bảo round reveal (newer build)
    if (!ws.role || !ws.ready) return;
    drops.tick();
    const actors=dummies.get(where(ws));
    if(actors)monsterAI.tick(where(ws),actors);
    social.tick(ws);
    combo.tick(ws);
    welfare.tick(ws);                             // quà online: accrue online time, auto-grant tiers
    restock.tick(ws);                             // về thành mua thuốc when treo máy runs low
    troChien.tick(ws);                            // Trợ Chiến: the running mode and the general flags
    achievements.tick(ws);                        // Thành tựu: accrue online time, detect new completions
    questSpawns.tick(ws);                          // spawn/clean quest monsters absent from the scene
    pushMana(ws);
    const langba=require('../movement/jump-appearance.cjs').flags(ws.role);
    if(ws.lastJumpAppearance!==langba)syncJumpAppearance(ws);
    const buffs = ws.role.combat?.buffs;
    if (!buffs) return;
    let expired = false;
    for (const [id, buff] of Object.entries(buffs))
      if (buff.until <= Date.now()) {
        delete buffs[id];
        expired = true;
      }
    if (expired) {
      sheet(ws);
      self(ws);
      save();
    }
  }
  return {
    death,
    afkDied,
    troChien,
    restock,
    combo,
    meditation,
    social,
    pvp,
    duel,
    guild,
    init,
    sheet,
    self,
    catalog,
    state,
    dummy,
    handle,
    auto,
    tick,
    effects,
    inventory,
    mounts,
    tasks,
    meridian,
    weapon, dugu, dck, gl18, dantian, jingjie, tuteng, prestige, mentor, wedding, arena, huashan, solo,
    amulet, feast, luckycard,
    economy,
    instances, activity, flying,
    doiPhai, honHoan, lucLong, thienPhu, yuanpan, vanBao, squirrel,
    resources,
    power,
    runtime, movementSpeed, jump,
    drops,
    unlocks,
    equipUpgrade,
    equipSets,
    gemWorkshop, quickbar, settings,
    biguan, voice,
    welfare,
    achievements,
    questSpawns,
  };
};

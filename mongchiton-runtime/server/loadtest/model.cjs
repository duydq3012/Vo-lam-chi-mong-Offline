// What one bot knows about the game, kept current from the server's packets.
'use strict';
const { S } = require('./protocol.cjs');

function createModel() {
  const me = { id: 0, name: '', party: 0, scene: 0, x: 0, y: 0, level: 0, hp: 1, maxHp: 1, mp: 0, copper: 0, speed: 150, dead: false };
  const entities = new Map(), drops = new Map(), quests = new Map(), skills = new Map();
  const bag = new Map(), worn = new Map();
  let team = { id: -1, leader: 0, members: [] };
  let deathInfo = null;
  let stall = null;   // the own stall as S2140 last showed it
  let lastKill = null;

  const handlers = {
    [S.stallMine]: (p) => { stall = p; },
    [S.welcome]: (p) => { me.id = p.id; me.name = p.name; },
    [S.enterScene]: (p) => { me.scene = p.scene; me.x = p.x; me.y = p.y; entities.clear(); drops.clear(); },
    [S.entityEnter]: ({ entity }) => { if (entity.id !== me.id) entities.set(entity.id, entity); },
    [S.entityLeave]: (p) => { for (const id of p.ids) entities.delete(id); },
    [S.entityWalk]: (p) => { const e = entities.get(p.id); if (e) { e.x = p.x; e.y = p.y; } },
    [S.entityStop]: (p) => { const e = entities.get(p.id); if (e) { e.x = p.x; e.y = p.y; } },
    [S.entityPos]: reposition,
    [S.knockback]: reposition,
    [S.entityHp]: (p) => {
      if (p.id === me.id) { me.hp = p.hp; me.maxHp = p.maxHp; return; }
      const e = entities.get(p.id);
      if (e) { e.hp = p.hp; e.maxHp = p.maxHp; e.dead = p.hp <= 0; }
    },
    [S.entityDead]: (p) => {
      const e = entities.get(p.id);
      if (!e) return;
      e.dead = true;
      e.hp = 0;
      // The server sends the loot of a kill right after this packet.
      if (p.killer === me.id && p.id !== me.id) lastKill = { x: e.x, y: e.y, at: Date.now() };
    },
    [S.selfAttr]: (p) => { Object.assign(me, { level: p.level, hp: p.hp, maxHp: p.maxHp, copper: p.copper }); },
    [S.sheet]: (p) => { Object.assign(me, { level: p.level, hp: p.hp, maxHp: p.maxHp, speed: p.speed || me.speed }); },
    [S.speed]: (p) => { me.speed = p.speed || me.speed; },
    [S.revive]: (p) => {
      if (p.id !== me.id) { const e = entities.get(p.id); if (e) Object.assign(e, { x: p.x, y: p.y, hp: p.hp, dead: false }); return; }
      Object.assign(me, { x: p.x, y: p.y, hp: p.hp, dead: false });
      deathInfo = null;
    },
    [S.death]: (p) => { me.dead = true; me.hp = 0; deathInfo = p; },
    [S.skills]: (p) => { me.party = p.party; me.mp = p.mp; skills.clear(); for (const s of p.skills) skills.set(s.id, s); },
    [S.mana]: (p) => { me.mp = p.mp; },
    [S.bag]: (p) => {
      const target = p.kind === 1 ? worn : bag;
      target.clear();
      for (const it of p.items) target.set(it.slot, it);
    },
    [S.groundAdd]: (p) => {
      const now = Date.now();
      for (const d of p.drops) {
        const own = d.fresh && lastKill && now - lastKill.at < 1000 && Math.max(Math.abs(d.x - lastKill.x), Math.abs(d.y - lastKill.y)) <= 3;
        drops.set(d.id, { ...d, seenAt: now, mine: !!own || drops.get(d.id)?.mine === true });
      }
    },
    [S.groundRemove]: (p) => { for (const id of p.ids) drops.delete(id); },
    [S.taskInfo]: ({ def }) => {
      const q = quests.get(def.id);
      if (q) q.def = def;
      else quests.set(def.id, { def, state: 0, counts: [] });
    },
    [S.taskUpdate]: (p) => {
      if (p.state >= 3) { quests.delete(p.task); return; }
      const q = quests.get(p.task);
      if (q) Object.assign(q, { state: p.state, counts: p.counts });
    },
    [S.teamInfo]: (p) => { team = { id: p.team, leader: p.leader, members: p.members }; },
  };

  function reposition(p) {
    if (p.id === me.id) { me.x = p.x; me.y = p.y; return; }
    const e = entities.get(p.id);
    if (e) { e.x = p.x; e.y = p.y; }
  }

  return {
    me, entities, drops, quests, skills, bag, worn,
    get team() { return team; },
    get deathInfo() { return deathInfo; },
    get stall() { return stall; },
    apply(id, packet) { if (packet) handlers[id]?.(packet); },
    // A new connection starts from what the server sends again.
    reset() {
      entities.clear(); drops.clear(); quests.clear(); skills.clear(); bag.clear(); worn.clear();
      team = { id: -1, leader: 0, members: [] };
      deathInfo = null;
      stall = null;
      lastKill = null;
      me.dead = false;
    },
    countItem(id) { let n = 0; for (const it of bag.values()) if (it.id === id) n += it.count; return n; },
    findItem(predicate) { for (const it of bag.values()) if (predicate(it)) return it; return null; },
  };
}

module.exports = { createModel };

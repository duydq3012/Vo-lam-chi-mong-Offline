const { test } = require("node:test"),
  assert = require("node:assert/strict");
const { Writer } = require("../src/network/codec.cjs");
const { readAttack, FLAG } = require("../src/combat/attack-packet.cjs");
const hitRoll = require("../src/combat/hit-roll.cjs");
const timing = require("../src/combat/timing.cjs");
const { defaults } = require("../src/gameplay/auto.cjs");

function player(id, known = {}, extra = {}) {
  const ws = {
    ready: true,
    readyState: 1,
    role: { id, name: "P" + id, party: 1, head: 10, level: 40, scene: 20001, x: 90, y: 94, known, ...extra },
  };
  ws.entity = { id, peer: ws, scene: 20001, x: ws.role.x, y: ws.role.y };
  return ws;
}
// A gameplay factory with stub send/world; `added` collects the entities it spawns (the training dummy).
function setup(players, { random = () => 0.99 } = {}) {
  const packets = [], added = [];
  const instances = new Map([[20001, { entities: new Map(players.map((p) => [p.role.id, p.entity])) }]]);
  const g = require("../src/gameplay/gameplay.cjs")({
    send: (to, id, fn) => {
      const w = new Writer();
      fn(w);
      packets.push({ to, id, b: w.bytes() });
    },
    clients: new Set(players),
    save: () => {},
    random,
    collision: { canStep: () => true },
    world: {
      instances,
      add: (e) => added.push(e),
      move: () => {},
      remove: () => {},
      observers: () => players,
    },
  });
  for (const ws of players) g.init(ws.role);
  return { g, packets, added };
}
const castPacket = (skill, target) => {
  const b = Buffer.alloc(8);
  b.writeInt32BE(skill);
  b.writeUInt32BE(target, 4);
  return b;
};
function withClock(fn) {
  const real = Date.now;
  let t = real();
  Date.now = () => t;
  try { return fn((ms) => { t += ms; }); } finally { Date.now = real; }
}
// Make the training dummy an engaged monster standing next to `ws`, so the next tick swings at it.
function fightingMonster(added, ws, level = 10) {
  const d = added.find((e) => e.actor?.id === 500001).actor;
  Object.assign(d, { cfgId: 1, level, ai: { next: 0, attack: 0, target: ws.role.id, goal: null } });
  return d;
}

test("crit and dodge chances: none without a rating, capped, and Tu Di SÆ¡n Lá»±c resists crit", () => {
  assert.equal(hitRoll.chance(0, 50, 0.5), 0);
  assert.equal(hitRoll.dodged({ dodge: 0, attackerLevel: 10, random: () => 0 }), false);
  assert.equal(hitRoll.critical({ crit: 0, defenderLevel: 10, random: () => 0 }), false);
  assert.equal(hitRoll.chance(1e9, 1, hitRoll.CRIT_CAP), hitRoll.CRIT_CAP);
  assert.equal(hitRoll.chance(1e9, 1, hitRoll.DODGE_CAP), hitRoll.DODGE_CAP);
  const plain = hitRoll.critChance(100, 10, {});
  assert.ok(plain > 0);
  assert.equal(hitRoll.critChance(100, 10, { known: { 53009: { level: 25 } } }), plain * 0.5);
  assert.equal(hitRoll.critChance(100, 10, { known: { 53009: { level: 50 } } }), 0);
  assert.equal(hitRoll.dodged({ dodge: 50, attackerLevel: 10, random: () => 0 }), true);
  assert.equal(hitRoll.dodged({ dodge: 50, attackerLevel: 10, random: () => 0.99 }), false);
});

test("a crit on a monster deals 1.5x and carries the CRIT flag", () => {
  const hit = (random) => {
    const ws = player(100001, { 50000: { level: 1, slot: 0 } }, { points: [0, 0, 30, 0] });
    const { g, packets } = setup([ws], { random });
    try {
      g.dummy(ws);
      g.handle(ws, 200, castPacket(50000, 500001));
      return readAttack(packets.find((p) => p.id === 109).b);
    } finally { g.effects.close(); }
  };
  const normal = hit(() => 0.99), crit = hit(() => 0);
  assert.equal(normal.flags & FLAG.CRIT, 0);
  assert.equal(crit.flags & FLAG.CRIT, FLAG.CRIT);
  assert.equal(crit.dmg, Math.floor(normal.dmg * 1.5));
});

test("a player with dodge can avoid a monster's swing: MISS flag, no HP lost", () => {
  const ws = player(100001, {}, { points: [0, 0, 30, 0] });
  const { g, packets, added } = setup([ws], { random: () => 0 });
  try {
    g.dummy(ws);
    const d = fightingMonster(added, ws);
    ws.role.combat.hp = 900;
    g.tick(ws);
    const swing = packets.filter((p) => p.id === 109).map((p) => readAttack(p.b)).find((a) => a.attacker === d.id);
    assert.ok(swing, "the monster swung");
    assert.equal(swing.flags & FLAG.MISS, FLAG.MISS);
    assert.equal(swing.dmg, 0);
    assert.equal(ws.role.combat.hp, 900);
  } finally { g.effects.close(); }
});

test("CÃ n KhÃ´n Äáº¡i NÃ£ Di moves a monster's hit onto a nearby enemy player", () => {
  const victim = player(100001, { 58005: { level: 1 } }),
    other = player(100002, {}, { x: 92 });
  victim.role.pkPursue = [other.role.id];
  const { g, added } = setup([victim, other], { random: () => 0 });
  try {
    g.dummy(victim);
    fightingMonster(added, victim);
    victim.role.combat.hp = 900;
    other.role.combat.hp = 900;
    g.tick(victim);
    assert.equal(victim.role.combat.hp, 900);
    assert.ok(other.role.combat.hp < 900);
  } finally { g.effects.close(); }
});

test("CÃ n KhÃ´n Äáº¡i NÃ£ Di moves a PvP hit onto another enemy of the victim", () => {
  const attacker = player(100001, { 50000: { level: 1, slot: 0 } }),
    victim = player(100002, { 58005: { level: 1 } }, { x: 91 }),
    third = player(100003, {}, { x: 91 });
  attacker.role.pkPursue = [victim.role.id];
  victim.role.pkPursue = [third.role.id];
  const { g } = setup([attacker, victim, third], { random: () => 0 });
  try {
    for (const ws of [attacker, victim, third]) ws.role.combat.hp = 900;
    g.handle(attacker, 200, castPacket(50000, victim.role.id));
    assert.equal(victim.role.combat.hp, 900);
    assert.ok(third.role.combat.hp < 900);
  } finally { g.effects.close(); }
});

test("a cast the action delay blocks gets S215, and S213 advertises the wait the server enforces", () => {
  withClock((advance) => {
    const ws = player(100001, { 50000: { level: 1, slot: 0 }, 51011: { level: 1, slot: 1 } });
    const { g, packets } = setup([ws]);
    try {
      g.dummy(ws);
      const delay = timing.actionDelay(ws.role);
      assert.ok(delay > timing.cooldown(ws.role, { id: 50000 }));
      g.handle(ws, 200, castPacket(50000, 500001));
      assert.equal(packets.find((p) => p.id === 213).b.readUInt32BE(5), delay);
      const fails = () => packets.filter((p) => p.id === 215).map((p) => [p.b.readInt32BE(0), p.b[4]]);
      advance(200);
      g.handle(ws, 200, castPacket(51011, 500001));
      advance(200);
      g.handle(ws, 200, castPacket(50000, 500001));
      assert.deepEqual(fails(), [[51011, 7], [50000, 7]]);
      advance(delay);
      const hits = packets.filter((p) => p.id === 109).length;
      g.handle(ws, 200, castPacket(51011, 500001));
      assert.equal(packets.filter((p) => p.id === 109).length, hits + 1);
      advance(delay);
      g.handle(ws, 200, castPacket(51011, 500001));
      assert.deepEqual(fails().at(-1), [51011, 2]);
      ws.role.combat.cooldowns = {};
      ws.role.combat.castUntil = 0;
      ws.role.combat.mp = 0;
      ws.role.combat.mpAt = Date.now();
      g.handle(ws, 200, castPacket(51011, 500001));
      assert.deepEqual(fails().at(-1), [51011, 3]);
    } finally { g.effects.close(); }
  });
});

test("treo mÃ¡y keeps attacking when a ticked support skill cannot be cast", () => {
  for (const [skill, flag, extra] of [
    [58001, "isAutoUsePoXueKuangSha", {}],
    [6003, "isAutoUseFuQiShouHu", {}],
  ]) {
    withClock((advance) => {
      const ws = player(100001, { 50000: { level: 1, slot: 0 }, [skill]: { level: 1 } }, extra);
      ws.role.autoConfig = { ...defaults(), [flag]: 1 };
      const { g, packets } = setup([ws]);
      try {
        g.dummy(ws);
        g.auto.handle(ws, 1121, Buffer.from([1]));
        for (let i = 0; i < 20; i++) { advance(500); g.auto.tick(ws); }
        const hits = packets.filter((p) => p.id === 109).length;
        const notices = packets.filter((p) => p.id === 112 && p.b.includes(Buffer.from("Thá»§ Há»™")) || p.id === 112 && p.b.includes(Buffer.from("1000 NL"))).length;
        assert.ok(hits >= 5, `skill ${skill}: auto attacked ${hits} times`);
        assert.ok(notices <= 1, `skill ${skill}: ${notices} refusal notices`);
      } finally { g.effects.close(); }
    });
  }
});

test("a manual support press that is refused is not put on a wait", () => {
  const ws = player(100001, { 58001: { level: 1 } });
  const { g } = setup([ws]);
  try {
    g.handle(ws, 200, castPacket(58001, ws.role.id));
    assert.equal(ws.role.combat.cooldowns[58001], undefined);
  } finally { g.effects.close(); }
});

test("regenerating ná»™i lá»±c is pushed to the client with S212", () => {
  withClock((advance) => {
    const ws = player(100001);
    const { g, packets } = setup([ws]);
    try {
      g.tick(ws);
      ws.role.combat.mp = 500;
      ws.role.combat.mpAt = Date.now();
      const mpPackets = () => packets.filter((p) => p.id === 212).map((p) => p.b.readInt32BE(0));
      const before = mpPackets().length;
      advance(1000);
      g.tick(ws);
      assert.deepEqual(mpPackets().slice(before), [505]);
      g.tick(ws);
      assert.equal(mpPackets().length, before + 1, "no repeat inside the same second");
      advance(1000);
      g.tick(ws);
      assert.deepEqual(mpPackets().slice(before), [505, 510]);
    } finally { g.effects.close(); }
  });
});

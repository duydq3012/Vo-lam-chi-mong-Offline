const { test } = require("node:test"),
  assert = require("node:assert/strict");
const { Writer } = require("../src/network/codec.cjs");
const {
  createAuto,
  defaults,
  writeConfig,
  readConfig,
  configSize,
} = require("../src/gameplay/auto.cjs");
function setup({ targets, ...deps } = {}) {
  let time = 1000,
    saved = 0,
    packets = [],
    casts = [];
  const ws = {
    ready: true,
    readyState: 1,
    role: {
      scene: 20001,
      x: 85,
      y: 92,
      party: 1,
      known: { 51011: { slot: 1 }, 50000: { slot: 2 } },
    },
  };
  const target = { id: 500001, x: 91, y: 94, hp: 2000000000 };
  const a = createAuto({
    send: (ws, id, fn) => {
      let w = new Writer();
      fn(w);
      packets.push({ id, b: w.bytes() });
    },
    save: () => saved++,
    definitions: require("../data/skills.json"),
    targets: () => targets || [target],
    cast: (...args) => casts.push(args),
    mana: () => 500,
    now: () => time,
    ...deps,
  });
  return {
    a,
    ws,
    target,
    packets,
    casts,
    advance: (n) => (time += n),
    saved: () => saved,
  };
}
test("auto config matches client wire fields and persists settings/sliders", () => {
  let s = setup(),
    c = defaults();
  c.charSkill = 51011;
  let w = new Writer();
  writeConfig(w, c);
  assert.equal(w.bytes().length, configSize);
  assert.deepEqual(readConfig(w.bytes()), c);
  assert.throws(() => readConfig(Buffer.alloc(1)));
  s.a.handle(s.ws, 1120, w.bytes());
  assert.equal(s.saved(), 1);
  assert.equal(s.ws.role.autoConfig.charSkill, 51011);
  assert.equal(s.packets.at(-1).id, 1132);
  assert.equal(s.packets.at(-1).b[0], 0);
  s.a.handle(s.ws, 1122, Buffer.from([90, 70, 50]));
  assert.equal(s.ws.role.autoConfig.hpCount, 90);
  assert.equal(s.packets.at(-1).b[0], 1);
});
test("auto selects target, asks original client to walk, casts repeatedly and stops", () => {
  let s = setup();
  s.a.handle(s.ws, 1121, Buffer.from([1]));
  assert.equal(s.packets[0].id, 1131);
  s.a.tick(s.ws);
  assert.ok(
    s.packets.some((p) => p.id === 1134 && p.b.readUInt32BE() === s.target.id),
  );
  assert.ok(s.packets.some((p) => p.id === 1135));
  assert.equal(s.casts.length, 0);
  s.ws.role.x = 88;
  s.ws.role.y = 94;
  s.advance(2000);
  s.a.tick(s.ws);
  assert.equal(s.casts.length, 1);
  assert.equal(s.casts[0][2].readInt32BE(), 51011);
  s.advance(1000);
  s.a.tick(s.ws);
  assert.equal(s.casts.length, 2);
  s.a.handle(s.ws, 1121, Buffer.from([0]));
  s.advance(1000);
  s.a.tick(s.ws);
  assert.equal(s.casts.length, 2);
  assert.equal(s.ws.auto, null);
});
test("auto honors single skill, range, pause/resume, expiry and scene change", () => {
  let s = setup();
  s.ws.role.autoConfig = { ...defaults(), charSkill: 51011, afkRangeCount: 2 };
  s.a.handle(s.ws, 1121, Buffer.from([1]));
  s.a.tick(s.ws);
  assert.equal(s.casts.length, 0);
  assert.equal(s.packets.filter((p) => p.id === 1135).length, 0);
  s.ws.role.autoConfig.afkRangeCount = 20;
  s.a.handle(s.ws, 1121, Buffer.from([2]));
  s.a.tick(s.ws);
  assert.equal(s.packets.filter((p) => p.id === 1135).length, 0);
  s.a.handle(s.ws, 1121, Buffer.from([1]));
  s.ws.role.x = 89;
  s.ws.role.y = 94;
  s.a.tick(s.ws);
  assert.equal(s.casts[0][2].readInt32BE(), 51011);
  s.advance(3600001);
  s.a.tick(s.ws);
  assert.equal(s.ws.auto, null);
  s.a.handle(s.ws, 1121, Buffer.from([1]));
  s.ws.role.scene = 20002;
  s.a.tick(s.ws);
  assert.equal(s.ws.auto, null);
});
test("guild area skill is selectable; passive and foreign-faction skills are rejected", () => {
  const s = setup();
  s.ws.role.known[53021] = { level: 1, slot: 3 };
  let c = { ...defaults(), charSkill: 53021 };
  let w = new Writer();
  writeConfig(w, c);
  s.a.handle(s.ws, 1120, w.bytes());
  assert.equal(s.ws.role.autoConfig.charSkill, 53021);
  s.ws.role.x = 89;
  s.ws.role.y = 94;
  s.a.handle(s.ws, 1121, Buffer.from([1]));
  s.a.tick(s.ws);
  assert.equal(s.casts[0][2].readInt32BE(), 53021);
  for (const id of [53020, 51021]) {
    s.ws.role.known[id] = { level: 1, slot: 0 };
    w = new Writer();
    writeConfig(w, { ...c, charSkill: id });
    s.a.handle(s.ws, 1120, w.bytes());
    assert.equal(s.ws.role.autoConfig.charSkill, 53021);
  }
});
test("support checkbox casts on self, waits for buff expiry and skips healing at full HP", () => {
  const s = setup();
  s.ws.role.id = 100001;
  s.ws.role.x = 89;
  s.ws.role.y = 94;
  s.ws.role.known[52008] = { level: 1, slot: 0 };
  s.ws.role.known[52006] = { level: 1, slot: 0 };
  s.ws.role.autoConfig = {
    ...defaults(),
    isAutoUseZhanYiJiAng: 1,
    isAutoUseGeKongDuQi: 1,
  };
  s.a.handle(s.ws, 1121, Buffer.from([1]));
  s.a.tick(s.ws);
  assert.equal(s.casts[0][2].readInt32BE(), 52008);
  assert.equal(s.casts[0][2].readUInt32BE(4), 100001);
  s.ws.role.combat = { buffs: { 52008: { until: 10000 } } };
  s.advance(1000);
  s.a.tick(s.ws);
  assert.equal(s.casts[1][2].readInt32BE(), 51011);
  s.advance(10000);
  s.a.tick(s.ws);
  assert.equal(s.casts[2][2].readInt32BE(), 52008);
});
test("guild auto resumes exactly when cooldown ends, without 250ms polling delay", () => {
  const s=setup();
  s.ws.role.known[53021]={level:1,slot:3};
  s.ws.role.attackSpeedBonus=2000;
  s.ws.role.autoConfig={...defaults(),charSkill:53021};
  s.ws.role.x=89;s.ws.role.y=94;
  s.a.handle(s.ws,1121,Buffer.from([1]));s.a.tick(s.ws);
  assert.equal(s.casts.length,1);
  s.ws.role.combat={cooldowns:{53021:1860},castUntil:1283};
  s.advance(300);s.a.tick(s.ws);
  s.advance(559);s.a.tick(s.ws);assert.equal(s.casts.length,1);
  s.advance(1);s.a.tick(s.ws);assert.equal(s.casts.length,2);
});
test("auto casts as soon as it enters range, before estimated walking timeout", () => {
  const s=setup();
  s.ws.role.autoConfig={...defaults(),charSkill:51011};
  s.a.handle(s.ws,1121,Buffer.from([1]));s.a.tick(s.ws);
  assert.ok(s.ws.auto.moveUntil>1050);
  s.ws.role.x=89;s.ws.role.y=94;s.advance(50);s.a.tick(s.ws);
  assert.equal(s.casts.length,1);
  assert.equal(s.ws.auto.moveUntil,0);
});
test("auto waits for current action to finish without attempting a rejected cast",()=>{
  const s=setup();s.ws.role.x=89;s.ws.role.y=94;
  s.ws.role.combat={castUntil:1200};
  s.a.handle(s.ws,1121,Buffer.from([1]));s.a.tick(s.ws);assert.equal(s.casts.length,0);
  s.advance(200);s.a.tick(s.ws);assert.equal(s.casts.length,1);
});
test("C1140 is answered with S1141 in the client's layout, or sceneId 0 when there is no spot", () => {
  const spot = { sceneId: 20002, x: 108, y: 19, monsterId: 1140, level: 12, name: "Sơn Tặc" };
  const s = setup({ spot: () => spot });
  assert.equal(s.a.handle(s.ws, 1140, Buffer.alloc(0)), true);
  const b = s.packets.at(-1).b;
  assert.equal(s.packets.at(-1).id, 1141);
  assert.deepEqual(
    [b.readInt32BE(0), b.readInt16BE(4), b.readInt16BE(6), b.readInt32BE(8), b.readUInt16BE(12), b.toString("utf8", 16, 16 + b.readUInt16BE(14))],
    [20002, 108, 19, 1140, 12, "Sơn Tặc"],
  );
  assert.equal(b.length, 16 + Buffer.byteLength("Sơn Tặc"));
  const none = setup();
  none.a.handle(none.ws, 1140, Buffer.alloc(0));
  assert.equal(none.packets.at(-1).b.readInt32BE(0), 0);
  assert.throws(() => none.a.handle(none.ws, 1140, Buffer.alloc(1)), /length/);
});
for (const [label, charSkill] of [["not learned", 51021], ["not an attack of this faction", 53020]])
  test(`auto falls back to the basic attack when the stored skill is ${label}`, () => {
    const s = setup();
    if (charSkill === 53020) s.ws.role.known[charSkill] = { level: 1, slot: 0 };
    s.ws.role.autoConfig = { ...defaults(), charSkill };
    s.ws.role.x = 90;
    s.ws.role.y = 94;
    s.a.handle(s.ws, 1121, Buffer.from([1]));
    s.a.tick(s.ws);
    s.advance(1000);
    s.a.tick(s.ws);
    assert.deepEqual(s.casts.map((c) => c[2].readInt32BE()), [50000, 50000]);
    assert.equal(s.packets.filter((p) => p.id === 112).length, 1, "the player is told once");
    assert.equal(s.ws.role.autoConfig.charSkill, charSkill, "the stored choice is kept");
  });
test("paused time does not use up afkTime", () => {
  const s = setup();
  s.ws.role.autoConfig = { ...defaults(), afkTime: 1 };
  const start = (v) => s.a.handle(s.ws, 1121, Buffer.from([v]));
  start(1);
  s.advance(10000);
  start(2);
  s.advance(20000);
  start(2);
  s.advance(100000);
  s.a.tick(s.ws);
  assert.ok(s.ws.auto, "a paused session does not expire");
  start(1);
  assert.equal(s.packets.filter((p) => p.id === 1133).at(-1).b.readInt32BE(1), 1);
  s.advance(49000);
  s.a.tick(s.ws);
  assert.ok(s.ws.auto);
  s.advance(1000);
  s.a.tick(s.ws);
  assert.equal(s.ws.auto, null);
});
test("auto attacks quest monsters before nearer ones, and the nearest when no quest monster is in range", () => {
  const near = { id: 1, cfgId: 1000, x: 86, y: 92, hp: 10 }, quest = { id: 2, cfgId: 1010, x: 95, y: 92, hp: 10 };
  const far = { id: 3, cfgId: 1010, x: 140, y: 92, hp: 10 };
  const pick = (list) => {
    const s = setup({ targets: list, questTargets: () => new Set([1010]) });
    s.a.handle(s.ws, 1121, Buffer.from([1]));
    s.a.tick(s.ws);
    return s.packets.find((p) => p.id === 1134).b.readUInt32BE();
  };
  assert.equal(pick([near, quest]), 2);
  assert.equal(pick([near, far]), 1);
});
test("isAfkOverComeback acts when the time runs out, not on a manual stop or a scene change", () => {
  let returned = 0;
  const s = setup({ finished: () => returned++ });
  const begin = () => s.a.handle(s.ws, 1121, Buffer.from([1]));
  const expire = () => { s.advance(61000); s.a.tick(s.ws); };
  s.ws.role.autoConfig = { ...defaults(), afkTime: 1 };
  begin(); expire();
  assert.equal(returned, 0, "flag off");
  s.ws.role.autoConfig.isAfkOverComeback = 1;
  begin(); s.a.handle(s.ws, 1121, Buffer.from([0]));
  begin(); s.ws.role.scene = 20002; s.a.tick(s.ws); s.ws.role.scene = 20001;
  assert.equal(returned, 0);
  begin(); expire();
  assert.equal(returned, 1);
  assert.equal(s.ws.auto, null);
});
test("a monster an active quest wants is found out to 30 tiles; other monsters keep the chosen range", () => {
  // Công Thành Chiến: the objective point is 25 tiles from where Đao Binh spawn.
  const quest = { id: 600003, cfgId: 1440, x: 85 + 25, y: 92, hp: 100 },
    other = { id: 600004, cfgId: 1450, x: 85, y: 92 + 25, hp: 100 },
    beyond = { id: 600005, cfgId: 1440, x: 85 + 31, y: 92, hp: 100 };
  let s = setup({ targets: [other, beyond], questTargets: () => new Set([1440]) });
  s.a.handle(s.ws, 1121, Buffer.from([1]));
  s.a.tick(s.ws);
  assert.equal(s.ws.auto.target, 0, "nothing in range: 25 tiles for a plain monster, 31 for a quest one");
  s = setup({ targets: [other, quest], questTargets: () => new Set([1440]) });
  s.a.handle(s.ws, 1121, Buffer.from([1]));
  s.a.tick(s.ws);
  assert.equal(s.ws.auto.target, quest.id);
});

test("Né BOSS skips bosses unless an active quest wants them", () => {
  const boss = { id: 600001, cfgId: 9001, x: 86, y: 93, hp: 100 },
    mob = { id: 600002, cfgId: 1010, x: 90, y: 96, hp: 100 };
  let s = setup({ targets: [boss, mob], isBoss: (d) => d.cfgId === 9001 });
  s.ws.role.autoConfig = { ...defaults(), isHideBoss: 1 };
  s.a.handle(s.ws, 1121, Buffer.from([1]));
  s.a.tick(s.ws);
  assert.equal(s.ws.auto.target, mob.id);
  s = setup({ targets: [boss, mob], isBoss: (d) => d.cfgId === 9001, questTargets: () => new Set([9001]) });
  s.ws.role.autoConfig = { ...defaults(), isHideBoss: 1 };
  s.a.handle(s.ws, 1121, Buffer.from([1]));
  s.a.tick(s.ws);
  assert.equal(s.ws.auto.target, boss.id);
  s = setup({ targets: [boss, mob], isBoss: (d) => d.cfgId === 9001 });
  s.a.handle(s.ws, 1121, Buffer.from([1]));
  s.a.tick(s.ws);
  assert.equal(s.ws.auto.target, boss.id);
});

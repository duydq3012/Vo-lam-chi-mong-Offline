// Treo máy (server/src/gameplay/auto.cjs): panel input the client does not bound, monsters it cannot
// walk up to, and a dead character pressing Z.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Writer, isProtocolError } = require("../src/network/codec.cjs");
const { createAuto, defaults, writeConfig, readConfig } = require("../src/gameplay/auto.cjs");

function setup({ targets, ...deps } = {}) {
  let time = 1000;
  const packets = [], casts = [];
  const ws = {
    ready: true,
    readyState: 1,
    role: { scene: 20001, x: 85, y: 92, party: 1, known: { 51011: { slot: 1 }, 50000: { slot: 2 } }, combat: { hp: 100 } },
  };
  const a = createAuto({
    send: (ws, id, fn) => { const w = new Writer(); fn(w); packets.push({ id, b: w.bytes() }); },
    save: () => {},
    definitions: require("../data/skills.json"),
    targets: () => targets,
    cast: (...args) => casts.push(args),
    mana: () => 500,
    now: () => time,
    ...deps,
  });
  return { a, ws, packets, casts, advance: (n) => (time += n) };
}
const configBytes = (c) => { const w = new Writer(); writeConfig(w, c); return w.bytes(); };

test("a range or time of 0 from the treo máy panel is clamped instead of closing the socket", () => {
  const c = readConfig(configBytes({ ...defaults(), afkRangeCount: 0, afkTime: 0, hpCount: 0 }));
  assert.equal(c.afkRangeCount, 1);
  assert.equal(c.afkTime, 1);
  assert.equal(c.hpCount, 0);
  const big = readConfig(configBytes({ ...defaults(), afkRangeCount: 255, afkTime: 99999, spCount: 200 }));
  assert.equal(big.afkRangeCount, 100);
  assert.equal(big.afkTime, 500);
  assert.equal(big.spCount, 100);

  const s = setup({ targets: [] });
  s.a.handle(s.ws, 1120, configBytes({ ...defaults(), afkRangeCount: 0, afkTime: 0 }));
  assert.equal(s.ws.role.autoConfig.afkRangeCount, 1);
  assert.equal(s.packets.at(-1).id, 1132);
  // A wrong body length is still a protocol error.
  let error;
  try { readConfig(Buffer.alloc(1)); } catch (e) { error = e; }
  assert.ok(isProtocolError(error));
});

test("a monster it cannot walk up to is set aside and the next one is fought, without ending treo máy", () => {
  const far = { id: 1, x: 95, y: 92, hp: 1000 }, other = { id: 2, x: 100, y: 92, hp: 1000 };
  const s = setup({ targets: [far, other] });
  s.ws.role.autoConfig = { ...defaults(), charSkill: 51011 };
  s.a.handle(s.ws, 1121, Buffer.from([1]));
  // The role never moves: five walks toward the nearest monster, then it is skipped.
  for (let i = 0; i < 8; i++) { s.a.tick(s.ws); s.advance(11000); }
  assert.ok(s.ws.auto, "treo máy keeps running");
  assert.equal(s.packets.filter((p) => p.id === 1131 && p.b[0] === 0).length, 0);
  const picked = s.packets.filter((p) => p.id === 1134).map((p) => p.b.readUInt32BE());
  assert.deepEqual(picked.slice(0, 2), [1, 2]);
  const walks = s.packets.filter((p) => p.id === 1135).map((p) => p.b.readInt16BE(0));
  assert.deepEqual(walks.slice(0, 6), [95, 95, 95, 95, 95, 100]);
  // Once the set-aside time is over the nearest monster is tried again.
  s.ws.auto.target = 0;
  s.advance(30000);
  s.a.tick(s.ws);
  assert.equal(s.packets.filter((p) => p.id === 1134).at(-1).b.readUInt32BE(), 1);
});

test("every monster unreachable: treo máy idles without a target instead of stopping", () => {
  const s = setup({ targets: [{ id: 7, x: 99, y: 92, hp: 1000 }] });
  s.ws.role.autoConfig = { ...defaults(), charSkill: 51011 };
  s.a.handle(s.ws, 1121, Buffer.from([1]));
  for (let i = 0; i < 6; i++) { s.a.tick(s.ws); s.advance(11000); }
  for (let i = 0; i < 4; i++) { s.a.tick(s.ws); s.advance(1000); }
  assert.ok(s.ws.auto);
  assert.equal(s.ws.auto.target, 0);
  assert.equal(s.packets.filter((p) => p.id === 1135).length, 5);
});

test("a dead character cannot start treo máy and an open session does not loot or drink", () => {
  let looted = 0, supplied = 0;
  const s = setup({ targets: [], loot: () => (looted++, false), supply: () => supplied++ });
  s.ws.role.combat.hp = 0;
  s.a.handle(s.ws, 1121, Buffer.from([1]));
  assert.equal(s.ws.auto ?? null, null);
  assert.deepEqual([...s.packets.find((p) => p.id === 1131).b], [0]);
  assert.ok(s.packets.some((p) => p.id === 112));

  s.ws.role.combat.hp = 100;
  s.a.handle(s.ws, 1121, Buffer.from([1]));
  assert.ok(s.ws.auto);
  s.ws.role.combat.hp = 0;
  s.a.tick(s.ws);
  assert.equal(looted, 0);
  assert.equal(supplied, 0);
  s.ws.role.combat.hp = 100;
  s.a.tick(s.ws);
  assert.equal(looted, 1);
  assert.equal(supplied, 1);
});

// Builders for the client packets the bots send and parsers for the server packets they read.
// Ids and layouts follow server/src (app.cjs, gameplay/*.cjs).
'use strict';
const { Writer, Reader } = require('./codec.cjs');

const C = Object.freeze({
  hello: 1, ready: 2, stop: 3, chat: 4, attack: 6, leave: 9, use: 260, equip: 261, openShop: 266, buy: 267,
  sell: 268, pickup: 270, talk: 300, accept: 302, taskTalk: 303, complete: 304, acceptable: 307, sheet: 370,
  chat2: 390, friendAnswer: 394, friendList: 407, friendAdd: 409, teamInvite: 421, teamAnswer: 422,
  teamLeave: 424, teamApplyAnswer: 427, teamInfo: 430, teamList: 431, rankList: 500, rankOwn: 502,
  revive: 801, mall: 840, trade: 870, look: 1500, cast: 200, pong: 10003, portal: 10051, walk: 10061,
  heartbeat: 40301,
  split: 263, stallList: 2120, stallRemove: 2121, stallName: 2122, stallView: 2123, stallBuy: 2124,
  stallMarket: 2125, mailClaimAll: 2403, mailDeleteRead: 2405, abandon: 305, catchStart: 354, catchEnd: 357,
});

const S = Object.freeze({
  welcome: 101, enterScene: 102, entityEnter: 103, entityLeave: 104, entityWalk: 105, entityStop: 106,
  entityPos: 107, chat: 108, attack: 109, entityHp: 110, entityDead: 111, notice: 112, selfAttr: 113,
  kick: 114, revive: 115, look: 116, leaveGame: 119, skills: 211, mana: 212, cooldown: 213, castShow: 214,
  castFail: 215, bag: 241, gain: 244, shopList: 246, shopDone: 247, groundAdd: 250, groundRemove: 251,
  menu: 320, taskInfo: 321, taskUpdate: 322, taskMarks: 323, taskResult: 324, sheet: 380, chat2: 400,
  friendAdded: 402, friendRequest: 405, friendRows: 414, teamInfo: 435, teamInvite: 437, teamList: 438,
  knockback: 217, speed: 614, death: 813, mall: 851, tradeInvite: 871, tradeOpen: 872, tradeLock: 876,
  tradeResult: 877, rankList: 510, rankOwn: 512, look1510: 1510, ping: 10002,
  stallMine: 2140, stallView: 2141, stallMarket: 2142, stallSold: 2143, mailResult: 2424, capture: 362,
});

const names = new Map([
  ...Object.entries(C).map(([k, v]) => ['out:' + v, 'C.' + k]),
  ...Object.entries(S).map(([k, v]) => ['in:' + v, 'S.' + k]),
]);
const packetName = (dir, id) => names.get(dir + ':' + id);

// Walk directions in wire order: NW, N, NE, E, SE, S, SW, W.
const DX = [-1, 0, 1, 1, 1, 0, -1, -1];
const DY = [-1, -1, -1, 0, 1, 1, 1, 0];
const directionOf = (dx, dy) => DX.findIndex((x, i) => x === dx && DY[i] === dy);

function build(name, fill = () => {}, info) {
  const w = new Writer();
  fill(w);
  return { id: C[name], body: w.bytes(), info };
}

const i32s = (name, ...values) => build(name, (w) => values.forEach((v) => w.i32(v)));
const trade = (op, fill, info) => build('trade', (w) => { w.u8(op); if (fill) fill(w); }, { op, ...info });

const out = {
  // The token stays out of `info`, which is what gets logged.
  hello: (token, roleId) => build('hello', (w) => w.u16(3).str(token).i32(roleId), { roleId }),
  ready: (scene) => build('ready', (w) => w.i32(scene), { scene }),
  stop: (x, y, dir) => build('stop', (w) => w.i16(x).i16(y).u8(dir), { x, y }),
  // `dirs` holds at most 120 one-tile steps, packed two per byte, high nibble first.
  walk: (x, y, dirs) => build('walk', (w) => {
    if (dirs.length > 120) throw new Error('walk too long');
    const packed = Buffer.alloc(Math.ceil(dirs.length / 2));
    dirs.forEach((d, i) => { packed[i >> 1] |= i % 2 ? d : d << 4; });
    w.i16(x).i16(y).u8(dirs.length).raw(packed).u8(0);
  }, { x, y, n: dirs.length }),
  chat: (channel, text) => build('chat', (w) => w.u8(channel).str(text), { channel, text }),
  chat2: (channel, target, text) => build('chat2', (w) => w.u8(channel).str(target).str(text), { channel, target, text }),
  attack: (target) => build('attack', (w) => w.u32(target), { target }),
  cast: (skill, target) => build('cast', (w) => w.i32(skill).u32(target), { skill, target }),
  leave: (kind = 2) => build('leave', (w) => w.u8(kind), { kind }),
  use: (item, slot, count = 1) => build('use', (w) => w.i32(item).i16(slot).i32(count), { item, slot, count }),
  equip: (slot) => build('equip', (w) => w.i16(slot).u8(1).i16(0), { slot }),
  openShop: (npc) => i32s('openShop', npc),
  buy: (npc, item, count) => build('buy', (w) => w.i32(npc).i32(item).i32(count), { npc, item, count }),
  sell: (npc, item, count, slot) => build('sell', (w) => w.i32(npc).i32(item).i32(count).i16(slot), { npc, item, count, slot }),
  pickup: (id) => build('pickup', (w) => w.i32(id), { id }),
  talk: (npc) => build('talk', (w) => w.i32(npc), { npc }),
  accept: (npc, task) => build('accept', (w) => w.i32(npc).i32(task), { npc, task }),
  taskTalk: (npc, task) => build('taskTalk', (w) => w.i32(npc).i32(task), { npc, task }),
  complete: (npc, task) => build('complete', (w) => w.i32(npc).i32(task), { npc, task }),
  acceptable: () => build('acceptable'),
  sheet: () => build('sheet'),
  friendAdd: (id) => build('friendAdd', (w) => w.u8(0).u32(id), { id }),
  friendAnswer: (id, accept) => build('friendAnswer', (w) => w.u32(id).u8(accept ? 1 : 0), { id, accept }),
  friendList: () => build('friendList', (w) => w.u8(0).u8(0).u32(1).u16(0).u8(10).str('')),
  teamInvite: (id) => build('teamInvite', (w) => w.u8(0).i32(id), { id }),
  teamAnswer: (accept, from) => build('teamAnswer', (w) => w.u8(accept ? 1 : 0).i32(from), { accept, from }),
  teamApplyAnswer: (accept, from) => build('teamApplyAnswer', (w) => w.u8(accept ? 1 : 0).i32(from), { accept, from }),
  teamLeave: () => build('teamLeave'),
  teamInfo: () => build('teamInfo'),
  teamList: (page = 1) => build('teamList', (w) => w.u16(page)),
  rankList: () => build('rankList', (w) => w.i32(0)),
  rankOwn: () => build('rankOwn'),
  mall: (tab) => build('mall', (w) => w.u8(tab).i32(0), { tab }),
  look: (id) => build('look', (w) => w.i32(id), { id }),
  revive: (choice) => build('revive', (w) => w.u8(choice), { choice }),
  pong: (time) => build('pong', (w) => w.f64(time)),
  portal: (x, y) => build('portal', (w) => w.i16(x).i16(y), { x, y }),
  heartbeat: () => build('heartbeat'),
  tradeRequest: (id) => trade(1, (w) => w.i32(id), { target: id }),
  tradeAnswer: (accept, from) => trade(2, (w) => w.u8(accept ? 1 : 0).i32(from), { accept, from }),
  tradeCancel: () => trade(3),
  tradeAddItem: (slot) => trade(4, (w) => w.i16(slot).i16(0), { slot }),
  // Money kind 1 is copper.
  tradeCopper: (amount) => trade(6, (w) => w.u8(1).f64(amount), { amount }),
  tradeLock: () => trade(9),
  tradeConfirm: () => trade(10),
  split: (slot, count) => build('split', (w) => w.i16(slot).i32(count), { slot, count }),
  stallList: (slot, copper, gold = 0) => build('stallList', (w) => w.i16(slot).i32(copper).i32(gold), { slot, copper, gold }),
  stallRemove: (slot) => build('stallRemove', (w) => w.i16(slot), { slot }),
  stallName: (name) => build('stallName', (w) => w.str(name), { name }),
  stallView: (owner) => build('stallView', (w) => w.i32(owner), { owner }),
  // `row` is one row of S2141: its slot is the stall slot, and the rest must match the listing.
  stallBuy: (owner, row) => build('stallBuy', (w) => w.i32(owner).i16(row.slot).u32(row.lot).i32(row.id)
    .i32(row.copper).i32(row.gold).i32(row.count), { owner, slot: row.slot, item: row.id, copper: row.copper }),
  stallMarket: (page = 1, kind = 10, key = '') => build('stallMarket', (w) => w.i16(page).u8(kind).str(key), { page, kind }),
  mailClaimAll: () => build('mailClaimAll'),
  mailDeleteRead: () => build('mailDeleteRead'),
  abandon: (task) => build('abandon', (w) => w.i32(task), { task }),
  // Catching a wild horse: start on the horse, then finish after the 3 s the server announces.
  catchStart: (id) => build('catchStart', (w) => w.u32(id), { id }),
  catchEnd: () => build('catchEnd'),
};

function look(r) {
  const n = r.u8();
  for (let i = 0; i < n; i++) { r.u8(); r.i32(); }
}

function entity(r) {
  const id = r.u32(), type = r.u8();
  if (type === 1) {
    const name = r.str();
    r.i32(); r.i32(); r.u8();
    const level = r.u16(), x = r.i16(), y = r.i16();
    r.u8();
    const hp = r.i32(), maxHp = r.i32(), dead = r.u8() === 1;
    look(r);
    return { id, type: 'player', name, level, x, y, hp, maxHp, dead };
  }
  if (type === 3) {
    const name = r.str(), cfgId = r.i32();
    r.i32(); r.u8();
    const level = r.u16(), x = r.i16(), y = r.i16();
    r.u8();
    const hp = r.i32(), maxHp = r.i32(), dead = r.u8() === 1;
    return { id, type: 'monster', name, cfgId, level, x, y, hp, maxHp, dead };
  }
  return { id, type: 'other' };
}

function walkEnd(r) {
  const x0 = r.i16(), y0 = r.i16(), n = r.u8();
  let x = x0, y = y0, byte = 0;
  for (let i = 0; i < n; i++) {
    if (i % 2 === 0) byte = r.u8();
    const d = i % 2 ? byte & 15 : byte >> 4;
    x += DX[d] || 0;
    y += DY[d] || 0;
  }
  return { x0, y0, x, y, n };
}

function itemRecord(r) {
  const it = { slot: r.i16(), id: r.i32(), count: r.i32(), quality: r.u8(), bind: r.u8() === 1 };
  r.i32(); r.u8();
  for (let i = r.u8(); i > 0; i--) r.u8();
  for (let i = r.u8(); i > 0; i--) { r.u8(); r.i32(); }
  r.i32();
  for (let i = r.u8(); i > 0; i--) { r.i32(); r.u8(); r.i32(); }
  r.u8(); r.u8(); r.u8();
  return it;
}

const many = (count, fn) => Array.from({ length: count }, fn);
const stallRows = (r) => many(r.u8(), () => ({ ...itemRecord(r), copper: r.i32(), gold: r.i32(), lot: r.u32() }));
const taskNpc = (r) => ({ id: r.i32(), name: r.str(), sceneId: r.i32(), sceneName: r.str(), x: r.i16(), y: r.i16() });

function taskInfo(r) {
  const d = {
    id: r.i32(), type: r.u8(), name: r.str(), level: r.u16(), upLevel: r.u16(), endLevel: r.u16(),
    canAbandon: r.u8() === 1, premise: r.i32(),
  };
  d.acceptNpc = taskNpc(r);
  d.endNpc = taskNpc(r);
  d.exp = r.f64();
  d.copper = r.f64();
  d.rewards = many(r.u8(), () => ({ id: r.i32(), count: r.i32(), party: r.u8(), name: r.str(), icon: r.i32() }));
  d.objectives = many(r.u8(), () => ({
    kind: r.u8(), id: r.i32(), need: r.i32(), name: r.str(), sceneId: r.i32(), sceneName: r.str(), x: r.i16(), y: r.i16(),
  }));
  // Dialog pages follow; only their number matters (reading time).
  for (let i = 0; i < 4; i++) r.str();
  d.pages = {};
  for (let i = r.u8(); i > 0; i--) {
    const type = r.u8();
    r.i32();
    const pages = r.u8();
    d.pages[type] = pages;
    for (let j = 0; j < pages; j++) { r.i32(); r.str(); r.i32(); r.str(); r.str(); }
  }
  return d;
}

const parsers = {
  [S.welcome]: (r) => ({ id: r.u32(), name: r.str() }),
  [S.enterScene]: (r) => ({ scene: r.i32(), x: r.i16(), y: r.i16() }),
  [S.entityEnter]: (r) => { r.u16(); return { entity: entity(r) }; },
  [S.entityLeave]: (r) => ({ ids: many(r.u16(), () => r.u32()) }),
  [S.entityWalk]: (r) => ({ id: r.u32(), speed: r.u16(), ...walkEnd(r) }),
  [S.entityStop]: (r) => ({ id: r.u32(), x: r.i16(), y: r.i16() }),
  [S.entityPos]: (r) => ({ id: r.u32(), x: r.i16(), y: r.i16() }),
  [S.knockback]: (r) => ({ id: r.u32(), x: r.i16(), y: r.i16() }),
  [S.chat]: (r) => ({ channel: r.u8(), from: r.u32(), fromName: r.str(), text: r.str() }),
  [S.attack]: (r) => ({ attacker: r.u32(), target: r.u32(), skill: r.i32(), dmg: r.i32(), flags: r.u8(), hp: r.i32() }),
  [S.entityHp]: (r) => ({ id: r.u32(), hp: r.i32(), maxHp: r.i32() }),
  [S.entityDead]: (r) => ({ id: r.u32(), killer: r.u32() }),
  [S.notice]: (r) => ({ type: r.u8(), text: r.str() }),
  [S.selfAttr]: (r) => ({ level: r.u16(), exp: r.f64(), need: r.f64(), hp: r.i32(), maxHp: r.i32(), atk: r.i32(), def: r.i32(), copper: r.f64() }),
  [S.kick]: (r) => ({ reason: r.str() }),
  [S.revive]: (r) => ({ id: r.u32(), x: r.i16(), y: r.i16(), hp: r.i32() }),
  [S.look]: (r) => ({ id: r.u32() }),
  [S.leaveGame]: (r) => ({ ok: r.u8() === 1 }),
  [S.skills]: (r) => {
    const party = r.u8();
    r.u8();
    const mp = r.i32(), maxMp = r.i32();
    const skills = many(r.u8(), () => {
      const s = { id: r.i32(), level: r.u16(), slot: r.u8(), mpCost: r.u16(), cooldown: r.u32() };
      r.u32(); r.u32();
      return s;
    });
    return { party, mp, maxMp, skills };
  },
  [S.mana]: (r) => ({ mp: r.i32(), maxMp: r.i32() }),
  [S.cooldown]: (r) => { r.u8(); return { skill: r.i32(), ms: r.u32() }; },
  [S.castFail]: (r) => ({ skill: r.i32(), reason: r.u8() }),
  [S.bag]: (r) => { const kind = r.u8(), pages = r.u8(); return { kind, pages, items: many(r.u16(), () => itemRecord(r)) }; },
  [S.gain]: (r) => ({ item: r.i32(), count: r.i32() }),
  [S.shopList]: (r) => { const npc = r.i32(); r.u8(); return { npc, goods: many(r.u16(), () => ({ id: r.i32(), price: r.i32() })) }; },
  [S.shopDone]: (r) => ({ kind: r.u8(), item: r.i32(), count: r.i32(), amount: r.f64() }),
  [S.groundAdd]: (r) => ({
    drops: many(r.u16(), () => {
      const d = { id: r.u32() };
      d.fresh = r.u8() === 1; // just dropped, not merely come into view
      Object.assign(d, { x: r.i16(), y: r.i16(), item: r.i32(), count: r.i32() });
      d.quality = r.u8(); r.i32(); d.label = r.str(); d.rare = r.u8() === 1;
      return d;
    }),
  }),
  [S.groundRemove]: (r) => ({ ids: many(r.u16(), () => r.u32()) }),
  [S.menu]: (r) => ({ npc: r.i32() }),
  [S.taskInfo]: (r) => ({ def: taskInfo(r) }),
  [S.taskUpdate]: (r) => ({ task: r.i32(), state: r.u8(), counts: many(r.u8(), () => r.i32()) }),
  [S.taskResult]: (r) => ({ act: r.u8(), task: r.i32(), ok: r.u8() === 1, npc: r.i32() }),
  [S.sheet]: (r) => {
    const o = { level: r.u16(), exp: r.f64(), need: r.f64(), hp: r.i32(), maxHp: r.i32() };
    r.i32(); r.i32(); r.i32(); r.i32(); r.i32(); r.i32(); r.u16();
    o.speed = r.u16();
    return o;
  },
  [S.speed]: (r) => ({ speed: r.u16() }),
  [S.chat2]: (r) => {
    const channel = r.u8();
    r.u8();
    return { channel, from: r.u32(), fromName: r.str(), to: r.u32(), toName: r.str(), text: r.str() };
  },
  [S.friendRequest]: (r) => ({ from: r.u32(), name: r.str() }),
  [S.teamInfo]: (r) => {
    r.u32();
    const team = r.i32();
    r.u8(); r.u8(); r.u8(); r.u8(); r.str();
    const leader = r.i32();
    const members = many(r.u8(), () => {
      const m = { id: r.i32(), name: r.str() };
      r.u8(); r.u8(); r.u16(); r.i32(); r.i32(); r.str(); r.i32(); r.str(); r.i16(); r.i16(); r.u8();
      return m;
    });
    return { team, leader, members };
  },
  [S.teamInvite]: (r) => ({ type: r.u8(), from: r.i32(), name: r.str() }),
  [S.death]: (r) => {
    r.u8();
    const killer = r.u32(), name = r.str();
    r.u8(); r.u16();
    return { killer, name, free: r.u8() === 1 };
  },
  [S.tradeInvite]: (r) => ({ from: r.i32(), name: r.str() }),
  [S.tradeOpen]: (r) => ({ peer: r.i32(), name: r.str() }),
  [S.tradeLock]: (r) => ({ id: r.i32() }),
  [S.tradeResult]: (r) => {
    const ok = r.u8() === 1;
    if (!ok) return { ok, text: r.str() };
    return { ok };
  },
  [S.ping]: (r) => ({ time: r.f64(), rtt: r.u16() }),
  [S.stallMine]: (r) => ({ name: r.str(), rows: stallRows(r), open: r.u8() }),
  [S.stallView]: (r) => ({ owner: r.i32(), ownerName: r.str(), level: r.u16(), name: r.str(), rows: stallRows(r) }),
  [S.stallMarket]: (r) => ({
    pages: r.i16(), page: r.i16(),
    shops: many(r.u8(), () => ({ id: r.i32(), seller: r.str(), level: r.i32(), name: r.str(), items: r.u8(), souls: r.u8() })),
    total: r.i16(),
  }),
  [S.stallSold]: (r) => ({ h: r.u8(), m: r.u8(), s: r.u8(), buyer: r.str(), item: r.str(), copper: r.i32(), gold: r.i32() }),
};

// null for a packet the bots do not read.
function parse(id, body) {
  const fn = parsers[id];
  return fn ? fn(new Reader(body)) : null;
}

module.exports = { C, S, out, parse, packetName, DX, DY, directionOf };

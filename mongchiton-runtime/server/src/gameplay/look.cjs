// "Xem tin": view another character's sheet. C1500 Player (i32 id, plus u8 1 when opened from the
// ranking) is answered with S1510 in the field order of the client reader (chunk-66XOTRMY `D`).
// Offline characters can be viewed too. Optional tabs are not offered (pages = 0), so C1501 Page is
// never expected; a stray one is consumed without an answer.
const appearance = require('./appearance.cjs');
const { bodyPosition } = require('./inventory.cjs');
const { counts: setCounts } = require('./equip-sets.cjs');
const { requiredExp } = require('./progression.cjs');
const timing = require('../combat/timing.cjs');
const meridianData = require('../../data/meridian.json');

const C_PLAYER = 1500, C_PAGE = 1501, S_PLAYER = 1510;
const AWAY = { online: 0, offline: 1 };
const DEFAULT_BODY = 158;

// The first node of a branch (id ..01) is its completion award, not an acupoint.
const isAward = n => n.id % 100 === 1;
const acupoints = meridianData.nodes.filter(n => !isAward(n));
const awardId = new Map(meridianData.nodes.filter(isAward).map(n => [`${n.tier}:${n.branch}`, n.id]));

function openedAcupoints(m) {
  if (!m) return 0;
  return acupoints.filter(n => {
    if (n.tier !== m.tier) return n.tier < m.tier;
    const at = m.process?.[n.branch - 1] || 0;
    return at === awardId.get(`${n.tier}:${n.branch}`) || n.id <= at;
  }).length;
}

module.exports = function createLook({
  send, clients, roles, stats, currentHp, mana, pp, moveSpeed, held, writeItem, achievements, prestige,
}) {
  const notice = (ws, text) => send(ws, 112, w => w.u8(1).str(text));

  const guildName = r =>
    roles().find(a => a.guildData?.members?.some(m => m.id === r.id))?.guildData?.name || '';

  const spouseName = r => {
    const id = r.wedding?.spouse;
    if (!id) return '';
    return roles().find(a => a.id === id)?.name || r.wedding.spouseName || '';
  };

  function show(ws, target) {
    const peer = [...clients].find(p => p.ready && p.role?.id === target.id);
    // stats() first: it fills in the state that older or never-connected saves lack.
    const s = stats(target);
    const subject = peer || { role: target };
    const worn = target.inventory.slots.filter(it => bodyPosition(it.slot));
    const known = Object.values(target.known || {});
    const level = target.level || 1;
    const kungfu = known.reduce((sum, k) => sum + (k.level || 0), 0);
    const achieved = achievements.state(target).points;
    // A sitting pose saved on a disconnected character is stale.
    const figure = peer ? target : { ...target, meditating: false };

    // The panel never asks for item definitions, so they must arrive before the records.
    held(ws, worn);
    send(ws, S_PLAYER, w => {
      w.i32(target.id).str(target.name || '').u16(level).u8(target.party || 0)
        .str(guildName(target)).str(spouseName(target))
        .f64(target.exp || 0).f64(requiredExp(level))
        .i32(target.zhenqi.now).i32(target.zhenqi.max)
        .i32(currentHp(target)).i32(s.hp)
        .i32(mana(subject)).i32(s.mp)
        .i32(pp(subject)).i32(s.pp)
        .i32(s.atk).i32(s.def).i32(s.crit).i32(s.dodge)
        .u16(timing.attackSpeed(target)).u16(moveSpeed(subject))
        // A skill can be raised up to the character level (C1201).
        .f64(kungfu).f64(Math.max(kungfu, known.length * level))
        .u16(openedAcupoints(target.meridian)).u16(acupoints.length)
        .i32(achieved).i32(achievements.maxPoints)
        .i32(prestige(target))
        .i32(target.body > 1 ? target.body : DEFAULT_BODY);
      appearance.write(w, figure);
      w.u8(worn.length);
      for (const it of worn) writeItem(w, it);
      const sets = setCounts(target);
      w.u8(sets.length);
      for (const n of sets) w.u8(Math.min(255, n));
      // pages, flag icon (none), away, last seen (not recorded). The reader's optional couple trailer
      // belongs to an item in body slot 16, which cannot be worn here, so nothing follows.
      w.u32(0).u8(0).u8(peer ? AWAY.online : AWAY.offline).f64(0);
    });
  }

  function handle(ws, id, b) {
    if (id === C_PAGE) return true;
    if (id !== C_PLAYER) return false;
    if (b.length !== 4 && b.length !== 5) throw Error('look packet length');
    if (!ws.ready) return true;
    const targetId = b.readInt32BE(0);
    // The client shows its own message for self and sends nothing.
    if (targetId === ws.role.id) return true;
    const target = roles().find(r => r.id === targetId);
    if (!target) notice(ws, 'Không tìm thấy nhân vật này.');
    else show(ws, target);
    return true;
  }

  return { handle };
};

// Fixed inbound body sizes for codec.cjs validate(); C1500 is 4 or 5 bytes and is checked there.
module.exports.packets = { sizes: { [C_PAGE]: 9 } };

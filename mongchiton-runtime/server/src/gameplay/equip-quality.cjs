// Colour and extra attribute lines of a newly minted piece of equipment (LOCAL rules, weights and line
// counts in server/data/equip-quality.json, editable live in the admin panel). Monster drops, chests
// and the admin drop simulator all go through roll(), and Tẩy luyện uses the same line generator.
// The result is instance state: `quality` (S241 colour byte) and `opts` ({type, val}), which every
// item record already carries (inventory.writeInstanceTail) and equip-upgrade.cjs counts in combat.
// Both config objects are read at call time, so an admin edit applies at once.
const config = require('../../data/equip-quality.json');
const forge = require('../../data/equip-upgrade.json');
const itemAssets = require('../data/items.cjs');

const WHITE = 1;
// Rarest first: the order the weights are walked in.
const COLOURS = [['purple', 4], ['green', 3], ['blue', 2], ['white', WHITE]];
const MAX_LINES = 8; // the most setOpts (equip-upgrade.cjs) accepts
// Character gear the client can wear, and mount gear (21-31). Bows and Động Tiêu (position 19) are
// used up by the weapon panel and never worn, so a colour would mean nothing on them.
const gearPosition = (p) => (p >= 1 && p <= 14) || p === 17 || p === 18 || (p >= 21 && p <= 31);

const catalogColour = (d) => d?.quality || itemAssets.quality(d?.id) || 0;
// Every wearable piece rolls. A catalog colour (the captured defs make level 1-20 gear blue and level 40
// gear green) is the floor: a roll below it lands on it, so the admin weights keep their meaning at
// every level and low-level gear can still come out green or purple (LOCAL, user decision). The four
// fixed purple pieces are already at the top and never change.
const TOP = COLOURS[0][1];
const floorOf = (d) => Math.max(WHITE, catalogColour(d));
const rollable = (d) => d?.kind === 2 && gearPosition(d.position) && floorOf(d) < TOP;

function linesFor(quality) {
  const name = COLOURS.find(([, q]) => q === quality)?.[0];
  return Math.min(MAX_LINES, config.lines[name] || 0);
}

// `count` lines of distinct attribute types, values scaled by the item's level.
function rollLines(d, count, random = Math.random) {
  const rr = forge.reroll, scale = 1 + (d?.limitGrade || d?.grade || 1) * rr.gradeScale;
  const types = rr.types.slice(), out = [];
  for (let i = 0; i < count && types.length; i++) {
    const type = types.splice(Math.floor(random() * types.length), 1)[0];
    const [lo, hi] = rr.valueByType[type] || [1, 1];
    out.push({ type, val: Math.max(1, Math.round((lo + random() * (hi - lo)) * scale)) });
  }
  return out;
}

// null when the item takes no roll. Otherwise { quality, state }: `quality` is the colour byte for a
// label, `state` is what the instance stores (nothing for white, which is the catalog look).
function roll(d, { boss = false, random = Math.random } = {}) {
  if (!rollable(d)) return null;
  const weights = boss ? config.boss : config.normal;
  let pick = random() * COLOURS.reduce((n, [name]) => n + (weights[name] || 0), 0);
  const rolled = COLOURS.find(([name]) => (pick -= weights[name] || 0) < 0)?.[1] ?? WHITE;
  const floor = floorOf(d), quality = Math.max(rolled, floor);
  // At its floor the piece keeps the catalog look (and any preset lines): nothing to store.
  if (quality === floor) return { quality, state: {} };
  const opts = rollLines(d, linesFor(quality), random);
  return { quality, state: { quality, ...(opts.length ? { opts } : {}) } };
}

// Attribute line type -> index in the nine-value mount stat array (hp, mp, sp, attack, defence, crit,
// dodge, ...), for lines on mount gear.
const MOUNT_STAT = { 1: 3, 2: 4, 3: 5, 4: 6, 7: 0, 8: 1, 9: 2 };

module.exports = { roll, rollable, floorOf, rollLines, linesFor, catalogColour, config, MAX_LINES, MOUNT_STAT };

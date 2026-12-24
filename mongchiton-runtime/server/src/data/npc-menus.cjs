// NPC function rows for the S320 menu (docs/NPC-FUNCTIONS.md).
// 1. resolved-data/captured/npc-menus.json: menus captured from the original server
//    (scripts/capture-npc-menus.browser.js + import-npc-menus.cjs). A captured NPC uses its real rows, even
//    when they are none. Only plain function rows (kind 0) are served: shop (kind 1) and transfer
//    (kind 2) rows need flows this server answers elsewhere, so they stay in the file but are not sent.
// 2. server/data/npc-functions.json: the LOCAL fallback, used only for NPCs not captured yet.
// A missing or malformed capture file just leaves the local table in use.
const fs = require('node:fs');
const path = require('node:path');

const CAPTURED = path.join(__dirname, '..', '..', '..', 'resolved-data', 'captured', 'npc-menus.json');

function load(file = CAPTURED, local = require('../../data/npc-functions.json')) {
  let captured = {};
  try {
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (json && typeof json.menus === 'object') captured = json.menus;
  } catch { /* no capture yet */ }
  const rows = id => {
    const m = captured[id];
    if (m && Array.isArray(m.funcs)) return m.funcs.filter(f => f && f.kind === 0 && Number.isInteger(f.id) && typeof f.name === 'string');
    return (local[id] || []).map(f => ({ id: f.id, name: f.name, kind: 0 }));
  };
  // The captured shop of an NPC: the original shopType plus its kind-1 row ("Giao dịch"), or null when the
  // capture has no shop row (e.g. Danh Vọng's prestige shop is a kind-0 function, not a goods shop).
  const shop = id => {
    const m = captured[id];
    const f = m && Array.isArray(m.funcs) && m.funcs.find(f => f && f.kind === 1 && Number.isInteger(f.id) && typeof f.name === 'string');
    return f && Number.isInteger(m.shopType) && m.shopType > 0 ? { shopType: m.shopType, row: { id: f.id, name: f.name, kind: 1 } } : null;
  };
  return { rows, shop, captured: id => Boolean(captured[id]), count: Object.keys(captured).length };
}
module.exports = { load, CAPTURED };

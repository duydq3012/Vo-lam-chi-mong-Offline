// Shared wire helpers for trade.cjs, mail.cjs and stall.cjs.

// Strict body reader: running past the end or leaving bytes over closes the socket (1002), the
// same as a validate() size mismatch.
function reader(b, start = 0, label = 'packet') {
  let p = start;
  const take = n => { if (p + n > b.length) throw Error(label + ' length'); const at = p; p += n; return at; };
  return {
    u8: () => b.readUInt8(take(1)), u16: () => b.readUInt16BE(take(2)), i16: () => b.readInt16BE(take(2)),
    i32: () => b.readInt32BE(take(4)), u32: () => b.readUInt32BE(take(4)), f64: () => b.readDoubleBE(take(8)),
    str: () => { const n = b.readUInt16BE(take(2)), at = take(n); return b.toString('utf8', at, at + n).normalize('NFC'); },
    end: () => { if (p !== b.length) throw Error(label + ' length'); },
  };
}

// One item record as the ItemStore reader `I` in src/chunk-LTSCT4IL.js parses it:
// i16 slot, i32 id, i32 count, u8 quality, u8 flags (bit 0 = khoá/bound), i32 dur, u8 innate,
// u8 stars[], u8 opts[], i32 durMax, u8 gems[], u8 cv, u8 cvVal, u8 ascend. inventory.writeItem
// writes the same layout but always sets the bound bit; trade and stall windows show the
// instance's real `bind` so a tradeable item does not wear a lock icon there.
// The tail (stars, opts, gems, innate, ascend from Rèn trang bị) and the colour byte come from the
// same helpers inventory.writeItem uses, so an upgraded item looks the same in a trade, mail or stall
// window as in the bag. Required lazily: inventory.cjs requires this module's users at load time.
function writeRecord(w, it, slot = it.slot) {
  const inv = require('./inventory.cjs');
  w.i16(slot).i32(it.id).i32(it.count || 1).u8(inv.qualityOf(it)).u8(it.bind ? 1 : 0);
  inv.writeInstanceTail(w, it);
  return w;
}

const itemName = id => require('./inventory.cjs').itemDefinitions.find(d => d.id === id)?.name || `Vật phẩm ${id}`;
const fold = s => String(s).normalize('NFC').toLocaleLowerCase('vi');

module.exports = { reader, writeRecord, itemName, fold };

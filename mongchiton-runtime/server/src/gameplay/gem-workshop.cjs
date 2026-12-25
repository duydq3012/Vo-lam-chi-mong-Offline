// The "C.Gems" packet family (chunk-72SAHSJT.js `t` / `e`): Đục lỗ (hole drilling), the book /
// arrow / experience-box merges and the max-option card. None of their tables or rules were captured,
// so this server cannot run them. Each request is still answered, so the panel shows why and never
// stays covered waiting for a reply:
//   C2200 HoleInfo  i16 slot · i32 stone        -> S2211 i16 slot · u8 ok(0) · u8 holes · i32 stone
//   C2201 HoleDrill i16 slot · i32 stone        -> S2212 i16 slot · u8 status(0) · i32 stone
//   C2202 MergeInfo u8 op · i16 slot · i32 item (remembers op for the merge that follows)
//   C2203 Merge     i16 slot · i32 item · u8 lucky -> S722 u8 op · u8 ok(0) · i16 slot (equip family result)
//   C2204 ExpBox    i16 slot                    -> S2214 u8 ok(0)
//   C2205 CardInfo  i16 slot · i32 item         -> S2215 u8 ok(0) · i16 slot · u8 0
//   C2206 Card      i16 slot · u8 pick          -> S722 op 24 (MaxOption) fail
const C = { HOLE_INFO: 2200, HOLE_DRILL: 2201, MERGE_INFO: 2202, MERGE: 2203, EXP_BOX: 2204, CARD_INFO: 2205, CARD: 2206 };
const S_HOLE_INFO = 2211, S_HOLE_RESULT = 2212, S_EXP_BOX = 2214, S_CARD_INFO = 2215, S_EQUIP_RESULT = 722;
const OP_MERGE_BOOK = 6, OP_MAX_OPTION = 24;
const SIZES = { 2200: 6, 2201: 6, 2202: 7, 2203: 7, 2204: 2, 2205: 6, 2206: 3 };
const CLOSED = "Máy chủ chưa mở chức năng này.";

module.exports = function createGemWorkshop({ send }) {
  const notice = (ws) => send(ws, 112, (w) => w.u8(1).str(CLOSED));
  const fail = (ws, op, slot) => send(ws, S_EQUIP_RESULT, (w) => w.u8(op).u8(0).i16(slot));
  function handle(ws, id, b) {
    if (SIZES[id] === undefined) return false;
    if (b.length !== SIZES[id]) throw Error("gem workshop length");
    if (!ws.ready) return true;
    if (id === C.MERGE_INFO) { ws.gemWorkshopOp = b[0]; notice(ws); return true; }
    const slot = b.readInt16BE(0);
    if (id === C.HOLE_INFO) send(ws, S_HOLE_INFO, (w) => w.i16(slot).u8(0).u8(0).i32(b.readInt32BE(2)));
    else if (id === C.HOLE_DRILL) send(ws, S_HOLE_RESULT, (w) => w.i16(slot).u8(0).i32(b.readInt32BE(2)));
    else if (id === C.MERGE) fail(ws, ws.gemWorkshopOp || OP_MERGE_BOOK, slot);
    else if (id === C.EXP_BOX) send(ws, S_EXP_BOX, (w) => w.u8(0));
    else if (id === C.CARD_INFO) send(ws, S_CARD_INFO, (w) => w.u8(0).i16(slot).u8(0));
    else if (id === C.CARD) fail(ws, OP_MAX_OPTION, slot);
    notice(ws);
    return true;
  }
  return { handle };
};
module.exports.packets = { ...C, S_HOLE_INFO, S_HOLE_RESULT, S_EXP_BOX, S_CARD_INFO, sizes: SIZES };

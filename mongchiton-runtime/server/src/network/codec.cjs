class Writer {
  constructor() {
    this.parts = [];
  }
  num(m, n, v) {
    let b = Buffer.alloc(n);
    b[m](v);
    this.parts.push(b);
    return this;
  }
  u8(v) {
    return this.num("writeUInt8", 1, v);
  }
  u16(v) {
    return this.num("writeUInt16BE", 2, v);
  }
  i16(v) {
    return this.num("writeInt16BE", 2, v);
  }
  u32(v) {
    return this.num("writeUInt32BE", 4, v);
  }
  i32(v) {
    return this.num("writeInt32BE", 4, v);
  }
  f64(v) {
    return this.num("writeDoubleBE", 8, v);
  }
  str(v) {
    let b = Buffer.from(v);
    this.u16(b.length);
    this.parts.push(b);
    return this;
  }
  bytes() {
    return Buffer.concat(this.parts);
  }
}

function frames(data) {
  const result = [];
  for (let off = 0; off < data.length;) {
    if (data.length - off < 6) throw Error("frame header");
    const length = data.readUInt16BE(off);
    if (length < 6 || off + length > data.length) throw Error("frame length");
    result.push({ id: data.readInt32BE(off + 2), body: data.subarray(off + 6, off + length) });
    off += length;
  }
  return result;
}
// Imported rather than copied so a module and its validator cannot drift apart.
const arenaSizes = require('../gameplay/arena.cjs').SIZES;
const huashanSizes = require('../gameplay/huashan.cjs').SIZES;
const duguSizes = require('../gameplay/dugu.cjs').packets.sizes;
const dckSizes = require('../gameplay/dck.cjs').packets.sizes;
const gl18Sizes = require('../gameplay/gl18.cjs').packets.sizes;
const dantianSizes = require('../gameplay/dantian.cjs').packets.sizes;
const jingjieSizes = require('../gameplay/jingjie.cjs').packets.sizes;
const flyingSizes = require('../gameplay/flying-effects.cjs').packets.sizes;
const feastSizes = require('../gameplay/feast.cjs').packets.sizes;
const luckycardSizes = require('../gameplay/luckycard.cjs').packets.sizes;
const amuletOpSizes = require('../gameplay/amulet.cjs').packets.opSizes;
const equipUpgradeSizes = require('../gameplay/equip-upgrade.cjs').packets.sizes;
const pvpSizes = require('../gameplay/pvp.cjs').packets.sizes;
// Newer-build (29ee050459b0) ADD-SAFE modules; dormant for the mirrored build 7c1bebf98598.
const doiPhaiSizes = require('../gameplay/doi-phai.cjs').packets.sizes;
const honHoanSizes = require('../gameplay/hon-hoan.cjs').packets.sizes;
const lucLongSizes = require('../gameplay/luc-long.cjs').packets.sizes;
const thienPhuSizes = require('../gameplay/thien-phu.cjs').packets.sizes;
const yuanpanSizes = require('../gameplay/yuanpan.cjs').packets.sizes;
const squirrelSizes = require('../gameplay/squirrel.cjs').packets.sizes;
// Mirrored-build features read out of this client's chunks.
const biguanSizes = require('../gameplay/biguan.cjs').packets.sizes;
const voiceSizes = require('../gameplay/voice.cjs').packets.sizes;
const welfareSizes = require('../gameplay/welfare.cjs').packets.sizes;
const achievementSizes = require('../gameplay/achievements.cjs').SIZES;
const depotSizes = require('../gameplay/depot.cjs').packets.sizes;
const troChienSizes = require('../gameplay/tro-chien.cjs').packets.sizes;
const gemWorkshopSizes = require('../gameplay/gem-workshop.cjs').packets.sizes;
const quickbarSizes = require('../gameplay/quickbar.cjs').packets.sizes;
const settingsSizes = require('../gameplay/settings.cjs').packets.sizes;
const lookSizes = require('../gameplay/look.cjs').packets.sizes;
function validate(id, b) {
  // Xem tin C1500: i32 id, plus u8 1 when opened from the ranking.
  if (id === 1500 && b.length !== 4 && b.length !== 5) throw Error("packet length");
  const rankSizes = {570:4,571:0,572:4,576:0,577:5,578:1,500:4,502:0,503:4,504:5,505:4,506:1,507:0};
  if (rankSizes[id] !== undefined && b.length !== rankSizes[id]) throw Error("packet length");
  if (id === 501 && (b.length < 10 || b.readUInt16BE(8) + 10 !== b.length || b.length > 266)) throw Error("ranking search length");
  // World fly: FlyAsk 2040 is i32 scene. Fly 2041 is i32 scene, plus u8 1 when main.js answers an
  // S2060 whose status is Free (the auto:bay path); the plain confirm sends only the i32.
  if (id === 2040 && b.length !== 4) throw Error("packet length");
  if (id === 2041 && b.length !== 4 && b.length !== 5) throw Error("packet length");
  // Attack 6: the client's fallback attack sends u32 id + u16 0 (6 bytes); older callers send just the id.
  if (id === 6 && b.length !== 4 && b.length !== 6) throw Error("packet length");
  const sizes = {801:1,819:10,2:4,3:5,200:8,201:5,370:0,371:16,372:16,1200:1,1201:5,10051:4};
  if (sizes[id] !== undefined && b.length !== sizes[id]) throw Error("packet length");
  // Fixed-size packets of the systems read out of the client; each module's doc carries the table.
  const systemSizes = {
    ...arenaSizes,                                   // Đấu trường C 900–910
    ...huashanSizes,                                 // Hoa Sơn Luận Kiếm C 2600–2610 (2607 varies)
    ...duguSizes,                                    // Độc Cô C 762–765
    ...dckSizes, ...gl18Sizes,                       // Dịch Cân Kinh C 760/761, GM 775; Giáng Long C 766–768
    ...dantianSizes, ...jingjieSizes,                // Đan Điền C 740/742, Cảnh giới C 740/743
    ...flyingSizes,                                  // Hiệu ứng bay C 0xc9e (3230)
    1123: 2, 1124: 3,                                // Đồ Đằng thẻ
    1140: 0,                                         // Tự chơi: ask for a grinding spot
    700: 7, 707: 7, 708: 4,                          // Đồ Đằng khắc thuộc tính (shared equip family)
    ...equipUpgradeSizes,                            // Rèn trang bị C 701/703/704/709-713/716/717
    2160: 6, 2161: 6,                                // Danh vọng
    880: 4, 882: 0, 884: 4, 885: 8, 887: 9, 889: 0, 893: 5, 897: 4, // Kết hôn (891/895 vary)
    650: 4, 651: 10, 652: 5, 654: 4, 655: 4, 657: 1, 658: 0, 950: 0, 951: 3, // Phó bản, Hoạt động
    ...feastSizes,                                   // Yến tiệc C 1160/1161/1162/1166/1167
    ...luckycardSizes,                               // Thẻ may mắn C 1105
    ...pvpSizes,                                     // PK: Báo thù Avenge 0x79b (4), Reward 0x799 (1)
    ...doiPhaiSizes,                                 // Đổi phái C 3021/3023/3025 (newer build)
    ...honHoanSizes,                                 // Hồn Hoàn C 3160/3162-3166 (newer build)
    ...lucLongSizes,                                 // Lục Long C 3154 (newer build)
    ...thienPhuSizes,                                // Thiên Phú C 58251-58305 fixed (newer build; Inlay/Fuse vary)
    ...squirrelSizes,                                // Sóc Báu C 1108-1119 (twitchgift)
    ...yuanpanSizes,                                 // Bàn Quay C 3180/3182/3184 + Open2 74275 (newer build)
    ...biguanSizes,                                  // Bế Quan C 740 (system 4) / 744
    ...voiceSizes,                                   // Thoại C 2322 play (4) / 2323 mute (5); 2320/2321 variable, self-checked
    ...welfareSizes,                                 // Phúc lợi C 530-543 (CodeCheck 540/CodeRedeem 541 vary)
    ...achievementSizes,                             // Thành tựu C 573 Claim (4) / 575 Compare (4); 574 Search varies
    ...depotSizes,                                   // Thủ Khố C 1480-1487
    ...troChienSizes,                                // Trợ Chiến C 50611-50699 (variable ones checked in tro-chien.cjs)
    ...gemWorkshopSizes,                             // Đục lỗ / hợp thành sách-tên-hộp / thẻ C 2200-2206
    ...quickbarSizes,                                // Thanh kỹ năng: Tâm pháp C1402, ô vật phẩm C1403
    ...settingsSizes,                                // Thiết lập C590, tiến độ hướng dẫn C592
    ...lookSizes,                                    // Xem tin C1501 (C1500 is checked above)
  };
  if (systemSizes[id] !== undefined && b.length !== systemSizes[id]) throw Error("packet length");
  // Binh khí bodies depend on the leading op byte, so one size per packet will not do. Unknown ops
  // are left alone on purpose: weapon.cjs answers them with a refusal instead of dropping the socket,
  // and it re-checks every size itself, so the two tables have to stay in agreement.
  const weaponSizes = {
    780: { 1:1, 2:2, 3:2, 4:2, 5:1, 6:1, 7:5, 100:1 },
    784: { 1:1, 2:2, 3:2, 4:6, 5:2, 6:5, 7:5, 100:1 },
    788: { 1:1, 2:5, 3:2, 4:2, 5:2, 6:5, 100:1 },
  };
  if (weaponSizes[id]) {
    if (!b.length) throw Error("weapon length");
    const want = weaponSizes[id][b[0]];
    if (want !== undefined && b.length !== want) throw Error("weapon length");
  }
  // Hộ Thân Phù bodies depend on the leading op byte, like Binh khí; amulet.cjs re-checks each size.
  if (id === 1090) {
    if (!b.length) throw Error("amulet length");
    const want = amuletOpSizes[b[0]];
    if (want !== undefined && b.length !== want) throw Error("amulet length");
  }
  if (id === 1) {
    if (b.length < 8) throw Error("hello length");
    const base = b.readUInt16BE(2) + 8;
    if (b.length !== base && (b.length < base + 4 || b.readUInt16BE(base + 1) + base + 4 !== b.length)) throw Error("hello length");
  }
  if (id === 4 && (b.length < 3 || b.readUInt16BE(1) + 3 !== b.length)) throw Error("chat length");
  if (id === 10061) {
    if (b.length < 6 || b[4] > 120 || b.length !== 6 + Math.ceil(b[4] / 2)) throw Error("walk length");
    for (let i = 0; i < b[4]; i++) if (((b[5 + (i >> 1)] >> (i % 2 ? 0 : 4)) & 15) > 7) throw Error("direction");
  }
}
// A malformed client packet, as opposed to a bug in a handler. validate() and frames() throw these, and
// handlers throw the same "... length" / "direction" errors on purpose when a body does not match the
// client's writer; a short body read past its end raises Node's buffer range errors. Only these close
// the socket (1002). Any other handler exception is logged and the packet is dropped (app.cjs).
const PROTOCOL_ERROR = /length|direction|frame header|binary required|^auto (start|values)$|^vanbao op$/;
function isProtocolError(e) {
  return !!e && (e.code === "ERR_OUT_OF_RANGE" || e.code === "ERR_BUFFER_OUT_OF_BOUNDS" || PROTOCOL_ERROR.test(String(e.message)));
}
module.exports = { Writer, frames, validate, isProtocolError };

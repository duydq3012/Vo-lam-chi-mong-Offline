// Where an item that cannot be double-clicked is actually used. Each text names the panel whose server
// module consumes the id (checked against the module, not the item description):
//   1001/1011 strengthen.material/luckyItem, 1003 reroll.material, 1021 innate.material,
//   9354/9356 ascend.ancientIron/divineIron (server/data/equip-upgrade.json -> equip-upgrade.cjs); gems -> equip-upgrade.cjs
//   gem inlay; 1006 also tuteng.cjs (MAT_SOUL); 1007/1008/1009/1011 mount-rules.json -> mounts.cjs;
//   1010 meridian.json itemLuck -> meridian.cjs; 9105 weapon.cjs ITEM.hiddenStone; 2042 gl18.cjs and
//   9408 dck.cjs lĩnh ngộ materials (resolved-data/client-data/kungfu.json); 2031-2034 guild.cjs C1804;
//   1201 death.cjs ROSES.
// 1004/1005 are named by the client's equipment panel but no server module consumes them, and the
// mảnh bí kíp fragments (9227...) are only counted by the client's Cung / Bát Quái panels, so those
// texts say the server does not use them yet instead of pointing at a working panel.
const GEM_KIND = 6;
const GEM_TEXT = 'Dùng trong bảng Rèn trang bị (Khảm ngọc).';
const FALLBACK = 'Vật phẩm này chưa dùng trực tiếp được.';

const text = new Map();
const add = (ids, t) => { for (const id of ids) text.set(id, t); };
add([1001], 'Dùng trong bảng Rèn trang bị (Cường hóa).');
add([1011], 'Dùng trong bảng Rèn trang bị (Cường hóa) và bảng Thú cưỡi để tăng tỷ lệ thành công.');
add([1006], 'Dùng trong bảng Rèn trang bị (Cường hóa) và Đồ Đằng.');
add([1003], 'Dùng trong bảng Rèn trang bị (Tẩy luyện).');
add([1021], 'Dùng trong bảng Rèn trang bị (Thiên sinh).');
add([9354, 9356], 'Dùng trong bảng Rèn trang bị (Thăng cấp).');
add([1004, 1005], 'Vật phẩm này dùng khi thăng cấp trang bị, server local chưa dùng đến.');
add([1007, 1008, 1009], 'Dùng trong bảng Thú cưỡi.');
add([1010], 'Dùng trong bảng Kinh mạch (xung mạch).');
add([9105], 'Dùng trong bảng Binh khí (Ám khí).');
add([2042], 'Dùng trong bảng võ công Giáng Long Thập Bát Chưởng.');
add([9408], 'Dùng trong bảng võ công Dịch Cân Kinh.');
add([2031, 2032, 2033, 2034], 'Dùng để cống hiến trong bảng Bang hội.');
add([57001, 57002, 57003, 57004, 57005, 57006, 57007], 'Dùng trong bảng Binh khí (Cung) để mở rộng tiễn thuật.'); // weapon.cjs C784 op 6 spends the book
add([1201], 'Tự dùng để hồi sinh tại chỗ khi nhân vật tử vong.');
add([9227, 9228, 9260, 9261, 9370, 9371], 'Thu thập đủ mảnh để kích hoạt thuộc tính ẩn trong giao diện võ công; server local chưa có giao diện này.');

function hint(def) {
  if (!def) return FALLBACK;
  if (def.kind === GEM_KIND) return GEM_TEXT;
  return text.get(def.id) || FALLBACK;
}

module.exports = { hint, FALLBACK };

// The server/data files the admin panel may edit. Only LOCAL balance files are listed: captured data
// (scenes, quests, skills, item catalog, Đan Điền/Cảnh Giới tables) is never editable here.
// `live: true` means the owning module reads the values at call time or rebuilds its caches through
// store.onChange, so a save applies at once; `live: false` needs a server restart.
// `group` picks the admin form: a dedicated editor, or `advanced` (the structured/JSON editor).
const list = [
  { name: 'drop-rules', title: 'Rơi đồ: luật chung + nhóm đồ', group: 'drops', live: true },
  { name: 'drop-tables', title: 'Rơi đồ: theo vùng quái + boss', group: 'drops', live: true },
  { name: 'squirrel', title: 'Sóc Báu: bảng giải', group: 'squirrel', live: true },
  { name: 'welfare', title: 'Phúc lợi: điểm danh, online, năng động, hộp quà, quà tân thủ', group: 'welfare', live: true },
  { name: 'giftcodes', title: 'Giftcode', group: 'giftcodes', live: true },
  { name: 'equip-upgrade', title: 'Cường hoá / khảm / tẩy luyện trang bị', group: 'advanced', live: true },
  { name: 'mount-rules', title: 'Thú cưỡi: nuôi, nâng cấp', group: 'advanced', live: true },
  { name: 'instances', title: 'Phó bản: lượt, thưởng, quái', group: 'advanced', live: false },
  { name: 'biguan-rules', title: 'Bế Quan', group: 'advanced', live: false },
  { name: 'feast-rules', title: 'Yến tiệc', group: 'advanced', live: false },
  { name: 'kungfu-rules', title: 'Dịch Cân Kinh / Giáng Long', group: 'advanced', live: false },
  { name: 'pk-rules', title: 'PK / tỷ thí', group: 'advanced', live: false },
  { name: 'solo-rules', title: 'Đấu đơn', group: 'advanced', live: false },
  { name: 'voice-rules', title: 'Loa / kênh chat', group: 'advanced', live: false },
  { name: 'amulet-rules', title: 'Hộ phù', group: 'advanced', live: false },
  { name: 'yuanpan', title: 'Nguyên Bàn', group: 'advanced', live: false },
  { name: 'van-bao', title: 'Vạn Bảo', group: 'advanced', live: false },
  { name: 'luc-long', title: 'Lục Long', group: 'advanced', live: false },
  { name: 'thien-phu', title: 'Thiên Phú', group: 'advanced', live: false },
  { name: 'hon-hoan', title: 'Hồn Hoàn', group: 'advanced', live: false },
  { name: 'party-change', title: 'Đổi phái', group: 'advanced', live: false },
  { name: 'local-shop-items', title: 'Hàng bán thêm ở cửa hàng NPC', group: 'advanced', live: false },
  { name: 'huashan', title: 'Hoa Sơn Luận Kiếm', group: 'advanced', live: false },
];
module.exports = { list, byName: new Map(list.map(e => [e.name, e])) };

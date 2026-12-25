// Character names in the style Vietnamese players pick. Deterministic for a seed and account, unique
// within one run, at most 12 characters (the client's limit on the create screen; the server takes 24).
'use strict';
const { createRng } = require('./rng.cjs');

const MAX_LENGTH = 12;
const HAN_HEAD = ['Vô', 'Tiểu', 'Độc', 'Hàn', 'Lãnh', 'Mộ', 'Thiên', 'Huyết', 'Phong', 'Vân', 'Dạ', 'Cô', 'Tử', 'Bạch', 'Hắc', 'Tuyết', 'Kiếm', 'Ngạo', 'Lâm', 'Diệp'];
const HAN_TAIL = ['Phong', 'Vân', 'Kiếm', 'Đao', 'Tà', 'Khách', 'Long', 'Ảnh', 'Vũ', 'Thần', 'Sầu', 'Hàn', 'Nhi', 'Thường', 'Tâm', 'Du', 'Thiên', 'Lang', 'Nguyệt', 'Sát'];
const HAN_WHOLE = ['VôThườngKiếm', 'TiểuLongNữ', 'ĐộcCôCầuBại', 'LãngTửPhiêu', 'KiếmVôTình', 'MộngTiênDu', 'PhongVânKhách', 'NgạoThếCuồng'];
const MALE = ['Phong', 'Long', 'Huy', 'Tuấn', 'Khang', 'Dũng', 'Hùng', 'Nam', 'Kiên', 'Quân', 'Đạt', 'Khoa', 'Bảo', 'Thịnh', 'Trung', 'Sơn', 'Hải', 'Tùng', 'Vinh', 'Phúc'];
const FEMALE = ['Linh', 'Trang', 'Ngọc', 'Vy', 'Thảo', 'Nhi', 'Hân', 'My', 'Ly', 'Quỳnh', 'Trâm', 'Yến', 'Mai', 'Hằng', 'Thư', 'Anh', 'Châu', 'Tiên', 'Uyên', 'Giang'];
const PREFIX_MALE = ['Hàn', 'Lý', 'Trần', 'Anh', 'Cu', 'Ken', 'Lê', 'Đại'];
const PREFIX_FEMALE = ['Bé', 'Tiểu', 'Cô', 'Mộc', 'Lý', 'Nhã', 'Út', 'Dương'];
const ANIMAL = ['Mèo', 'Gấu', 'Cún', 'Thỏ', 'Cáo', 'Heo', 'Sóc', 'Vịt', 'Cá', 'Ếch'];
const TRAIT = ['Lười', 'Béo', 'Con', 'Mập', 'Ngáo', 'Ngủ', 'Đen', 'Mun', 'Ham Ăn', 'Xinh', 'Nhỏ', 'Cute'];
const CASUAL = ['TrùmCuối', 'NôngDân', 'GàMờ', 'Lão Đại', 'Cày Thuê', 'NghiệnGame', 'Ăn Hại', 'Thích Ngủ', 'BossẨn', 'Nhà Nghèo', 'Ế Lâu Năm', 'Buồn Ngủ', 'KẻLangThang', 'Đi Lạc', 'Chill Thôi', 'Hết Tiền'];
const SUFFIX = ['99', '98', '2k', '2k3', '95', '97', '01', '88', '68', '79', 'vn', 'pro', 'kute', 'hp', '29', '36'];

const length = (name) => [...name].length;

// One name and the gender it reads as (null when it could be anyone).
function draw(rng) {
  const roll = rng.next();
  if (roll < 0.3) {
    if (rng.chance(0.15)) return { name: rng.pick(HAN_WHOLE), female: null };
    const head = rng.pick(HAN_HEAD), tail = rng.pick(HAN_TAIL);
    return { name: head === tail ? head + 'Khách' : head + tail, female: null };
  }
  if (roll < 0.62) {
    const female = rng.chance(0.4);
    const given = rng.pick(female ? FEMALE : MALE);
    const style = rng.next();
    const name = style < 0.45 ? rng.pick(female ? PREFIX_FEMALE : PREFIX_MALE) + (rng.chance(0.5) ? ' ' : '') + given
      : style < 0.85 ? given + rng.pick(SUFFIX) : rng.pick(female ? PREFIX_FEMALE : PREFIX_MALE) + given + rng.pick(SUFFIX);
    return { name, female };
  }
  if (roll < 0.82) return { name: rng.pick(ANIMAL) + ' ' + rng.pick(TRAIT), female: null };
  const casual = rng.pick(CASUAL);
  return { name: rng.chance(0.4) ? casual + rng.pick(SUFFIX) : casual, female: null };
}

// Map of account -> { female, candidates }. candidates[0] is the chosen name; the rest are tried in
// order when the server says a name is taken.
function createNames(seed, accounts) {
  const used = new Set();
  const free = (name) => length(name) <= MAX_LENGTH && !used.has(name.toLowerCase());
  const names = new Map();
  for (const account of accounts) {
    const rng = createRng(`${seed}:name:${account}`);
    let pick = draw(rng);
    for (let i = 0; i < 100 && !free(pick.name); i++) pick = draw(rng);
    const candidates = [];
    const add = (name) => { if (free(name)) { used.add(name.toLowerCase()); candidates.push(name); } };
    add(pick.name);
    const stem = [...pick.name.replace(/\d+$/, '')];
    for (let i = 0; i < 60 && candidates.length < 5; i++) {
      const tail = i < 30 ? rng.pick(SUFFIX) : String(rng.int(100, 9999));
      add(stem.slice(0, MAX_LENGTH - tail.length).join('').trimEnd() + tail);
    }
    names.set(account, { female: pick.female, candidates });
  }
  return names;
}

module.exports = { createNames, MAX_LENGTH };

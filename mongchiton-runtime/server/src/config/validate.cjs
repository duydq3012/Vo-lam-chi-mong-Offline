// Checks an admin-submitted config before it is saved. Returns a list of Vietnamese error strings
// (empty = valid) and a normalised copy (item `name` fields refreshed from the catalog).
//
// Generic rules, applied to every config by walking the whole tree:
// - the value keeps the default's top-level shape and every top-level key of the default;
// - a reward-like object ({ id|itemId, count|weight }) names a catalog item; a `sect` map's ids too;
// - every value keeps the JSON type of the matching default value (number, string, array, ...); the
//   keys of a plain default object must stay; array rows are checked against the merged default rows;
// - `chance`/`bossChance`-like numbers are in [0, 1]; weights are ≥ 0; counts are in the form the
//   owning module reads (see RANGE_COUNT) and at most MAX_COUNT;
// - minLevel ≤ maxLevel.
// Per-config rules sit in SPECIFIC.
const { isBrokenGear } = require('../gameplay/item-rules.cjs');
const MONEY = -1;
// Configs that hand items to players: equipment with broken stats is refused in them.
const REWARD_CONFIGS = new Set(['giftcodes', 'welfare', 'squirrel', 'yuanpan']);
// Sóc Báu writes a prize count as i16 (squirrel.cjs writeAward); LOCAL: the same ceiling applies to
// every reward row, far above anything a reward needs.
const MAX_COUNT = 32767;
const I32_MAX = 2147483647;
// drops.cjs rolls `count` as [lo, hi]; every other module grants it as one integer. A plain number
// in a drop table is stored as [n, n].
const RANGE_COUNT = new Set(['drop-rules', 'drop-tables']);
// Objects keyed by data (a giftcode, a box id), not by field name: keys may be added or removed.
const MAP_PATHS = { giftcodes: new Set(['codes']) };
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const num = v => typeof v === 'number' && Number.isFinite(v);
const kind = v => v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
const KIND_NAME = { number: 'số', string: 'chuỗi', boolean: 'đúng/sai', array: 'danh sách', object: 'nhóm' };

// Merges sample values into one template; a key whose samples disagree on type is left unchecked.
const MIXED = Symbol('mixed');
function merge(a, b) {
  if (a === undefined) return b;
  if (a === MIXED || kind(a) !== kind(b)) return MIXED;
  if (Array.isArray(a)) return [...a, ...b];
  if (isObj(a)) {
    const out = { ...a };
    for (const [k, v] of Object.entries(b)) out[k] = merge(out[k], v);
    return out;
  }
  return a;
}
const rowTemplate = rows => rows.reduce((t, r) => merge(t, r), undefined);

function shape(value, def, at, ctx, errors, required) {
  if (def === undefined || def === null || def === MIXED) return;
  const where = at || '(gốc)';
  if (kind(value) !== kind(def)) { errors.push(`${where}: phải là ${KIND_NAME[kind(def)] || kind(def)}.`); return; }
  if (Array.isArray(def)) {
    const t = rowTemplate(def);
    value.forEach((v, i) => shape(v, t, `${at}[${i}]`, ctx, errors, false));
    return;
  }
  if (!isObj(def)) return;
  if (ctx.maps.has(at) || (Object.keys(def).length && Object.keys(def).every(k => /^-?\d+$/.test(k)))) {
    const t = rowTemplate(Object.values(def));
    for (const [k, v] of Object.entries(value)) shape(v, t, `${at ? at + '.' : ''}${k}`, ctx, errors, false);
    return;
  }
  for (const [k, d] of Object.entries(def)) {
    const p = `${at ? at + '.' : ''}${k}`;
    if (!(k in value)) { if (required && at) errors.push(`${p}: thiếu mục này.`); continue; }
    shape(value[k], d, p, ctx, errors, required);
  }
}

function walk(value, at, ctx, errors) {
  if (Array.isArray(value)) { value.forEach((v, i) => walk(v, `${at}[${i}]`, ctx, errors)); return; }
  if (!isObj(value)) return;
  const where = at || '(gốc)';
  const idKey = 'itemId' in value ? 'itemId' : ('id' in value && ('count' in value || 'weight' in value)) ? 'id' : null;
  if (idKey) {
    const id = value[idKey];
    if (!Number.isInteger(id) || (id !== MONEY && !ctx.items.has(id) && !ctx.extraIds.has(id))) errors.push(`${where}: vật phẩm ${JSON.stringify(id)} không có trong danh mục.`);
    else if (typeof value.name === 'string' && typeof ctx.items.get(id)?.name === 'string') value.name = ctx.items.get(id).name;
    if (ctx.noBroken && isBrokenGear(ctx.items.get(id))) errors.push(`${where}: trang bị ${id} bị lỗi chỉ số quá lớn, không được phát.`);
  }
  if (isObj(value.sect)) for (const [party, id] of Object.entries(value.sect)) {
    if (!ctx.items.has(id) && !ctx.extraIds.has(id)) errors.push(`${where}.sect[${party}]: vật phẩm ${JSON.stringify(id)} không có trong danh mục.`);
    else if (ctx.noBroken && isBrokenGear(ctx.items.get(id))) errors.push(`${where}.sect[${party}]: trang bị ${id} bị lỗi chỉ số quá lớn, không được phát.`);
  }
  for (const [k, v] of Object.entries(value)) {
    const p = `${at ? at + '.' : ''}${k}`;
    if (/chance$/i.test(k) && !ctx.wideChance.has(k) && v !== undefined && !(num(v) && v >= 0 && v <= 1)) errors.push(`${p}: tỷ lệ phải từ 0 đến 1 (0–100%).`);
    if (k === 'weight' && !(num(v) && v >= 0)) errors.push(`${p}: trọng số phải là số ≥ 0.`);
    if (k === 'count' && (idKey || 'sect' in value)) {
      if (ctx.rangeCount && Number.isInteger(v)) value[k] = [v, v];
      const c = value[k], inRange = n => Number.isInteger(n) && n >= 1 && n <= MAX_COUNT;
      if (ctx.rangeCount) {
        if (!(Array.isArray(c) && c.length === 2 && c.every(inRange) && c[0] <= c[1])) errors.push(`${p}: số lượng phải là [ít nhất, nhiều nhất], số nguyên từ 1 đến ${MAX_COUNT}.`);
      } else if (!inRange(c)) errors.push(`${p}: số lượng phải là một số nguyên từ 1 đến ${MAX_COUNT}.`);
    }
    if (/^(min|max)Level$/.test(k) && !(Number.isInteger(v) && v >= 0)) errors.push(`${p}: cấp phải là số nguyên ≥ 0.`);
  }
  if (num(value.minLevel) && num(value.maxLevel) && value.minLevel > value.maxLevel) errors.push(`${where}: minLevel lớn hơn maxLevel.`);
  for (const [k, v] of Object.entries(value)) walk(v, `${at ? at + '.' : ''}${k}`, ctx, errors);
}

const SPECIFIC = {
  'drop-rules'(v, errors) {
    for (const tier of ['normal', 'boss']) {
      const t = v[tier];
      if (!isObj(t) || !(Number.isInteger(t.maxPerKill) && t.maxPerKill >= 1 && t.maxPerKill <= 50)) errors.push(`${tier}.maxPerKill: từ 1 đến 50.`);
      if (t?.money && !(num(t.money.multiplier) && t.money.multiplier >= 0)) errors.push(`${tier}.money.multiplier: số ≥ 0.`);
    }
    for (const k of ['protectMs', 'despawnMs']) if (!(Number.isInteger(v[k]) && v[k] >= 0)) errors.push(`${k}: số nguyên ≥ 0 (mili giây).`);
    if (!Array.isArray(v.pools)) errors.push('pools: phải là danh sách.');
    else v.pools.forEach((p, i) => { if (!Array.isArray(p.items)) errors.push(`pools[${i}].items: phải là danh sách.`); });
  },
  'drop-tables'(v, errors) {
    // drops.cjs indexes every band's cfgIds and rolls every pool's items: a missing list breaks the
    // drop index (and the boot, since drops.cjs builds it at load).
    const pools = (list, at) => {
      if (!Array.isArray(list)) { errors.push(`${at}: phải là danh sách.`); return; }
      list.forEach((p, i) => { if (!isObj(p) || !Array.isArray(p.items)) errors.push(`${at}[${i}].items: phải là danh sách.`); });
    };
    if (!Array.isArray(v.bands)) errors.push('bands: phải là danh sách.');
    else v.bands.forEach((b, i) => {
      if (!isObj(b)) { errors.push(`bands[${i}]: nội dung không hợp lệ.`); return; }
      if (!Array.isArray(b.cfgIds) || !b.cfgIds.every(Number.isInteger)) errors.push(`bands[${i}].cfgIds: phải là danh sách mã quái (số nguyên).`);
      pools(b.pools, `bands[${i}].pools`);
    });
    pools(v.boss?.bonus, 'boss.bonus');
  },
  'equip-quality'(v, errors) {
    const colours = ['white', 'blue', 'green', 'purple'];
    for (const tier of ['normal', 'boss']) {
      const t = v[tier];
      if (!isObj(t) || !colours.every(c => num(t[c]) && t[c] >= 0)) errors.push(`${tier}: mỗi màu (white, blue, green, purple) cần một trọng số ≥ 0.`);
      else if (!colours.some(c => t[c] > 0)) errors.push(`${tier}: cần ít nhất một màu có trọng số > 0.`);
    }
    // One line per attribute type, and there are seven types.
    for (const c of colours) if (!(Number.isInteger(v.lines?.[c]) && v.lines[c] >= 0 && v.lines[c] <= 7)) errors.push(`lines.${c}: số nguyên từ 0 đến 7.`);
  },
  leveling(v, errors) {
    if (v.maxLevel !== 200) errors.push('maxLevel: cấp tối đa cố định là 200 (client không hiển thị quá cấp này).');
    const p = v.pace, range = (k, lo, hi, int) => {
      const x = p?.[k];
      if (!(num(x) && x >= lo && x <= hi && (!int || Number.isInteger(x)))) errors.push(`pace.${k}: ${int ? 'số nguyên' : 'số'} từ ${lo} đến ${hi}.`);
    };
    if (!isObj(p)) errors.push('pace: cần bảng nhịp lên cấp.');
    else {
      range('targetLevel', 2, 200, true); range('days', 0.1, 3650); range('hoursPerDay', 0.1, 24);
      range('shape', 1, 4); range('killsPerHour', 1, 10000); range('monsterShare', 0.05, 1);
    }
    if (!(num(v.questCapMinutes) && v.questCapMinutes >= 0 && v.questCapMinutes <= 600)) errors.push('questCapMinutes: số phút từ 0 đến 600.');
    if (!(num(v.pillCapMinutes) && v.pillCapMinutes >= 0 && v.pillCapMinutes <= 6000)) errors.push('pillCapMinutes: số phút từ 0 đến 6000.');
    const sources = ['monster', 'quest', 'activity', 'afk', 'feast', 'mentor', 'pill', 'other'];
    if (!isObj(v.sourceMultiplier)) errors.push('sourceMultiplier: cần bảng hệ số theo nguồn.');
    else for (const k of sources) if (!(num(v.sourceMultiplier[k]) && v.sourceMultiplier[k] >= 0 && v.sourceMultiplier[k] <= 100)) errors.push(`sourceMultiplier.${k}: số từ 0 đến 100.`);
  },
  'mount-rules'(v, errors) {
    // One success rate per step: Thường→Tốt, Tốt→Hiếm, Hiếm→Thần (mount quality 0→1→2→3).
    const pct = x => num(x) && x >= 0 && x <= 100;
    if (!(Array.isArray(v.qualityRates) && v.qualityRates.length === 3 && v.qualityRates.every(pct) && v.qualityRates.some(x => x > 0)))
      errors.push('qualityRates: 3 tỷ lệ % (0–100) cho Thường→Tốt, Tốt→Hiếm, Hiếm→Thần; ít nhất một tỷ lệ > 0.');
    if (!pct(v.qualityLuckyBonus)) errors.push('qualityLuckyBonus: số % từ 0 đến 100.');
    if (!pct(v.qualityFailBonus)) errors.push('qualityFailBonus: số % từ 0 đến 100.');
    if (!pct(v.qualityPotStep)) errors.push('qualityPotStep: số % từ 0 đến 100.');
    // Lĩnh ngộ: savvy threshold and the learn/forget chances; missing keys fall back to the built-in defaults.
    for (const k of ['savvySkillFrom', 'savvySkillRate', 'savvySkillStep', 'gradeSkillRate', 'forgetSkillRate'])
      if (v[k] !== undefined && !pct(v[k])) errors.push(k + ': số từ 0 đến 100.');
    if (v.maxSkills !== undefined && !(Number.isInteger(v.maxSkills) && v.maxSkills >= 3 && v.maxSkills <= 8))
      errors.push('maxSkills: số nguyên từ 3 đến 8.');
  },
  economy(v, errors, ctx) {
    if (!isObj(v.salePriceOverrides)) errors.push('salePriceOverrides: phải là bảng { mã vật phẩm: giá }.');
    else for (const [id, price] of Object.entries(v.salePriceOverrides)) {
      if (!/^\d+$/.test(id) || !ctx.items.has(Number(id))) errors.push(`salePriceOverrides.${id}: vật phẩm không có trong danh mục.`);
      if (!(Number.isInteger(price) && price >= 0 && price <= I32_MAX)) errors.push(`salePriceOverrides.${id}: giá là số nguyên từ 0 đến ${I32_MAX}.`);
    }
    if (!(Number.isInteger(v.giftcodeMinLevel) && v.giftcodeMinLevel >= 0 && v.giftcodeMinLevel <= 200)) errors.push('giftcodeMinLevel: cấp từ 0 đến 200 (0 = không giới hạn).');
    if (!(Number.isInteger(v.maxItemStat) && v.maxItemStat >= 1)) errors.push('maxItemStat: số nguyên từ 1.');
    for (const k of ['stallTax', 'tradeTax']) if (!(num(v[k]) && v[k] >= 0 && v[k] <= 1)) errors.push(`${k}: thuế phải từ 0 đến 1 (0.05 = 5%).`);
    for (const k of ['hourlyGainCopper', 'transferCopper']) if (!(Number.isInteger(v.alerts?.[k]) && v.alerts[k] >= 0)) errors.push(`alerts.${k}: số nguyên ≥ 0 (0 = tắt).`);
    const list = v.botAccountPrefixes;
    if (!Array.isArray(list) || !list.every(p => typeof p === 'string' && /^[a-z0-9_]{1,20}$/.test(p))) errors.push('botAccountPrefixes: mỗi tiền tố gồm 1–20 ký tự a-z, 0-9, _.');
  },
  'bot-market'(v, errors, ctx) {
    const whole = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
    if (!whole(v.maxListingsPerBot, 0, MAX_COUNT)) errors.push('maxListingsPerBot: số nguyên ≥ 0.');
    if (!Array.isArray(v.items)) { errors.push('items: phải là danh sách.'); return; }
    const seen = new Set();
    v.items.forEach((row, i) => {
      const at = `items[${i}]`;
      if (!isObj(row)) { errors.push(`${at}: nội dung không hợp lệ.`); return; }
      // Bots sell for copper only, so there is no field for any other price.
      for (const k of Object.keys(row)) if (!['id', 'target', 'price', 'maxPerBot'].includes(k)) errors.push(`${at}.${k}: không có mục này.`);
      if (!Number.isInteger(row.id) || !ctx.items.has(row.id)) errors.push(`${at}.id: vật phẩm ${JSON.stringify(row.id)} không có trong danh mục.`);
      else if (seen.has(row.id)) errors.push(`${at}.id: vật phẩm ${row.id} bị trùng.`);
      seen.add(row.id);
      if (row.maxPerBot === undefined) row.maxPerBot = 2;
      if (!whole(row.target, 0, MAX_COUNT)) errors.push(`${at}.target: số nguyên ≥ 0.`);
      if (!whole(row.maxPerBot, 0, MAX_COUNT)) errors.push(`${at}.maxPerBot: số nguyên ≥ 0.`);
      if (!whole(row.price, 1, I32_MAX)) errors.push(`${at}.price: giá mỗi cái là số nguyên từ 1 đồng.`);
    });
  },
  squirrel(v, errors, ctx) {
    for (const [box, rows] of Object.entries(v.boxes || {})) {
      if (!Array.isArray(rows)) { errors.push(`boxes.${box}: phải là danh sách.`); continue; }
      const usable = new Set(rows.filter(e => ctx.items.has(e.itemId) && e.count > 0 && e.weight > 0).map(e => `${e.itemId}:${e.count}`));
      if (usable.size < 16) errors.push(`boxes.${box}: cần ít nhất 16 giải khác nhau có trọng số > 0 (đang có ${usable.size}), vì mỗi lần quay hiện 16 ô.`);
    }
  },
  giftcodes(v, errors) {
    if (!isObj(v.codes)) { errors.push('codes: phải là bảng mã.'); return; }
    const seen = new Set();
    for (const [code, def] of Object.entries(v.codes)) {
      const key = code.trim().toUpperCase();
      if (!/^[A-Z0-9_-]{3,32}$/.test(key)) errors.push(`Mã "${code}": 3–32 ký tự chữ, số, - hoặc _.`);
      if (seen.has(key)) errors.push(`Mã "${code}" bị trùng (không phân biệt hoa thường).`);
      seen.add(key);
      if (!isObj(def)) { errors.push(`Mã "${code}": nội dung không hợp lệ.`); continue; }
      for (const k of ['copper', 'gold', 'maxUses']) if (def[k] !== undefined && !(Number.isInteger(def[k]) && def[k] >= 0)) errors.push(`Mã "${code}".${k}: số nguyên ≥ 0.`);
      // S.Code carries the copper and gold amounts as i32.
      for (const k of ['copper', 'gold']) if (Number.isInteger(def[k]) && def[k] > I32_MAX) errors.push(`Mã "${code}".${k}: tối đa ${I32_MAX}.`);
      // welfare.cjs reads the expiry as `${expires}T23:59:59`, so only YYYY-MM-DD works there.
      if (def.expires !== undefined && def.expires !== '' && !validDay(def.expires)) errors.push(`Mã "${code}".expires: ngày không hợp lệ (YYYY-MM-DD).`);
    }
  },
};

// What the default file already uses is accepted as is: server-local item ids that are not in the
// shared catalog (e.g. Nguyên Bàn prizes) and chance keys that the default counts per 10000.
function scan(value, out) {
  if (Array.isArray(value)) { for (const v of value) scan(v, out); return out; }
  if (!isObj(value)) return out;
  for (const k of ['itemId', 'id']) if (Number.isInteger(value[k])) out.ids.add(value[k]);
  for (const [k, v] of Object.entries(value)) { if (/chance$/i.test(k) && num(v) && v > 1) out.wide.add(k); scan(v, out); }
  return out;
}

function validDay(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

// `base.items` is the item catalog (Map id -> def). `ANY_ITEM` skips the catalog check, for callers
// that cannot load the catalog (the boot-time override check in store.cjs).
const ANY_ITEM = { has: () => true, get: () => undefined };

function validate(name, value, defaults, base) {
  const errors = [];
  const known = scan(defaults, { ids: new Set(), wide: new Set() });
  const ctx = { ...base, extraIds: known.ids, wideChance: known.wide, rangeCount: RANGE_COUNT.has(name), maps: MAP_PATHS[name] || new Set(), noBroken: REWARD_CONFIGS.has(name) };
  if (Array.isArray(defaults) !== Array.isArray(value) || typeof value !== 'object' || value === null) return { errors: ['Dữ liệu phải cùng kiểu với bản mặc định.'], value };
  const copy = structuredClone(value);
  if (isObj(defaults)) for (const k of Object.keys(defaults)) if (!(k in copy)) errors.push(`Thiếu mục "${k}".`);
  walk(copy, '', ctx, errors);
  shape(copy, defaults, '', ctx, errors, true);
  SPECIFIC[name]?.(copy, errors, ctx);
  return { errors: [...new Set(errors)].slice(0, 50), value: copy };
}

module.exports = { validate, ANY_ITEM, MAX_COUNT };

// Enumerates every CDN asset the mirrored client (build 7c1bebf98598) can request and downloads the
// missing ones into client/cdn-mct.tepaylink.vn/h5, so the game runs with no internet (see OFFLINE=1).
//
// Usage: node server/scripts/fetch-assets.cjs [--dry-run | --verify] [--only=cat,cat] [--concurrency=N]
//   (default)   download what is missing; resumable (existing files are skipped, writes go via .part)
//   --dry-run   HEAD every missing file and report count and size per category; writes nothing
//   --verify    no network; list what is still missing locally (known CDN 404s are listed apart)
//   --only=     restrict to categories: code data map avatar bgm sfx ico ui art
//   --from-misses  only the paths the running server logged in resolved-data/cdn-runtime-misses.json
//
// How the client names its resources (decoded string tables; see docs/CLIENT-CHUNKS.md):
//   chunk-XLVHUKE3 "resenc": a logical name n is normalised (\ -> /, leading / and "res/" dropped,
//     lowercased, .mp3 -> .bgm). Types listed in resources.json `t` (avatar, map, bgm, data) are
//     encrypted and live at rese/<g>/<hex(SHA256(key||"n"||n))[0..16 bytes] as xx/rest>.vres;
//     "@data/..." under v/<build>/rese, the rest under rese/. Everything else is a plain file.
//       avatar  data/avatar/{clothes/mid|midm|midf<N>, effect/eid<N>}.tse   (main.js AvatarStore._urlFor,
//               chunk-MJOOGOQ6 part composer)
//       map     data/map1/<pathName>/<zx>_<zy>.jpg, 200 px zones over 25 px tiles (main.js _loadZone,
//               .vdat tileSize/zoneSize), smallMap/<pathName>.jpg underlay
//       bgm     data/sound/bgsound<N>.bgm; bgsound3319 is plain, 99xx ids (main.js Jg) are v/<build>/audio/
//       data    @data/<table>.json, @data/scene/<id>.json, @data/map/<pathName>.vmap
//   sfx     res/data/sound/sound.tse (plain)
//   ico     res/data/ico_jpg/icon_<icon>.jpg, res/data/ico_big/ico<iconBig>.png
//   ui      res/ui/... literals
//   art     /art/<file.swf|.tse>/index.json lists the images; each image is <name|id>.png plus
//           @<frame> (frames 2..n), @<state> (button states but up), @t<tick> (live.ticks 2..120)
//           (chunk-ZJQM76WU `it`, chunk-DUIZS5LM url rewriter, chunk-MBGQJ7I7 `Co`); /art/skin.json
//   code    v/<build>/: the import graph of src/, css/ literals, url() in css, img/ literals
// Numeric ids (models, effects, icons, music) come from the data tables the client and this server
// use: resolved-data/**, server/data, server/src literals and the decoded client strings. The CDN is a
// bucket without listing, so an id no table names cannot be discovered. The one exception: UI
// families the client numbers with a level/grade counter (res/ui/jingjie/<n>.png, res/data/mc/
// dantian/<n>.swf, ...) are swept over 0..SWEEP. --verify exits 1 while anything is missing.
// CDN 404s are remembered in resolved-data/cdn-absent.json so a resumed run does not ask again.
// asset-sources.cjs adds what the static audit found these rules miss (docs/ASSET-AUDIT.md): art tick
// rules, templated families, bounded probe ranges around known ids, and the runtime miss log.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '../..');
const BUILD = '7c1bebf98598';
const H5 = path.join(ROOT, 'client/cdn-mct.tepaylink.vn/h5');
const VER = 'v/' + BUILD + '/';
const UPSTREAM = 'https://cdn-mct.tepaylink.vn/h5/';
const ABSENT_FILE = path.join(ROOT, 'resolved-data/cdn-absent.json');
const CATS = ['code', 'data', 'map', 'avatar', 'bgm', 'sfx', 'ico', 'ui', 'art'];

const args = process.argv.slice(2);
const flag = n => args.includes('--' + n);
const opt = (n, d) => { const a = args.find(x => x.startsWith('--' + n + '=')); return a ? a.split('=')[1] : d; };
const MODE = flag('dry-run') ? 'dry' : flag('verify') ? 'verify' : 'fetch';
const ONLY = new Set(opt('only', CATS.join(',')).split(','));
const CONCURRENCY = Math.max(1, Math.min(6, Number(opt('concurrency', 6)) || 6));
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const SRC = require('./asset-sources.cjs');
const FROM_MISSES = flag('from-misses');
// Focused mode: download only the icons the item catalog references (server/src/gameplay/inventory.cjs
// itemDefinitions), i.e. every item's small icon_<icon>.jpg and big ico<iconBig>.png — the publisher
// layer (docs/PUBLISHER-DATA.md) adds thousands of these. Honours --dry-run / --verify / --concurrency.
const CATALOG_ICONS = flag('catalog-icons');

// ---------- resenc names ----------
const RES = readJson(path.join(ROOT, 'server/config/resources.json'));
const KEY = Buffer.from(RES.k, 'hex');
const ENC = new Set(RES.t || []);
const norm = s => String(s).replace(/\\/g, '/').replace(/^\/+/, '').replace(/^res\//i, '').toLowerCase().replace(/\.mp3$/, '.bgm');
function reseName(logical) {
  const h = crypto.createHash('sha256').update(Buffer.concat([KEY, Buffer.from('n'), Buffer.from(norm(logical))])).digest().subarray(0, 16).toString('hex');
  return `rese/${RES.g}/${h.slice(0, 2)}/${h.slice(2)}.vres`;
}

// ---------- entries ----------
const entries = new Map(); // rel -> { cat, name }
function add(cat, rel, name) {
  rel = rel.replace(/^\/+/, '');
  if (!entries.has(rel)) entries.set(rel, { cat, name: name || rel });
}
const encRel = (type, logical) => ENC.has(type) ? (logical.startsWith('@data/') ? VER : '') + reseName(logical) : 'res/' + logical.replace(/^@/, '');
const addEnc = (cat, type, logical) => add(cat, encRel(type, logical), logical);

// ---------- client strings (decoded string tables + plain literals) ----------
function walk(dir, ext) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name), ext) : e.name.endsWith(ext) ? [path.join(dir, e.name)] : []);
}
function chunkStrings(text) {
  const out = [];
  for (const m of text.matchAll(/"((?:[^"\\\n]|\\.){1,300})"|'((?:[^'\\\n]|\\.){1,300})'/g)) out.push(m[1] ?? m[2]);
  const dec = /function\s+([A-Za-z_$][\w$]*)\s*\(\s*(\w+)\s*,\s*(\w+)\s*\)\s*\{\s*\2\s*=\s*\2\s*-\s*(0x[0-9a-f]+)\s*;/.exec(text);
  if (!dec) return out;
  const grab = start => {
    if (start < 0) throw Error('function not found');
    for (let j = text.indexOf('{', start), depth = 0; j < text.length; j++) {
      if (text[j] === '{') depth++;
      else if (text[j] === '}' && --depth === 0) return text.slice(start, j + 1);
    }
    throw Error('unbalanced');
  };
  try {
    const decSrc = grab(text.indexOf('function ' + dec[1] + '('));
    const table = (/(?:const|var|let)\s+\w+\s*=\s*([A-Za-z_$][\w$]*)\(\)/.exec(decSrc) || [])[1];
    const ctx = vm.createContext({});
    vm.runInContext(grab(text.indexOf('function ' + table + '(')) + '\n' + decSrc, ctx);
    const rot = new RegExp('\\(function\\([^)]*\\)\\{[\\s\\S]*?\\}\\(' + table + ',\\s*0x[0-9a-f]+\\)\\)').exec(text);
    if (rot) try { vm.runInContext(rot[0], ctx); } catch { /* already in order */ }
    const n = vm.runInContext(table + '().length', ctx), base = parseInt(dec[4], 16);
    for (let i = base; i < base + n; i++) try { const s = ctx[dec[1]](i); if (typeof s === 'string') out.push(s); } catch { /* skip */ }
  } catch { /* no table */ }
  return out;
}

// ---------- ids from data ----------
const ids = { icon: new Set(), iconBig: new Set(), iconAny: new Set(), model: new Set(), gear: new Set(), effect: new Set(), bgm: new Set() };
// Model ids run past a million (mountfight.json: Phong Lôi / Huyết mounts 7778348xx, 777834xx).
const put = (set, v) => { v = Number(v); if (Number.isInteger(v) && v > 0 && v < (set === ids.model ? 2 ** 31 : 1e6)) set.add(v); };
const KEYMAP = [
  [/^(icon|itemIcon)$/, 'icon'], [/^(iconBig|bookIcon)$/, 'iconBig'], [/^(iconId|speakerIcon)$/, 'iconAny'],
  [/^(model|avatarId|minMountModel)$/, 'model'], [/^(avatar|look)$/, 'gear'],
  [/^(e0|e1|e2|effect|fx|eid|open|close)$/, 'effect'], [/^bgSound$/, 'bgm'],
];
function harvest(o, key) {
  if (Array.isArray(o)) { for (const x of o) harvest(x, key); return; }
  if (o && typeof o === 'object') { for (const [k, v] of Object.entries(o)) harvest(v, /^\d+$/.test(k) ? key : k); return; }
  if (key === undefined) return;
  for (const [re, set] of KEYMAP) if (re.test(key)) put(ids[set], o);
}
function harvestData() {
  const files = [...walk(path.join(ROOT, 'resolved-data'), '.json'), ...walk(path.join(ROOT, 'server/data'), '.json')]
    .filter(f => !/cdn-absent|world-coverage|download-report|extraction-report/.test(f));
  for (const f of files) {
    let j; try { j = readJson(f); } catch { continue; }
    const base = path.basename(f);
    if (base === 'skilltip.json') for (const s of j.skills || []) { put(ids.icon, s.a); put(ids.iconBig, s.g); }
    else if (base === 'target.json') for (const v of Object.values(j.monsters || {})) put(ids.iconAny, v);
    else if (base === 'map-movies.json') for (const list of Object.values(j)) for (const m of list) put(ids.effect, m[2]);
    else if (base === 'mount-models.json') for (const v of Object.values(j)) put(ids.model, v[1]);
    harvest(j);
  }
  // Server-side literals: item tables and appearance code in server/src.
  for (const f of walk(path.join(ROOT, 'server/src'), '.cjs')) {
    const t = fs.readFileSync(f, 'utf8');
    for (const m of t.matchAll(/\b(icon|iconBig|model|avatar|body)\s*:\s*(\d+)/g)) put(ids[{ icon: 'icon', iconBig: 'iconBig', model: 'model', avatar: 'gear', body: 'gear' }[m[1]]], m[2]);
    for (const m of t.matchAll(/\beid(\d+)/g)) put(ids.effect, m[1]);
  }
}

// ---------- categories ----------
function enumerateStatic(strings) {
  // code: index.html list, import graph, css, img
  const srcDir = path.join(H5, VER, 'src');
  const index = fs.readFileSync(path.join(ROOT, 'client/h5.mongchiton.vn/choi/index.html'), 'utf8');
  for (const m of index.matchAll(/v\/7c1bebf98598\/([\w./-]+\.(?:css|js))/g)) add('code', VER + m[1]);
  for (const m of index.matchAll(/"(src\/[\w./-]+\.js)"/g)) add('code', VER + m[1]);
  const seen = new Set(), queue = walk(srcDir, '.js');
  while (queue.length) {
    const f = queue.shift();
    if (seen.has(f)) continue;
    seen.add(f);
    add('code', path.relative(H5, f).replace(/\\/g, '/'));
    if (!fs.existsSync(f)) continue;
    const t = fs.readFileSync(f, 'utf8');
    for (const m of t.matchAll(/(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+\.js)['"]|['"](\.\/(?:res|features)\/[\w./-]+\.js)['"]/g)) queue.push(path.resolve(path.dirname(f), m[1] || m[2]));
  }
  for (const s of strings) {
    let m;
    if ((m = /^(css\/[\w/.-]+\.css)$/.exec(s))) add('code', VER + m[1]);
    if ((m = /^\/?(img\/[\w/.@-]+\.(?:png|webp|svg|avif|jpg|gif))$/.exec(s))) add('code', VER + m[1]);
    if ((m = /^\.\/(features\/[\w/.-]+\.js)$/.exec(s))) add('code', VER + 'src/' + m[1]);
  }
  const bando = path.join(ROOT, 'resolved-data/client-data/m-bando.json');
  if (fs.existsSync(bando)) for (const s of Object.values(readJson(bando).maps || {})) if (s.file) add('code', VER + 'img/brand/' + s.file);
  for (const css of walk(path.join(H5, VER, 'css'), '.css')) {
    for (const m of fs.readFileSync(css, 'utf8').matchAll(/url\(\s*['"]?([^'")#]+?)['"]?\s*\)/g)) {
      if (/^(data:|https?:)/.test(m[1])) continue;
      const rel = path.relative(H5, path.resolve(path.dirname(css), m[1].split('?')[0])).replace(/\\/g, '/');
      if (!rel.startsWith('..')) add(rel.startsWith('art/') ? 'art' : 'code', rel);
    }
  }
  for (const f of walk(path.join(H5, VER, 'data'), '.vdat')) add('code', path.relative(H5, f).replace(/\\/g, '/'));
}

function enumerateData(scenes, tables) {
  for (const t of tables) addEnc('data', 'data', '@data/' + t);
  for (const s of scenes) addEnc('data', 'data', `@data/scene/${s.id}.json`);
  for (const p of new Set(scenes.map(s => s.pathName))) addEnc('data', 'data', `@data/map/${p}.vmap`);
}

function enumerateMaps(scenes, vdat) {
  const tile = vdat.tileSize || 25, zone = vdat.zoneSize || 200, size = new Map();
  for (const s of scenes) {
    const cur = size.get(s.pathName) || { w: 0, h: 0 };
    size.set(s.pathName, { w: Math.max(cur.w, s.w || 0), h: Math.max(cur.h, s.h || 0) });
  }
  for (const [p, { w, h }] of size) {
    addEnc('map', 'map', `smallMap/${p}.jpg`);
    for (let y = 0; y < Math.ceil(h * tile / zone); y++)
      for (let x = 0; x < Math.ceil(w * tile / zone); x++) addEnc('map', 'map', `data/map1/${p}/${x}_${y}.jpg`);
  }
  return size;
}

function enumerateAvatars(strings) {
  const mids = new Set(), eids = new Set(ids.effect);
  for (const s of strings) {
    let m;
    if ((m = /^eid(\d+)$/.exec(s))) eids.add(+m[1]);
    if ((m = /^(mid[mf]?\d+)$/.exec(s))) mids.add(m[1]);
  }
  for (const n of ids.model) mids.add('mid' + n);
  // Gear and bodies are drawn plain and mounted (midm); Hoa Sơn swords also as N+1 and midf (main.js hslk init).
  for (const n of ids.gear) { mids.add('mid' + n); mids.add('midm' + n); eids.add(n); }
  const hs = path.join(ROOT, 'server/data/huashan.json');
  if (fs.existsSync(hs)) for (const m of JSON.stringify(readJson(hs)).matchAll(/"look":(\d+)/g)) for (const n of [+m[1], +m[1] + 1]) { mids.add('mid' + n); mids.add('midf' + n); }
  for (const m of mids) addEnc('avatar', 'avatar', `data/avatar/clothes/${m}.tse`);
  for (const e of eids) addEnc('avatar', 'avatar', `data/avatar/effect/eid${e}.tse`);
}

function enumerateSound(scenes, strings) {
  const plain = new Set([3319]), versioned = new Set();
  for (const s of strings) { const m = /^bgsound(\d+)\.bgm$/.exec(s); if (m) ids.bgm.add(+m[1]); }
  for (const s of scenes) put(ids.bgm, s.bgSound);
  // main.js Jg: the 99xx battle tracks are shipped with the build, not encrypted.
  for (const n of ids.bgm) if (n >= 9901 && n <= 9925) versioned.add(n);
  for (const n of ids.bgm) {
    if (plain.has(n)) add('bgm', `res/data/sound/bgsound${n}.bgm`);
    else if (versioned.has(n)) add('bgm', `${VER}audio/bgsound${n}.bgm`);
    else addEnc('bgm', 'bgm', `data/sound/bgsound${n}.bgm`);
  }
  add('sfx', 'res/data/sound/sound.tse');
}

function enumerateIcons(strings) {
  for (const n of ids.icon) add('ico', `res/data/ico_jpg/icon_${n}.jpg`);
  for (const n of ids.iconBig) add('ico', `res/data/ico_big/ico${n}.png`);
  for (const n of ids.iconAny) { add('ico', `res/data/ico_jpg/icon_${n}.jpg`); add('ico', `res/data/ico_big/ico${n}.png`); }
  for (const s of strings) { const m = /^\/?(?:res\/)?(data\/ico_(?:big|jpg)\/[\w.-]+\.(?:png|jpg))$/.exec(s); if (m) add('ico', 'res/' + m[1]); }
}

function enumerateUi(strings) {
  for (const s of strings) {
    const m = /^\/?res\/(ui\/[\w/.@ %-]+\.(?:png|jpg|webp|gif))$/.exec(s);
    if (m) add('ui', 'res/' + m[1]);
  }
  for (const f of walk(path.join(H5, 'res/ui'), '')) add('ui', path.relative(H5, f).replace(/\\/g, '/'));
  // Counter-style families the client builds from a level/grade/id (decoded "/res/ui/<dir>/" + n):
  // a bounded sweep, since no table lists them. CDN 404s are remembered.
  for (let n = 0; n <= SWEEP; n++) {
    for (const d of ['jingjie', 'sishenshou', 'zhanwen', 'yijinjing']) add('ui', `res/ui/${d}/${n}.png`);
    if (n >= 1 && n <= 25) add('ui', `res/data/h5/biaoche/longlan/${n}.webp`); // escort cart 10: {dir longlan, frames 25}
    for (const f of [`face28/${n}.jpg`, `jianhu/youjian${n}.png`, `jianhu/wujian${n}.png`, `huopao/img${n}.png`, `huopao/imgpaodan${n}.png`]) add('ui', 'res/ui/' + f);
  }
}
const SWEEP = 40;
const NAMED_ART = new Set(); // art files the client names literally (not swept)

// Art files named by the client; index.json of each lists its images.
function artFiles(strings) {
  const files = new Set(['program526/skin/skin.tse', 'program526/skin/ui.tse', 'program526/skin/sceneRes.tse', 'program526/skin/loginui.tse']);
  for (const s of strings) {
    const m = /^\/?(?:art\/)?((?:program526|res)\/[\w/.@-]*?\.(?:swf|tse))(?:\/|$)/.exec(s);
    if (m && !/\.\.|\/\.(swf|tse)$/.test(m[1]) && !m[1].startsWith('res/data/avatar/') && !m[1].startsWith('res/data/sound/')) files.add(m[1].replace(/^res\/res\//, 'res/'));
  }
  for (const f of walk(path.join(H5, 'art'), 'index.json')) files.add(path.relative(path.join(H5, 'art'), path.dirname(f)).replace(/\\/g, '/'));
  for (const f of files) NAMED_ART.add(f);
  // Movies named by a counter (main.js / chunk-DUIZS5LM: anqi, gongjian, dongxiao, zhanhun, dantian,
  // gugu9jian, 18zhang, flag, biaoche, huodong, ynHuodong): same bounded sweep as enumerateUi.
  for (let n = 0; n <= SWEEP; n++) {
    for (const f of [`anqi/${n}`, `gongjian/gongjian${n}`, `dongxiao/${n}`, `zhanhun/${n}`, `dantian/${n}`, `gugu9jian/${n}`, `18zhang/long${n}`, `flag/lv${n}flag`]) files.add(`res/data/mc/${f}.swf`);
    for (const f of [`huodong/${n}`, `huodong/jiangli/${n}`, `ynHuodong/${n}`]) files.add(`res/ui/${f}.swf`);
    if (n <= 12) for (let m = 0; m <= 12; m++) files.add(`res/data/mc/dantian/${n}/${m}.swf`);
  }
  for (const f of SRC.artFiles()) { files.add(f); NAMED_ART.add(f); }
  return files;
}
function artImages(file, index) {
  const base = 'art/' + file.split('/').map(encodeURIComponent).join('/') + '/';
  add('art', base + 'index.json');
  for (const im of index.images || []) {
    if (im.error) continue;
    const key = encodeURIComponent(String(im.name || im.id));
    add('art', base + key + '.png');
    for (let f = 2; f <= (im.frames || 1); f++) add('art', `${base}${key}@${f}.png`);
    for (const st of im.states || []) if (st !== 'up') add('art', `${base}${key}@${encodeURIComponent(st)}.png`);
    // Live sprites also have @t<tick> files when they have @<frame> ones (e.g. mc/gugu9jian/3.swf/0@t5.png).
    for (let t = 0, n = SRC.tickCount(file, im); t < n; t++) add('art', `${base}${key}@t${t}.png`);
  }
}

// ---------- network ----------
const UA = { 'User-Agent': 'vlcm-offline-mirror/1.0' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function request(rel, method) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(UPSTREAM + rel, { method, headers: UA, signal: AbortSignal.timeout(60000) });
      if (res.status === 404 || res.status === 403) { await res.arrayBuffer().catch(() => {}); return { status: 404 }; }
      if (!res.ok) throw Error('HTTP ' + res.status);
      if (method === 'HEAD') return { status: 200, size: Number(res.headers.get('content-length')) || 0 };
      return { status: 200, body: Buffer.from(await res.arrayBuffer()) };
    } catch (e) {
      if (attempt >= 4) return { status: 0, error: e.message };
      await sleep(1000 * 2 ** attempt + Math.random() * 500);
    }
  }
}
async function pool(items, fn) {
  let next = 0, done = 0;
  const tick = setInterval(() => process.stderr.write(`  ${done}/${items.length}\r`), 5000);
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < items.length) { const i = next++; await fn(items[i], i); done++; }
  }));
  clearInterval(tick);
}
const localPath = rel => path.join(H5, rel);
function save(rel, body) {
  const file = localPath(rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.part', body);
  fs.renameSync(file + '.part', file);
}

// ---------- catalog icons (focused) ----------
async function catalogIcons() {
  const absent = fs.existsSync(ABSENT_FILE) ? new Set(readJson(ABSENT_FILE).paths) : new Set();
  const saveAbsent = () => fs.writeFileSync(ABSENT_FILE, JSON.stringify({ about: 'CDN paths enumerated by server/scripts/fetch-assets.cjs that the CDN answers 404 for (build ' + BUILD + ').', paths: [...absent].sort() }, null, 0) + '\n');
  const defs = require('../src/gameplay/inventory.cjs').itemDefinitions;
  const rels = new Set();
  for (const d of defs) {
    if (d.icon) rels.add(`res/data/ico_jpg/icon_${d.icon}.jpg`);
    const big = d.iconBig ?? d.icon;
    if (big) rels.add(`res/data/ico_big/ico${big}.png`);
  }
  const all = [...rels];
  const present = all.filter(rel => fs.existsSync(localPath(rel)));
  const known404 = all.filter(rel => !fs.existsSync(localPath(rel)) && absent.has(rel));
  const missing = all.filter(rel => !fs.existsSync(localPath(rel)) && !absent.has(rel));
  console.log(`catalog icons: ${defs.length} items, ${rels.size} icon files referenced; ${present.length} present, ${known404.length} known CDN 404, ${missing.length} to ${MODE === 'dry' ? 'probe' : 'fetch'}`);
  if (MODE === 'verify') { for (const rel of missing) console.log('MISSING', rel); if (missing.length) process.exitCode = 1; return; }
  let fetched = 0, bytes = 0, cdn404 = 0, failed = 0, lastSave = Date.now();
  await pool(missing, async rel => {
    const r = await request(rel, MODE === 'dry' ? 'HEAD' : 'GET');
    if (r.status === 404) { cdn404++; absent.add(rel); }
    else if (r.status !== 200) { failed++; console.log('FAILED', rel, r.error || ''); }
    else if (MODE === 'dry') { bytes += r.size; }
    else { save(rel, r.body); fetched++; bytes += r.body.length; }
    if (Date.now() - lastSave > 30000) { lastSave = Date.now(); if (MODE === 'fetch') saveAbsent(); }
  });
  if (MODE === 'fetch') saveAbsent();
  const mb = n => (n / 1048576).toFixed(1) + ' MB';
  console.log(`\n${MODE === 'dry' ? 'would download' : 'downloaded'} ${MODE === 'dry' ? missing.length - cdn404 : fetched} files, ${mb(bytes)}; ${cdn404} new CDN 404s; ${failed} failed`);
}

// ---------- main ----------
async function main() {
  if (CATALOG_ICONS) return catalogIcons();
  const absent = fs.existsSync(ABSENT_FILE) ? new Set(readJson(ABSENT_FILE).paths) : new Set();
  const saveAbsent = () => { if (MODE === 'fetch') fs.writeFileSync(ABSENT_FILE, JSON.stringify({ about: 'CDN paths enumerated by server/scripts/fetch-assets.cjs that the CDN answers 404 for (build ' + BUILD + ').', paths: [...absent].sort() }, null, 0) + '\n'); };

  // --from-misses only checks the logged paths, so it skips the full client/data/scene scan (the
  // slow part: every chunk, every resolved-data table and every scene file).
  const strings = [];
  let vdat = { scenes: [] }, scenes = [], tables = [];
  if (!FROM_MISSES) {
    for (const f of walk(path.join(H5, VER, 'src'), '.js')) strings.push(...chunkStrings(fs.readFileSync(f, 'utf8')));
    harvestData();
    const vdatFile = walk(path.join(H5, VER, 'data'), '.vdat')[0];
    if (vdatFile) vdat = readJson(vdatFile);
    const sceneDir = path.join(ROOT, 'resolved-data/scene');
    const byId = new Map(fs.readdirSync(sceneDir).map(f => readJson(path.join(sceneDir, f))).map(s => [s.id, s]));
    for (const s of vdat.scenes) if (!byId.has(s.id)) byId.set(s.id, s);
    scenes = [...byId.values()];
    tables = [...new Set(strings.filter(s => /^data\/[\w-]+\.json$/.test(s)).map(s => s.slice(5)))].filter(t => t !== 'boot.json');
  }

  let mapSizes = new Map(), probes = {};
  if (FROM_MISSES) for (const [rel, cat] of SRC.missEntries(ROOT)) add(cat, rel);
  else {
    enumerateStatic(strings);
    enumerateData(scenes, tables);
    mapSizes = enumerateMaps(scenes, vdat);
    enumerateAvatars(strings);
    enumerateSound(scenes, strings);
    enumerateIcons(strings);
    enumerateUi(strings);
    probes = SRC.enumerate({ add, addEnc, encRel, ids, root: ROOT, h5: H5, scenes, exists: rel => fs.existsSync(localPath(rel)) });
  }

  // Art indexes: read local ones, fetch missing ones (kept in memory on a dry run).
  const arts = ONLY.has('art') && !FROM_MISSES ? [...artFiles(strings)] : [];
  const indexes = new Map();
  // A movie without an index is still drawn from its root timeline, <file>/0.png.
  const noIndex = file => { if (NAMED_ART.has(file)) add('art', 'art/' + file.split('/').map(encodeURIComponent).join('/') + '/0.png'); };
  await pool(arts, async file => {
    const rel = 'art/' + file.split('/').map(encodeURIComponent).join('/') + '/index.json';
    if (fs.existsSync(localPath(rel))) { try { indexes.set(file, readJson(localPath(rel))); } catch { /* broken */ } return; }
    if (MODE === 'verify' || absent.has(rel)) { add('art', rel); if (absent.has(rel)) noIndex(file); return; }
    const r = await request(rel, 'GET');
    if (r.status === 404) { absent.add(rel); add('art', rel); noIndex(file); return; }
    if (r.status !== 200) { add('art', rel); return; }
    try { indexes.set(file, JSON.parse(r.body.toString('utf8'))); } catch { return; }
    if (MODE === 'fetch') save(rel, r.body);
  });
  for (const [file, index] of indexes) artImages(file, index);
  for (const file of arts) for (const rel of SRC.artLeaves(file, indexes.has(file))) add('art', rel);
  if (!FROM_MISSES) add('art', 'art/skin.json');

  // Missing set.
  const stats = Object.fromEntries(CATS.map(c => [c, { listed: 0, present: 0, presentBytes: 0, missing: 0, absent: 0, bytes: 0, fetched: 0, failed: 0 }]));
  const missing = [];
  for (const [rel, e] of entries) {
    if (!ONLY.has(e.cat)) continue;
    const st = stats[e.cat];
    st.listed++;
    if (fs.existsSync(localPath(rel))) { st.present++; st.presentBytes += fs.statSync(localPath(rel)).size; continue; }
    if (absent.has(rel)) { st.absent++; continue; }
    missing.push(rel);
  }
  for (const [k, p] of Object.entries(probes)) console.log(`probe ${k}: ${p.probes} ids in ${p.ranges.map(r => r.join('..')).join(' ')}`);
  console.log(`enumerated ${entries.size} paths; ${scenes.length} scenes over ${mapSizes.size} maps; ${arts.length} art files (${indexes.size} indexed); ${missing.length} missing locally`);

  if (MODE === 'verify') {
    for (const rel of missing) { stats[entries.get(rel).cat].missing++; console.log('MISSING', entries.get(rel).cat, rel, entries.get(rel).name !== rel ? '(' + entries.get(rel).name + ')' : ''); }
  } else {
    let lastSave = Date.now();
    await pool(missing, async rel => {
      const e = entries.get(rel), st = stats[e.cat];
      const r = await request(rel, MODE === 'dry' ? 'HEAD' : 'GET');
      if (r.status === 404) { st.absent++; absent.add(rel); }
      else if (r.status !== 200) { st.failed++; st.missing++; console.log('FAILED', rel, r.error || ''); }
      else if (MODE === 'dry') { st.missing++; st.bytes += r.size; }
      else { save(rel, r.body); st.fetched++; st.bytes += r.body.length; }
      if (Date.now() - lastSave > 30000) { lastSave = Date.now(); saveAbsent(); }
    });
    saveAbsent();
  }

  const mb = n => (n / 1048576).toFixed(1) + ' MB';
  let total = 0, count = 0;
  console.log('\ncategory   listed  present  ' + (MODE === 'fetch' ? 'fetched' : 'missing') + '  cdn-404  failed  size');
  for (const c of CATS) {
    const s = stats[c];
    if (!s.listed) continue;
    const n = MODE === 'fetch' ? s.fetched : s.missing;
    total += s.bytes; count += n;
    console.log(`${c.padEnd(9)} ${String(s.listed).padStart(7)} ${String(s.present).padStart(8)} ${String(n).padStart(8)} ${String(s.absent).padStart(8)} ${String(s.failed).padStart(7)}  ${MODE === 'verify' ? '' : mb(s.bytes)} (present ${mb(s.presentBytes)})`);
  }
  console.log(MODE === 'dry' ? `\nwould download ${count} files, ${mb(total)}` : MODE === 'fetch' ? `\ndownloaded ${count} files, ${mb(total)}` : `\n${count} files missing`);
  if (MODE === 'verify' && count) process.exitCode = 1;
}

main().catch(e => { console.error(e); process.exit(1); });

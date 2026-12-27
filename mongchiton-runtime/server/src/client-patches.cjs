// Serve-time patches for the mirrored client. The files under client/ are never edited: the static
// handler in app.cjs passes each text response through apply() after the domain rewrite.
//
// Every patch is an exact-string replacement keyed by the file's path under the CDN root, and its
// `find` must occur exactly once in that file. If any patch of a file does not (another client
// build, a re-mirrored chunk), the whole file is served unpatched and a warning is logged once,
// rather than serving a half-patched chunk. CLIENT_PATCHES=0 turns the layer off.
//
// A patch sees the text actually served: by default the readable client (client-readable/, plain
// string literals, prettier-formatted), or the obfuscated mirror with CLIENT_READABLE=0, where strings
// sit in an encoded table and a patch has to replace the decoder call at the use site (`d(0x424)`).
// Give such a patch `variant: 'readable'` or `'original'`; a patch without one applies to both. The
// key is always the mirror path. docs/CLIENT-CHUNKS.md.
//
// The five patches that rewrote the quest-gate copy (Ám khí, Cung tên, the Ám khí inspect text, the
// Đan điền tab tooltip and its guide step) were removed when those systems went back to the original
// Trưởng Lão quests (508, 509, 510), so the client shows its own text again (docs/FEATURE-UNLOCKS.md).
//
// Full kungfu names (user decision, 2026-12-11): the Mộng Chí Tôn client abbreviates Độc Cô Cửu Kiếm
// and Giáng Long Thập Bát Chưởng as "Độc Cô 9 Kiếm" / "GL 18 Chưởng" on the Công pháp tab buttons, the
// GL18 panel title and the two lực chiến lines; its own tips and notices use the full names. The tab
// buttons are 80 px wide with nowrap, which is why the client shortened them, so kungfu.css lets a
// button wrap to two lines (one-line buttons keep their 20 px height). Readable form only for the JS:
// with CLIENT_READABLE=0 the encoded strings are left as they are.
//
// Self-play panel rows (bàn đa tab, "Việc tự làm"): the client marks "Nhiệm vụ chính" / "Nhiệm vụ ngày"
// done once H_ finds nothing to do for 6 s, and never looks at them again. A finished quest below its
// endLevel does exactly that, so the character kept grinding past the level and never handed it in. The
// patch puts such a row back in the queue as soon as H_ finds work again (level reached, or a skipped
// quest's 5 minutes are over), only while the panel's own self-play is still running.
//
// Self-play also walks to a quest's "go to this point" step (objective kinds 52/53 with a point).
const crypto = require('crypto');

const BUILD = 'v/7c1bebf98598/src/';
const DUGU = 'Độc Cô Cửu Kiếm', GL18 = 'Giáng Long Thập Bát Chưởng';
// Each entry: { id, file: BUILD + '<chunk>.js', find: "<exact text>", replace: "<text>", variant? }.
const PATCHES = Object.freeze([
  { id: 'kf-tab-dugu', file: BUILD + 'main.js', variant: 'readable',
    find: 'label: "Độc Cô 9 Kiếm",', replace: `label: "${DUGU}",` },
  { id: 'kf-tab-gl18', file: BUILD + 'main.js', variant: 'readable',
    find: 'label: "GL 18 Chưởng",', replace: `label: "${GL18}",` },
  { id: 'gl18-title', file: BUILD + 'chunk-TT4VHDC7.js', variant: 'readable',
    find: 'title: "GL 18 Chưởng",', replace: `title: "${GL18}",` },
  { id: 'power-gl18', file: BUILD + 'chunk-E7IVD3HZ.js', variant: 'readable',
    find: '"GL 18 Chưởng cộng:  "', replace: `"${GL18} cộng: "` },
  { id: 'power-dugu', file: BUILD + 'chunk-E7IVD3HZ.js', variant: 'readable',
    find: '"Độc Cô 9 Kiếm cộng: "', replace: `"${DUGU} cộng: "` },
  { id: 'selfplay-row-revive', file: BUILD + 'main.js', variant: 'readable',
    find: '      let al3 = !1,\n        al4 = this.nghi\n',
    replace: [
      '      if (!this.nghi && this.tuChoi && al2 && al2.state.on)',
      '        for (let row of this.viec.values()) {',
      '          if (row.tt !== "xong" || (row.ma !== "nv-chinh" && row.ma !== "nv-ngay" && row.ma !== "nv-phu")) continue;',
      '          let list = this.env.tasks(),',
      '            kinds = row.ma === "nv-chinh" ? hp : row.ma === "nv-phu" ? hpPhu : sK;',
      '          list && H_(list, this.env.level(), (id) => al2.state.skip.has(id), kinds).kind !== "grind" &&',
      '            ((row.tt = "cho"), (row.ranhTu = 0));',
      '        }',
      '      let al3 = !1,',
      '        al4 = this.nghi',
      '',
    ].join('\n') },
  // "Nhiệm vụ phụ" row in Việc tự làm: the client's rows only cover main (type 1) and daily quests, so
  // the side quests (type 2: Trưởng Lão's Ám khí 508, bow 509, Đan điền 510, and the rest) were never
  // done by self-play. The row runs the same self-play with the side-quest type list.
  { id: 'selfplay-side-row', file: BUILD + 'chunk-DUIZS5LM.js', variant: 'readable',
    find: '    { ma: "nv-chinh", ten: "Nhiệm vụ chính" },\n',
    replace: '    { ma: "nv-chinh", ten: "Nhiệm vụ chính" },\n    { ma: "nv-phu", ten: "Nhiệm vụ phụ (Ám khí, Cung, Đan điền...)" },\n' },
  { id: 'selfplay-side-kinds', file: BUILD + 'main.js', variant: 'readable',
    find: 'var hp = Object.freeze([a4m]),\n',
    replace: 'var hp = Object.freeze([a4m]),\n  hpPhu = Object.freeze([2]),\n' },
  { id: 'selfplay-side-case', file: BUILD + 'main.js', variant: 'readable',
    find: '        case "nv-chinh":\n        case "nv-ngay":\n',
    replace: '        case "nv-chinh":\n        case "nv-phu":\n        case "nv-ngay":\n' },
  { id: 'selfplay-side-pick', file: BUILD + 'main.js', variant: 'readable',
    find: '      let al4 = al1.ma === "nv-chinh" ? hp : al1.ma === "nv-ngay" ? sK : iK;\n',
    replace: '      let al4 = al1.ma === "nv-chinh" ? hp : al1.ma === "nv-phu" ? hpPhu : al1.ma === "nv-ngay" ? sK : iK;\n' },
  { id: 'selfplay-side-done', file: BUILD + 'main.js', variant: 'readable',
    find: '              al1.ma === "nv-chinh"\n                ? "Không còn nhiệm vụ chính làm được (chờ lên cấp)"\n',
    replace: '              al1.ma === "nv-chinh"\n                ? "Không còn nhiệm vụ chính làm được (chờ lên cấp)"\n                : al1.ma === "nv-phu"\n                ? "Không còn nhiệm vụ phụ làm được"\n' },
  { id: 'selfplay-side-keep', file: BUILD + 'main.js', variant: 'readable',
    find: '          !al2.some((al4) => al4 === "nv-chinh" || al4 === "nv-ngay" || al4 === "treo-may") &&\n',
    replace: '          !al2.some((al4) => al4 === "nv-chinh" || al4 === "nv-phu" || al4 === "nv-ngay" || al4 === "treo-may") &&\n' },
  // Condition objectives (52/53) the server completes when the player stands at the objective point
  // ("reach", tasks.cjs). H_ only walks to talk/kill/collect steps and stops at anything else, so
  // self-play gave up on the quest there. Treat such a step as walking to that point.
  { id: 'selfplay-reach-step', file: BUILD + 'main.js', variant: 'readable',
    find: '          if (ala.kind === a4b || ala.kind === a4d)\n',
    replace: [
      '          if ((ala.kind === 52 || ala.kind === 53) && ala.x > 0 && ala.y > 0)',
      '            return al8({ id: 0, sceneId: ala.sceneId, x: ala.x, y: ala.y }, "talk");',
      '          if (ala.kind === a4b || ala.kind === a4d)',
      '',
    ].join('\n') },
  // Catch-a-mount objectives (kind 8, e.g. Bắt Thú Cưỡi): H_ stopped at them, so self-play never did
  // the quest. The step becomes a walk to the objective point; once there, self-play clicks the nearest
  // wild horse of that name the way a player does (game.interact, the same call the quest runner cK
  // makes), and sets the quest aside for 5 minutes with a notice when the stable is full.
  { id: 'selfplay-catch-step', file: BUILD + 'main.js', variant: 'readable',
    find: [
      '              name: al5.name,',
      '            };',
      '          break;',
      '        }',
      '      }',
      '  }',
      '  return { kind: "grind" };',
    ].join('\n'),
    replace: [
      '              name: al5.name,',
      '            };',
      '          if (ala.kind === a4e)',
      '            return {',
      '              kind: "kill",',
      '              taskId: al5.id,',
      '              sceneId: ala.sceneId,',
      '              x: ala.x,',
      '              y: ala.y,',
      '              name: al5.name,',
      '              catchName: ala.name,',
      '            };',
      '          break;',
      '        }',
      '      }',
      '  }',
      '  return { kind: "grind" };',
    ].join('\n') },
  { id: 'selfplay-catch-act', file: BUILD + 'main.js', variant: 'readable',
    find: '    if (al2.state.isStart) {\n      alu > Tat ? al2.stop() : al8(alq);\n      return;\n    }\n',
    replace: [
      '    if (alp.catchName) {',
      '      if (al2.state.isStart) {',
      '        al2.stop();',
      '        return;',
      '      }',
      '      if (alu <= vat) {',
      '        if (alr < al6.waitUntil) return;',
      '        al6.waitUntil = alr + 8000;',
      '        let ma = al3.mounts;',
      '        if (ma && ma.maxSlot() > 0 && ma.list().length >= ma.maxSlot()) {',
      '          al6.skip.set(alp.taskId, alr + Eat);',
      '          al9("Tự chơi: chuồng thú cưỡi đã đầy, hãy thả bớt để bắt " + alp.catchName + ".");',
      '          return;',
      '        }',
      '        let ngua = ma && !al4.main.moving ? Vat(al4.chars.values(), ma.wild, alp.catchName, al4.main) : null;',
      '        ngua',
      '          ? (akC.emit("travel:cancel"), al3.interact(ngua), al8("bắt " + ngua.name + \' cho nhiệm vụ "\' + alp.name + \'"\'))',
      '          : al8("chờ " + alp.catchName + " xuất hiện");',
      '        return;',
      '      }',
      '    }',
      '    if (al2.state.isStart) {',
      '      alu > Tat ? al2.stop() : al8(alq);',
      '      return;',
      '    }',
      '',
    ].join('\n') },
  // "Xong việc tự làm thì Train quái Trợ Chiến" hands the last step (treo máy) to the Trợ Chiến train mode:
  // the panel pauses, self-play is switched off and C 50617 TrainOpen is sent. With no answer to 50617
  // (an older server, or Trợ Chiến off) the character stood still for good. After 3 unanswered
  // TrainOpen requests (15 s apart), train is dropped for the session and the panel's treo máy row runs.
  // Only a request that timed out unanswered counts. A fresh request (no pending one: the last was
  // answered and used, S 50618 -> coTrain -> TrainStart) resets the count, so a Train mode that stops
  // and is started again many times in one session is not mistaken for a server that never answers.
  { id: 'trochien-train-fallback', file: BUILD + 'main.js', variant: 'readable',
    find: 'this.tc.v.train && this.env.bo.chiConTreo() ? "train" : ""',
    replace: 'this.tc.v.train && !this.khongTrain && this.env.bo.chiConTreo() ? "train" : ""' },
  // The Trợ Chiến panel names item quality 2 "Lục" and 3 "Lam", but the client's own colour table
  // (chunk-JDZN5XQZ `I`) draws 2 blue (#1e90ff) and 3 green (#00ff00), and the bag, tooltips and
  // ground labels follow that table. So "bán tới phẩm Lam" sold green gear. Name them by the colour.
  { id: 'trochien-quality-sell-labels', file: BUILD + 'chunk-DUIZS5LM.js', variant: 'readable',
    find: '{ v: 2, ten: "Lục" },\n            { v: 3, ten: "Lam" },',
    replace: '{ v: 2, ten: "Lam" },\n            { v: 3, ten: "Lục" },' },
  { id: 'trochien-quality-report-labels', file: BUILD + 'chunk-IHRIYAEX.js', variant: 'readable',
    find: '{ 2: "Lục", 3: "Lam", 4: "Tím",',
    replace: '{ 2: "Lam", 3: "Lục", 4: "Tím",' },
  { id: 'trochien-train-giveup', file: BUILD + 'main.js', variant: 'readable',
    find: [
      '          if (!this.bai || (this.bai.xin && al2 >= this.bai.han))',
      '            return (',
      '',
    ].join('\n'),
    replace: [
      '          if (!this.bai ? ((this.hoiTrain = 0), !1) : this.bai.xin && al2 >= this.bai.han && (this.hoiTrain = (this.hoiTrain | 0) + 1) >= Rdt)',
      '            return ((this.khongTrain = !0), (this.bai = null), (this.chu = "Train quái Trợ Chiến chưa dùng được, chuyển sang treo máy"), !1);',
      '          if (!this.bai || (this.bai.xin && al2 >= this.bai.han))',
      '            return (',
      '',
    ].join('\n') },
  // Mount savvy panel (Luyện thú cưỡi, "Tăng ngộ tính"): the client draws the learned skills and only a
  // label over the "Kỹ năng chưa lãnh ngộ" row, which nothing fills. The row now shows, dimmed, the skills
  // the mount can still learn on this server (mounts.cjs learnable, minus those it knows).
  { id: 'mount-savvy-unlearned-row', file: BUILD + 'main.js', variant: 'readable',
    find: [
      '          ? ((al4.skills = afN(agG("div", "zq-skills"), 10, 132)),',
      '            al3.append(',
      '              afT("feed-itembar", 8, 130),',
      '              afP("zq-orange", 10, 110, afM("#当前坐骑技能")),',
      '              afP("zq-white", 10, 170, afM("#尚未领悟的技能")),',
      '              al4.skills,',
      '            ))',
    ].join('\n'),
    replace: [
      '          ? ((al4.skills = afN(agG("div", "zq-skills"), 10, 132)),',
      '            (al4.unlearned = afN(agG("div", "zq-skills"), 10, 192)),',
      '            al3.append(',
      '              afT("feed-itembar", 8, 130),',
      '              afP("zq-orange", 10, 110, afM("#当前坐骑技能")),',
      '              afP("zq-white", 10, 170, afM("#尚未领悟的技能")),',
      '              al4.skills,',
      '              al4.unlearned,',
      '            ))',
    ].join('\n') },
  { id: 'mount-savvy-unlearned-fill', file: BUILD + 'main.js', variant: 'readable',
    find: [
      '              al2.skills.map((ala) => afY(ala, this.deps.tip)),',
      '              { cols: 8, dx: 39, dy: 40, rows: 1 },',
      '            ));',
    ].join('\n'),
    replace: [
      '              al2.skills.map((ala) => afY(ala, this.deps.tip)),',
      '              { cols: 8, dx: 39, dy: 40, rows: 1 },',
      '            ),',
      '            al3.unlearned &&',
      '              afZ(',
      '                al3.unlearned,',
      '                ' + JSON.stringify(require('./gameplay/mounts.cjs').learnable) + '.filter((ala) => !al2.skills.includes(ala)).map((ala) => { let alb = afY(ala, this.deps.tip); return ((alb.style.opacity = "0.45"), alb); }),',
      '                { cols: 8, dx: 39, dy: 40, rows: 1 },',
      '              ));',
    ].join('\n') },
  { id: 'kf-tab-wrap', file: 'v/7c1bebf98598/css/kungfu.css',
    find: '.kf-menu-btn{position:relative;isolation:isolate;width:80px;height:20px;padding:0;border:0;background:none;color:var(--c-blue50);text-align:center;line-height:19px;white-space:nowrap;cursor:pointer}',
    replace: '.kf-menu-btn{position:relative;isolation:isolate;width:80px;min-height:20px;height:auto;padding:3px 2px;border:0;background:none;color:var(--c-blue50);text-align:center;line-height:14px;white-space:normal;cursor:pointer}' },
]);

function count(text, find) {
  let n = 0;
  for (let i = text.indexOf(find); i >= 0; i = text.indexOf(find, i + find.length)) n++;
  return n;
}

function createPatcher({ enabled = process.env.CLIENT_PATCHES !== '0', patches = PATCHES, warn = console.warn } = {}) {
  const byFile = new Map();
  for (const p of patches) {
    if (!p.find || p.find === p.replace) throw Error('client patch ' + p.id + ': empty or no-op');
    if (p.variant && p.variant !== 'readable' && p.variant !== 'original') throw Error('client patch ' + p.id + ': unknown variant ' + p.variant);
    if (!byFile.has(p.file)) byFile.set(p.file, []);
    byFile.get(p.file).push(p);
  }
  const warned = new Set();
  // file -> {key, text, etag}: the last result, so a 1.9 MB main.js is patched once per content.
  const cache = new Map();

  // Returns { text, applied: [ids], etag } where etag is set only when the file was patched.
  // `variant` ('readable' | 'original') selects the patches written for that form of the file.
  function apply(file, text, variant) {
    const all = enabled ? byFile.get(file) : undefined;
    const list = all && variant ? all.filter((p) => !p.variant || p.variant === variant) : all;
    if (!list || !list.length) return { text, applied: [], etag: null };
    const key = crypto.createHash('sha1').update(text).digest('hex');
    const hit = cache.get(file);
    if (hit && hit.key === key) return hit.result;
    const bad = list.filter((p) => count(text, p.find) !== 1);
    let result;
    if (bad.length) {
      if (!warned.has(file + key)) {
        warned.add(file + key);
        warn(
          `[client-patches] ${file}: ${bad.map((p) => `${p.id} (khớp ${count(text, p.find)} lần, cần đúng 1)`).join(', ')}` +
            ' — phục vụ file gốc không vá. Bản client khác build 7c1bebf98598? Cập nhật server/src/client-patches.cjs.',
        );
      }
      result = { text, applied: [], etag: null };
    } else {
      let out = text;
      for (const p of list) out = out.replace(p.find, () => p.replace);
      const etag = '"vlcm-' + crypto.createHash('sha1').update(out).digest('hex').slice(0, 20) + '"';
      result = { text: out, applied: list.map((p) => p.id), etag };
    }
    cache.set(file, { key, result });
    return result;
  }
  return { apply, enabled, files: [...byFile.keys()] };
}

module.exports = { createPatcher, PATCHES, count };

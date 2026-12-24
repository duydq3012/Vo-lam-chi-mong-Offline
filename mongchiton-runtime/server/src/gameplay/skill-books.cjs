// Skill books (item kind 5): double-clicking one learns the skill it names, at level 1.
// Client: the skill panel's learn button only calls items.store.use(slot, 1) on the book
// (main.js learnSkill, ~17276; chunk-MIFB5LOX ~406, chunk-36AYNLEF aH ~1504), so the server decides.
// The panel lists the three requirements this module checks: 需要等级 needLevel, 需要秘籍 the book itself,
// 需要帮贡 bangGong (guild contribution, skills of tab 4 only; checked, not spent). The book -> skill
// mapping is the `book` column of server/data/skills.json (the S202 skill table); never invented.
// Đan Điền skills (tab 9) are learned in their own panel with the Võ Học Đơn (dantian.cjs), not here.
const skills = require('../../data/skills.json');

const byBook = new Map(skills.filter(s => s.book).map(s => [s.book, s]));
const DANTIAN_TAB = 9;

const TEXT = Object.freeze({
  dantian: 'Võ học Đan Điền được học trong bảng Đan Điền.',
  party: 'Bí kíp này không thuộc môn phái của bạn.',
  known: 'Bạn đã học võ công này rồi.',
  level: level => `Cần đạt cấp ${level} mới học được võ công này.`,
  gong: gong => `Cần ${gong} điểm bang cống để học võ công này.`,
  learned: name => `Đã học được ${name}.`,
});

// The skill a book teaches, or undefined when the book has no row in the skill table.
const skillOf = id => byBook.get(id);

// Returns null when the role may learn, otherwise the Vietnamese refusal text.
function refusal(r, skill, gong) {
  if (skill.tab === DANTIAN_TAB) return TEXT.dantian;
  if (skill.party && skill.party !== r.party) return TEXT.party;
  if (r.known?.[skill.id]) return TEXT.known;
  if ((r.level || 1) < skill.needLevel) return TEXT.level(skill.needLevel);
  if (skill.bangGong > 0 && gong < skill.bangGong) return TEXT.gong(skill.bangGong);
  return null;
}

// Handles a bag double-click. Returns false when `item` is not a book with a skill row so the caller
// keeps its own handling. `learn(ws, skillId)` grants the skill and refreshes the client; `gong(role)`
// is the role's guild contribution; `consumed()` runs once the book has been spent.
function use(ws, item, { notice, learn, gong = () => 0, consumed = () => {} }) {
  const skill = skillOf(item.id);
  if (!skill) return false;
  const why = refusal(ws.role, skill, gong(ws.role));
  if (why) { notice(why); return true; }
  item.count--;
  learn(ws, skill.id);
  consumed();
  notice(TEXT.learned(skill.name));
  return true;
}

module.exports = { use, skillOf, refusal, TEXT };

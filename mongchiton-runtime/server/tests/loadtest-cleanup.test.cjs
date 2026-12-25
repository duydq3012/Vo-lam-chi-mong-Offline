const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run, parseArgs } = require('../scripts/loadtest-cleanup.cjs');

const member = (id, rank, at) => ({ id, rank, at });
const state = () => ({
  next: 100010,
  accounts: { lt001: { name: 'lt001' }, lt002: { name: 'lt002' }, lt003: { name: 'lt003' }, player: { name: 'player' } },
  roles: [
    { id: 1, name: 'lt001', account: 'lt001', level: 9, guildData: { name: 'Mixed', applies: [], members: [member(1, 1, 1), member(4, 0, 2), member(5, 2, 3)] } },
    { id: 2, name: 'lt002', account: 'lt002', level: 2, guildData: { name: 'Bots', applies: [], members: [member(2, 1, 1), member(3, 0, 2)] } },
    { id: 3, name: 'lt003', account: 'lt003', level: 2 },
    {
      id: 4, name: 'An', account: 'player', level: 30,
      friends: [1, 5, 2], blacklist: [3], pkPursue: [2, 5], pkEnemies: { 1: 2, 5: 1 }, cishaTarget: 3, soloPartner: 2,
      mentor: { master: 1, disciples: [{ id: 2 }, { id: 5 }] },
      wedding: { spouse: 3, spouseName: 'lt003', jade: 7, whispers: [{ id: 1 }] },
      mail: { next: 2, list: [{ id: 1, from: 'lt001' }] },
    },
    { id: 5, name: 'Binh', account: 'player', level: 20 },
  ],
});

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mct-cleanup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  fs.writeFileSync(file, JSON.stringify(state()));
  return { dir, file };
}
const quiet = () => {};

test('arguments: removing needs an explicit prefix and --yes', () => {
  assert.deepEqual(parseArgs([]), { prefix: 'lt', yes: false, state: null });
  assert.equal(parseArgs(['--prefix=bot', '--yes']).prefix, 'bot');
  for (const bad of [['--yes'], ['--prefix'], ['--prefix', '--yes'], ['--prefix', 'l'], ['--prefix', '.*'], ['--force']])
    assert.throws(() => parseArgs(bad), bad.join(' '));
});

test('dry run lists the matches and leaves the file untouched', (t) => {
  const { dir, file } = setup(t);
  const before = fs.readFileSync(file, 'utf8');
  const out = [];
  const result = run([], { STATE_FILE: file }, (line) => out.push(line));
  assert.equal(result.applied, false);
  assert.deepEqual(result.accounts, ['lt001', 'lt002', 'lt003']);
  assert.equal(result.roles.length, 3);
  assert.ok(out.some((l) => l.includes('account lt002')));
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(fs.readdirSync(dir), ['state.json']);
});

test('--yes backs up, removes accounts and roles, and repairs references', (t) => {
  const { dir, file } = setup(t);
  const before = fs.readFileSync(file, 'utf8');
  const result = run(['--prefix', 'lt', '--yes', '--state', file], {}, quiet);
  assert.equal(result.applied, true);
  assert.equal(fs.readFileSync(result.backup, 'utf8'), before);
  assert.equal(fs.readdirSync(dir).length, 2);
  const db = JSON.parse(fs.readFileSync(file));
  assert.equal(db.next, 100010);
  assert.deepEqual(Object.keys(db.accounts), ['player']);
  assert.deepEqual(db.roles.map((r) => r.id), [4, 5]);
  const [an, binh] = db.roles;
  assert.deepEqual(an.friends, [5]);
  assert.deepEqual(an.blacklist, []);
  assert.deepEqual(an.pkPursue, [5]);
  assert.deepEqual(an.pkEnemies, { 5: 1 });
  assert.equal(an.cishaTarget, undefined);
  assert.equal(an.soloPartner, undefined);
  assert.deepEqual(an.mentor, { master: 0, disciples: [{ id: 5 }] });
  assert.equal(an.wedding.spouse, 0);
  assert.deepEqual(an.wedding.whispers, []);
  assert.equal(an.mail.list.length, 1);
  // The bot-led guild passes to its highest ranking remaining member; the all-bot guild is gone.
  assert.equal(binh.guildData.name, 'Mixed');
  assert.deepEqual(binh.guildData.members.map((m) => [m.id, m.rank]), [[4, 0], [5, 1]]);
  assert.equal(an.guildData, undefined);
  assert.deepEqual(result.disbanded, ['Bots']);
});

test('warns about names that are not prefix + digits and refuses MySQL', (t) => {
  const { file } = setup(t);
  const db = state();
  db.accounts.ltuan = { name: 'ltuan' };
  fs.writeFileSync(file, JSON.stringify(db));
  const out = [];
  run([], { STATE_FILE: file }, (line) => out.push(line));
  assert.ok(out.some((l) => l.startsWith('WARNING') && l.includes('ltuan')));
  assert.throws(() => run([], { STATE_FILE: file, MYSQL_URL: 'mysql://x' }, quiet), /MySQL/);
});

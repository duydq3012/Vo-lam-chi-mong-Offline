const { test } = require('node:test'), assert = require('node:assert/strict');
const { Writer } = require('../src/network/codec.cjs');

// Two online players and one saved character that is not logged in.
function setup() {
  const out = [];
  const make = (id, name) => ({ ready: true, role: { id, name, level: 30, party: 1, scene: 20002, x: 50, y: 50 } });
  const A = make(100001, 'Anh'), B = make(100002, 'Bình'), C = make(100003, 'Chi');
  const offline = { id: 100009, name: 'Vắng', level: 30 };
  const clients = new Set([A, B, C]);
  const social = require('../src/gameplay/social.cjs')({
    send: (ws, id, fn) => { const w = new Writer(); fn(w); out.push({ to: ws.role.name, id, b: w.bytes() }); },
    clients, roles: () => [A.role, B.role, C.role, offline], save() {}, scenes: new Map(), stats: () => ({ hp: 1, mp: 1 }),
  });
  const notices = (name) => out.filter((p) => p.to === name && p.id === 112).map((p) => p.b.toString('utf8', 3));
  const invite = (from, id) => social.handle(from, 421, new Writer().u8(0).i32(id).bytes());
  const accept = (ws, from) => social.handle(ws, 422, new Writer().u8(1).i32(from).bytes());
  return { A, B, C, out, notices, invite, accept, social };
}

test('a team invite says why it was not sent instead of doing nothing', () => {
  const { A, B, C, notices, invite, accept } = setup();
  invite(A, 100009);
  assert.match(notices('Anh').at(-1), /không trực tuyến/);
  invite(A, 100002);
  assert.match(notices('Anh').at(-1), /Đã gửi lời mời tổ đội tới Bình/);
  accept(B, 100001);
  invite(A, 100002);
  assert.match(notices('Anh').at(-1), /đã ở trong đội của bạn/);
  invite(B, 100003);
  assert.match(notices('Bình').at(-1), /Chỉ đội trưởng/);
  invite(C, 100001);
  assert.match(notices('Chi').at(-1), /Anh đã có tổ đội/);
});

test('an accepted invite puts both players in one team', () => {
  const { A, B, out, invite, accept } = setup();
  invite(A, 100002);
  assert.ok(out.some((p) => p.to === 'Bình' && p.id === 437), 'the invited player gets the S437 invite');
  accept(B, 100001);
  const last = out.filter((p) => p.to === 'Bình' && p.id === 435).at(-1);
  assert.ok(last, 'the new member gets the team sheet');
});

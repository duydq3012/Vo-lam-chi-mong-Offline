const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Sessions } = require('../src/session/sessions.cjs');

test('touch slides a live session forward and refuses a missing or expired one', () => {
  const s = new Sessions(1000);
  s.set('tok', 'acc');
  const first = s.expiresAt('tok');
  const now = Date.now;
  try {
    Date.now = () => now() + 800;          // 80% of the TTL has passed
    const renewed = s.touch('tok');
    assert.ok(renewed > first, 'expiry moves forward');
    Date.now = () => now() + 1500;         // past the ORIGINAL expiry, still inside the renewed one
    assert.equal(s.get('tok'), 'acc');
    assert.equal(s.touch('nope'), 0);
    Date.now = () => now() + 5000;         // past the renewed expiry
    assert.equal(s.touch('tok'), 0);
  } finally { Date.now = now; }
});

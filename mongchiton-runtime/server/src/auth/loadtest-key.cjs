// Load-test key: a request carrying header X-Loadtest-Key equal to env LOADTEST_KEY skips the login,
// registration and ticket rate limits. Unset (or shorter than 16 characters) = the feature is off.
// The key is a secret: never log it or the request headers.
const crypto = require('node:crypto');

const MIN_LENGTH = 16;
const digest = (value) => crypto.createHash('sha256').update(value).digest();

// Returns (headerValue) => boolean. Digests are compared so the time taken does not depend on the input.
function createLoadtestCheck(key, warn = console.warn) {
  if (!key) return () => false;
  if (key.length < MIN_LENGTH) {
    warn(`LOADTEST_KEY ngắn hơn ${MIN_LENGTH} ký tự: bỏ qua`);
    return () => false;
  }
  const expected = digest(key);
  return (value) => typeof value === 'string' && crypto.timingSafeEqual(digest(value), expected);
}

module.exports = { createLoadtestCheck, MIN_LENGTH };

// In-memory token store (sessions, portal sessions, remember tokens, tickets).
class Sessions {
  // evictOldest: at capacity the oldest entry gives way instead of the call failing (single-use tickets).
  constructor(ttl = 3600000, limit = 10000, { tokenLength = null, evictOldest = false } = {}) { this.ttl = ttl; this.limit = limit; this.tokenLength = tokenLength; this.evictOldest = evictOldest; this.entries = new Map(); }
  set(token, account) {
    const now = Date.now();
    for (const [key, value] of this.entries) if (value.expires <= now) this.entries.delete(key);
    if (this.evictOldest) for (const key of this.entries.keys()) { if (this.entries.size < this.limit) break; this.entries.delete(key); }
    if (this.entries.size >= this.limit) throw Error('Session capacity');
    this.entries.set(token, { account, expires: now + this.ttl });
  }
  expiresAt(token) { return this.entries.get(token)?.expires || 0; }
  // Sliding renewal for a token still in use (a connected game socket): new expiry, or 0 when the
  // token is gone or already expired (logged out / revoked), which callers treat as "kick".
  touch(token) {
    const value = this.entries.get(token), now = Date.now();
    if (!value || value.expires <= now) return 0;
    value.expires = now + this.ttl;
    return value.expires;
  }
  get(token) {
    if (typeof token !== 'string' || (this.tokenLength && token.length !== this.tokenLength)) return;
    const value = this.entries.get(token);
    if (!value) return;
    if (value.expires <= Date.now()) { this.entries.delete(token); return; }
    return value.account;
  }
  delete(token) { this.entries.delete(token); }
  // Single-use read (tickets).
  take(token) { const account = this.get(token); this.delete(token); return account; }
}
module.exports = { Sessions };

const { createClient } = require('redis');
const crypto = require('node:crypto');
class RedisSessions {
  constructor(client, ttl, prefix, { tokenLength = 48, owner = true } = {}) { this.client=client; this.ttl=ttl; this.prefix=prefix; this.tokenLength=tokenLength; this.owner=owner; }
  static async connect(url, ttl, prefix='mct:session:') {
    const client=createClient({url,disableOfflineQueue:true,socket:{connectTimeout:3000,reconnectStrategy:retries=>Math.min(2000,100*(retries+1))}});
    client.on('error',()=>console.error('redis session unavailable'));
    const timer=setTimeout(()=>client.destroy(),5000);timer.unref();
    try {await client.connect();return new RedisSessions(client,ttl,prefix);} catch {throw Error('Redis startup failed');} finally {clearTimeout(timer);}
  }
  // Another token namespace on the same connection; closing it leaves the connection open.
  scope(prefix, ttl, tokenLength) { return new RedisSessions(this.client, ttl, prefix, { tokenLength, owner: false }); }
  key(token) { return this.prefix+crypto.createHash('sha256').update(token).digest('hex'); }
  valid(token) { return typeof token==='string' && token.length===this.tokenLength; }
  async set(token, account) { await this.client.set(this.key(token),account,{PX:this.ttl}); }
  async get(token) { if(!this.valid(token))return; return (await this.client.get(this.key(token))) ?? undefined; }
  async expiresAt(token) { return Date.now() + Math.max(0, await this.client.pTTL(this.key(token))); }
  // Sliding renewal (see session/sessions.cjs touch): new expiry, or 0 when the key no longer exists.
  async touch(token) { if(!this.valid(token))return 0; return (await this.client.pExpire(this.key(token),this.ttl)) ? Date.now()+this.ttl : 0; }
  async delete(token) { if(this.valid(token)) await this.client.del(this.key(token)); }
  async take(token) {
    if(!this.valid(token))return;
    const [value]=await this.client.multi().get(this.key(token)).del(this.key(token)).exec();
    return value ?? undefined;
  }
  async close() { if(this.owner) this.client.destroy(); }
}
module.exports={RedisSessions};

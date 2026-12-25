// One bot: its connection, the behaviour a real client has on its own (scene ready, ping answers,
// heartbeat, reconnect material) and the reactions any player would have (revive, answering invites,
// going through a trade). Scenarios drive it through actions.
'use strict';
const { WebSocket } = require('ws');
const { frame, frames } = require('./codec.cjs');
const { S, out, parse } = require('./protocol.cjs');
const { authenticate } = require('./auth.cjs');
const { createModel } = require('./model.cjs');

const HEARTBEAT_MS = 20000; // the client's C40301 interval
const WS_PING_MS = 30000;

class Interrupted extends Error {
  constructor() { super('interrupted'); this.name = 'Interrupted'; }
}

class Bot {
  constructor({ account, config, data, recorder, rng, coordinator }) {
    Object.assign(this, { account, config, data, recorder, rng, coordinator });
    this.model = createModel();
    this.ws = null;
    this.ready = false;
    this.stopping = false;
    this.leaving = false; // live mode: the play session is over
    this.abort = new AbortController();
    this.waiters = new Set();
    this.timers = new Set();
    this.token = null;
    this.role = null;
    this.sceneEpoch = 0;   // changes on every scene entry
    this.moveEpoch = 0;    // changes when the server moves the bot itself
    this.lastNotice = { at: 0, text: '' };
    this.kicked = null;
    this.trade = null;
    this.meeting = null;
    this.startLevel = 0;
    this.scenario = '';
  }

  get online() { return this.ws?.readyState === WebSocket.OPEN && !this.abort.signal.aborted; }
  get me() { return this.model.me; }

  log(type, fields) { this.recorder.log(this.account, type, fields); }
  result(action, ok, detail) { this.recorder.action(this.account, action, ok, detail); return ok; }
  progress(key, n) { this.recorder.progress(this.account, key, n); }
  step(scenario, step) { this.log('step', { scenario, step, scene: this.me.scene, x: this.me.x, y: this.me.y, level: this.me.level }); }

  // Abortable by disconnect and by stop, so a scenario never acts on a dead connection.
  sleep(ms) {
    const { signal } = this.abort;
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(new Interrupted());
      const stop = () => { clearTimeout(timer); reject(new Interrupted()); };
      const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
      signal.addEventListener('abort', stop, { once: true });
    });
  }
  // A human pause: log-normal around `median` ms, scaled by --pace.
  think(median = 900, sigma = 0.5) { return this.sleep(this.rng.logNormal(median, sigma) * this.config.pace); }

  later(ms, fn) {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (!this.online) return;
      Promise.resolve().then(fn).catch((error) => {
        if (error.name !== 'Interrupted') this.recorder.error(this.account, 'bot', error.stack || error.message);
      });
    }, ms);
    this.timers.add(timer);
  }

  send(packet) {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    const data = frame(packet.id, packet.body);
    this.ws.send(data);
    this.recorder.packet(this.account, 'out', packet.id, data.length, packet.info);
    return true;
  }

  // Resolves with the first packet for which `match(id, decoded)` is truthy, or null on timeout.
  wait(match, timeout = 8000) {
    const { signal } = this.abort;
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(new Interrupted());
      const waiter = { match };
      const done = (fn, value) => {
        clearTimeout(timer);
        this.waiters.delete(waiter);
        signal.removeEventListener('abort', stop);
        fn(value);
      };
      const stop = () => done(reject, new Interrupted());
      const timer = setTimeout(() => done(resolve, null), timeout);
      waiter.resolve = (value) => done(resolve, value);
      signal.addEventListener('abort', stop, { once: true });
      this.waiters.add(waiter);
    });
  }

  // Sends and waits for the answer: records the latency under `action` and the success or failure.
  // `match` returns true for success, a string for a refusal reason, falsy to keep waiting.
  async request(action, packet, match, timeout = 8000) {
    let reason = null;
    const t0 = performance.now();
    const answer = this.wait((id, p) => {
      const verdict = match(id, p);
      if (typeof verdict === 'string') reason = verdict;
      return !!verdict;
    }, timeout);
    if (!this.send(packet)) { answer.catch(() => {}); throw new Interrupted(); }
    const got = await answer;
    const ms = Math.round(performance.now() - t0);
    if (got && !reason) {
      this.recorder.latency(action, ms);
      this.result(action, true, { ms });
      return got;
    }
    if (!got) reason = this.lastNotice.at >= Date.now() - timeout ? 'no answer: ' + this.lastNotice.text : 'timeout';
    this.result(action, false, { ms, reason });
    return null;
  }

  async connect() {
    this.abort = new AbortController();
    if (this.stopping) throw new Interrupted();
    this.model.reset();
    this.ready = false;
    this.kicked = null;
    this.trade = null;
    this.meeting = null;
    const t0 = performance.now();
    // The token is kept for reconnects, as the client does; a refused one is dropped in receive().
    const fresh = !this.token;
    if (fresh) {
      const auth = await authenticate({ config: this.config, account: this.account, rng: this.rng, recorder: this.recorder });
      this.token = auth.token;
      this.role = auth.role;
      if (auth.created) this.progress('characters');
    }
    if (this.stopping || this.leaving) throw new Interrupted();
    await this.open();
    if (this.stopping || this.leaving) { this.drop(); throw new Interrupted(); }
    const entered = this.wait((id) => id === S.enterScene, 20000);
    const th = performance.now();
    this.send(out.hello(this.token, this.role.id));
    if (!(await entered)) {
      this.result('login', false, { reason: 'no scene after hello' });
      this.drop();
      return false;
    }
    this.recorder.latency('login.helloToScene', performance.now() - th);
    if (!(await this.wait(() => this.ready, 20000))) {
      this.result('login', false, { reason: 'scene not ready' });
      this.drop();
      return false;
    }
    const total = performance.now() - t0;
    if (fresh) this.recorder.latency('login.total', total);
    this.result('login', true, { ms: Math.round(total), fresh });
    this.progress('sessions');
    this.startLevel ||= this.me.level;
    this.send(out.acceptable());
    return true;
  }

  async open() {
    const url = this.config.base.replace(/^http/, 'ws') + '/ws';
    const headers = this.config.loadtestKey ? { 'x-loadtest-key': this.config.loadtestKey } : {};
    const t0 = performance.now();
    const ws = new WebSocket(url, { headers, handshakeTimeout: 20000, perMessageDeflate: false });
    this.ws = ws;
    const controller = this.abort;
    ws.on('message', (data) => this.receive(ws, data));
    ws.on('pong', (sent) => {
      if (sent.length === 8) this.recorder.latency('net.wsPing', performance.now() - sent.readDoubleBE());
    });
    ws.on('close', (code, reason) => {
      if (this.ws !== ws) return;
      this.clearTimers();
      this.ready = false;
      this.coordinator.leave(this);
      this.recorder.disconnect(this.account, code, String(reason), ws.expected === true);
      controller.abort();
    });
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      // An error before open rejects the connect; later ones are followed by 'close'.
      ws.on('error', (error) => {
        this.recorder.error(this.account, 'ws', error.code || error.message);
        reject(error);
      });
    });
    this.recorder.latency('login.wsOpen', performance.now() - t0);
    const every = (ms, fn) => this.timers.add(setInterval(fn, ms));
    every(HEARTBEAT_MS, () => this.send(out.heartbeat()));
    every(WS_PING_MS, () => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const stamp = Buffer.alloc(8);
      stamp.writeDoubleBE(performance.now());
      ws.ping(stamp);
    });
  }

  clearTimers() {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }

  receive(ws, data) {
    if (this.ws !== ws) return;
    let batch;
    try { batch = frames(data); }
    catch (error) { this.recorder.error(this.account, 'decode', error.message); return; }
    for (const { id, size, body } of batch) {
      let p = null;
      try { p = parse(id, body); }
      catch (error) { this.recorder.error(this.account, 'decode', `packet ${id}: ${error.message}`); continue; }
      // A fault here runs inside a socket event: it must cost this packet, not the process.
      try {
        this.recorder.packet(this.account, 'in', id, size, loggable(id, p));
        this.model.apply(id, p);
        if (p) this.react(id, p);
        for (const waiter of [...this.waiters]) if (waiter.match(id, p)) waiter.resolve({ id, ...p });
      } catch (error) {
        this.recorder.error(this.account, 'bot', `packet ${id}: ${error.stack || error.message}`);
      }
    }
  }

  react(id, p) {
    const me = this.me;
    if (id === S.enterScene) {
      this.ready = false;
      this.sceneEpoch++;
      // Map loading time before the client reports the scene ready.
      this.later(this.rng.int(300, 1200), () => this.sceneReady(p.scene));
    } else if (id === S.entityPos || id === S.knockback) {
      if (p.id === me.id) this.moveEpoch++;
    } else if (id === S.entityWalk) {
      this.coordinator.observed(p);
    } else if (id === S.entityDead) {
      if (p.killer === me.id && p.id !== me.id) this.progress('kills');
    } else if (id === S.selfAttr) {
      if (this.startLevel && p.level > this.lastLevel) {
        this.progress('levels', p.level - this.lastLevel);
        if (this.config.live) require('./chat.cjs').react(this, 'levelup');
      }
      this.lastLevel = p.level;
    } else if (id === S.chat) {
      // Only other bots are ever answered.
      if (this.config.live && p.from !== me.id && this.coordinator.has(p.from)) require('./chat.cjs').react(this, 'reply');
    } else if (id === S.stallSold) {
      require('./stall.cjs').sold(this, p);
    } else if (id === S.notice) {
      this.lastNotice = { at: Date.now(), text: p.text };
    } else if (id === S.ping) {
      this.send(out.pong(p.time));
    } else if (id === S.kick) {
      this.kicked = p.reason;
      // The session is no longer good: the next connect logs in again.
      this.token = null;
      this.log('kick', { reason: p.reason });
    } else if (id === S.death) {
      this.progress('deaths');
      this.deaths = (this.deaths || 0) + 1;
      this.moveEpoch++;
      this.later(this.rng.logNormal(3000, 0.4) * this.config.pace, () => this.revive(p.free));
    } else if (id === S.friendRequest) {
      // Real players share the server: bots only accept what another bot of this run asks for.
      this.later(this.rng.logNormal(2500) * this.config.pace, () => {
        const accept = this.coordinator.has(p.from);
        this.send(out.friendAnswer(p.from, accept));
        this.result('friend.accept', true, { accept });
      });
    } else if (id === S.teamInvite) {
      this.later(this.rng.logNormal(2500) * this.config.pace, () => {
        const accept = this.coordinator.has(p.from) && (this.model.team.members.length < 2 || p.type === 3);
        this.send(p.type === 3 ? out.teamApplyAnswer(accept, p.from) : out.teamAnswer(accept, p.from));
        this.result('team.answer', true, { accept });
      });
    } else if (id === S.tradeInvite) {
      this.later(this.rng.logNormal(2000) * this.config.pace, () => {
        this.send(out.tradeAnswer(this.coordinator.has(p.from) && !this.trade && !me.dead, p.from));
      });
    } else if (id === S.tradeOpen) {
      this.trade = { peer: p.peer, peerLocked: false };
      require('./social.cjs').carryOutTrade(this).catch((error) => {
        if (error.name !== 'Interrupted') this.recorder.error(this.account, 'bot', error.stack || error.message);
      });
    } else if (id === S.tradeLock) {
      if (this.trade && p.id === this.trade.peer) this.trade.peerLocked = true;
    } else if (id === S.tradeResult) {
      if (this.trade) {
        this.trade = null;
        this.meeting = null;
        this.result('trade.complete', p.ok, p.ok ? {} : { reason: p.text });
        if (p.ok) this.progress('trades');
      }
    }
  }

  async sceneReady(scene) {
    if (this.me.scene !== scene) return;
    const epoch = this.sceneEpoch;
    const t0 = performance.now();
    const settled = this.wait((id, p) => id === S.look && p.id === this.me.id, 15000);
    const aoi = this.wait((id) => id === S.entityEnter, 10000);
    this.send(out.ready(scene));
    aoi.then((got) => { if (got) this.recorder.latency('login.firstAoi', performance.now() - t0); }, () => {});
    const answered = await settled;
    if (epoch !== this.sceneEpoch) return;
    if (!answered) { this.recorder.error(this.account, 'scene', `scene ${scene} never became ready`); return; }
    this.recorder.latency('login.sceneReady', performance.now() - t0);
    this.ready = true;
    this.lastLevel = this.me.level;
    this.coordinator.join(this);
    // connect() waits on `ready`, which only changes here.
    for (const waiter of [...this.waiters]) if (waiter.match(0, null)) waiter.resolve({ id: 0 });
  }

  async revive(free) {
    if (!this.me.dead) return;
    const got = await this.request('revive', out.revive(free ? 0 : 1), (id, p) => id === S.revive && p.id === this.me.id);
    if (!got) this.me.dead = false; // the server's own 30 s town revive still applies
  }

  // Leaves the way the client's "log out" button does, then closes.
  async logout() {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.expected = true;
    if (!this.abort.signal.aborted) {
      try { await this.request('logout', out.leave(2), (id) => id === S.leaveGame, 5000); }
      catch (error) { if (error.name !== 'Interrupted') throw error; }
    } else this.send(out.leave(2));
    if (ws.readyState === WebSocket.CLOSED) { this.token = null; return; }
    const closed = new Promise((resolve) => ws.once('close', resolve));
    ws.close(1000);
    const timer = setTimeout(() => ws.terminate(), 3000);
    await closed;
    clearTimeout(timer);
    // The next login goes through the whole flow again, as after a real logout.
    this.token = null;
  }

  drop() {
    this.token = null;
    if (this.ws) { this.ws.expected = true; this.ws.terminate(); }
    this.abort.abort();
    this.clearTimers();
  }

  stop() {
    this.stopping = true;
    this.abort.abort();
  }
}

// Large payloads are summarised in the log.
function loggable(id, p) {
  if (!p) return undefined;
  if (id === S.shopList) return { npc: p.npc, goods: p.goods.length };
  if (id === S.taskUpdate) return { task: p.task, state: p.state, counts: p.counts };
  return p;
}

module.exports = { Bot, Interrupted };

const { test } = require("node:test"),
  assert = require("node:assert/strict"),
  { spawn } = require("node:child_process"),
  fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path"),
  { once } = require("node:events"),
  { WebSocket } = require("ws");
// S114 Kick body: str reason (u16 length + utf8).
const kickText = b => b.toString("utf8", 8, 8 + b.readUInt16BE(6));
test("original client HTTP and binary login, movement persistence, invalid session", async () => {
  let dir = fs.mkdtempSync(path.join(os.tmpdir(), "mct-test-")),
    port = 32179;
  let child = spawn(process.execPath, ["server/index.cjs"], {
    env: {
      ...process.env,OPEN_LOGIN:"1",MYSQL_URL:"",REDIS_URL:"",TRAINING_DUMMY:"1",
      PORT: String(port),
      SAVE_INTERVAL_MS: "10",
      STATE_FILE: path.join(dir, "state.json"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let ws;
  try {
    await once(child.stdout, "data");
    const api = async (route, body) =>
      (
        await fetch("http://127.0.0.1:" + port + route, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        })
      ).json();
    let login = await api("/api/login", { account: "test" });
    assert.ok(login.token);
    let channel = await api("/api/channel/select", {
      token: login.token,
      channel: 1000,
    });
    assert.equal(channel.channel.id, 1000);
    let { role } = await api("/api/role/create", {
      token: login.token,
      name: "Test",
      party: 1,
      head: 10,
    });
    ws = new WebSocket("ws://127.0.0.1:" + port + "/ws");
    await once(ws, "open");
    const frame = (id, b) => {
      let h = Buffer.alloc(6);
      h.writeUInt16BE(b.length + 6);
      h.writeInt32BE(id, 2);
      return Buffer.concat([h, b]);
    };
    let token = Buffer.from(login.token),
      hello = Buffer.alloc(4 + token.length + 4 + 4);
    hello.writeUInt16BE(3);
    hello.writeUInt16BE(token.length, 2);
    token.copy(hello, 4);
    hello.writeInt32BE(role.id, 4 + token.length);
    let messages = [];
    ws.on("message", (b) => messages.push(b));
    // Bounded polls instead of fixed sleeps: under a loaded full-suite run the server can answer, or
    // checkpoint state.json, well after 40 ms. The server handles one socket's packets in order, so a
    // poll that sees a reply also proves every earlier packet was handled.
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const readState = () => JSON.parse(fs.readFileSync(path.join(dir, "state.json")));
    const until = async (ok, tries = 300) => {
      for (let i = 0; i < tries && !ok(); i++) await sleep(10);
    };
    const sent = (id, match = () => true) => messages.some((b) => b.readInt32BE(2) === id && match(b));
    ws.send(frame(1, hello));
    await once(ws, "message");
    for(let i=0;i < 300&&!messages.some(b=>b.readInt32BE(2)===102);i++)await new Promise(r=>setTimeout(r,10));
    assert.deepEqual(
      messages.map((b) => b.readInt32BE(2)),
      [101, 113, 380, 1210, 210, 1400, 211, 1212, 1404, 595, 598, 240, 1660, 1441, 241, 241, 850, 102],
    );
    const health = await (await fetch("http://127.0.0.1:" + port + "/healthz")).json();
    assert.equal(health.ok, true);
    assert.ok(health.packetsOut > 0);
    const unauthorized = await fetch("http://127.0.0.1:" + port + "/api/role/create", {
      method: "POST", headers: {"content-type":"application/json"}, body: JSON.stringify({name:"intruder"})
    });
    assert.equal(unauthorized.status, 401);
    ws.send(frame(2, Buffer.from([0, 0, 78, 33])));
    await new Promise(r => setTimeout(r, 40));
    const destination = Buffer.alloc(4);
    destination.writeInt32BE(20160);
    ws.send(frame(2040, destination));
    for (let i = 0; i < 300 && !messages.some(b => b.readInt32BE(2) === 2060); i++)
      await new Promise(r => setTimeout(r, 10));
    const portal = messages.find(b => b.readInt32BE(2) === 2060);
    assert.ok(portal, "world map click must open the original travel panel");
    assert.equal(portal.readInt32BE(6), 20160);
    assert.equal(portal.readInt32BE(10), 1);
    assert.equal(portal[14], 0, "instant travel available for the quoted fee");
    let walk = Buffer.from([0, 85, 0, 92, 2, 0x33, 0]);
    ws.send(frame(10061, walk));
    await new Promise((r) => setTimeout(r, 40));
    let state = JSON.parse(fs.readFileSync(path.join(dir, "state.json")));
    // Under a loaded full-suite run the checkpoint can land a little later than 40 ms.
    for (let i = 0; i < 150 && state.roles[0].x !== 87; i++) {
      await new Promise((r) => setTimeout(r, 20));
      state = JSON.parse(fs.readFileSync(path.join(dir, "state.json")));
    }
    assert.equal(state.roles[0].x, 87);
    assert.equal(state.roles[0].y, 92);
    // Character sheet and skills must exist before the user presses C/V.
    assert.ok(
      messages.find((b) => b.readInt32BE(2) === 210).readUInt16BE(6) > 0,
    );
    let allocation = Buffer.alloc(16);
    allocation.writeInt32BE(3);
    ws.send(frame(371, allocation));
    await until(() => (state = readState()).roles[0].points[0] === 3);
    assert.deepEqual(state.roles[0].points, [3, 0, 0, 0]);
    assert.equal(state.roles[0].free, 7);
    allocation.writeInt32BE(-1);
    ws.send(frame(371, allocation));
    await new Promise((r) => setTimeout(r, 40));
    state = JSON.parse(fs.readFileSync(path.join(dir, "state.json")));
    assert.equal(state.roles[0].free, 7);
    const slot = Buffer.alloc(5);
    slot.writeInt32BE(51011);
    slot[4] = 4;
    ws.send(frame(201, slot));
    ws.send(frame(2, Buffer.from([0, 0, 78, 33])));
    await until(() => sent(103));
    assert.ok(sent(103));
    const walkToTarget = Buffer.from([0, 87, 0, 92, 3, 0x33, 0x40, 0]);
    ws.send(frame(10061, walkToTarget));
    await new Promise((r) => setTimeout(r, 40));
    const cast = Buffer.alloc(8);
    cast.writeInt32BE(51011);
    cast.writeUInt32BE(500001, 4);
    ws.send(frame(200, cast));
    const lostHp = (b) => b.readInt32BE(10) < 2_000_000_000 && b.readInt32BE(14) === 2_000_000_000;
    await until(() => sent(214) && sent(110, lostHp));
    assert.ok(sent(214), "cast animation");
    assert.ok(sent(110, lostHp), "target lost HP");
    await until(() => (state = readState()).roles[0].known["51011"]?.slot === 4);
    assert.equal(state.roles[0].known["51011"].slot, 4);
    const walletBefore = state.roles[0].wallet.gold;
    destination.writeInt32BE(20029);                  // level 0: no entry level to meet
    ws.send(frame(2041, destination));
    for (let i = 0; i < 100; i++) {
      await new Promise(r => setTimeout(r, 10));
      state = JSON.parse(fs.readFileSync(path.join(dir, "state.json")));
      if (state.roles[0].scene === 20029) break;
    }
    assert.equal(state.roles[0].scene, 20029);
    assert.equal(state.roles[0].wallet.gold, walletBefore - 1);
    // Repeated requests during scene loading must never charge twice.
    ws.send(frame(2041, destination));
    await new Promise(r => setTimeout(r, 40));
    state = JSON.parse(fs.readFileSync(path.join(dir, "state.json")));
    assert.equal(state.roles[0].wallet.gold, walletBefore - 1);
    // The client's fallback attack (C6 u32 target + u16 0) is a valid packet: the socket stays open.
    ws.send(frame(2, Buffer.from([0, 0, 78, 61])));                 // scene 20029 ready, so C6 is handled
    await new Promise(r => setTimeout(r, 40));
    const fallback = Buffer.alloc(6);
    fallback.writeUInt32BE(500001);
    ws.send(frame(6, fallback));
    ws.send(frame(2040, destination));
    const quotes = messages.filter(b => b.readInt32BE(2) === 2060).length;
    for (let i = 0; i < 300 && messages.filter(b => b.readInt32BE(2) === 2060).length === quotes; i++)
      await new Promise(r => setTimeout(r, 10));
    assert.equal(ws.readyState, WebSocket.OPEN, "6-byte C6 does not drop the connection");
    // A second login of the same role takes over: the old socket is told why (S114 with the client's
    // own text, so it does not auto-reconnect) and closed; the new one gets the normal login.
    const second = new WebSocket("ws://127.0.0.1:" + port + "/ws");
    await once(second, "open");
    const secondMessages = [];
    second.on("message", b => secondMessages.push(b));
    const oldClosed = once(ws, "close");
    second.send(frame(1, hello));
    const [oldCode] = await oldClosed;
    assert.equal(oldCode, 1008);
    const kicked = messages.filter(b => b.readInt32BE(2) === 114);
    assert.deepEqual(kicked.map(kickText), ["Bạn đăng nhập ở nơi khác, bị ngắt kết nối với server."]);
    for (let i = 0; i < 300 && !secondMessages.some(b => b.readInt32BE(2) === 102); i++) await new Promise(r => setTimeout(r, 10));
    assert.equal(secondMessages[0].readInt32BE(2), 101);
    assert.ok(secondMessages.some(b => b.readInt32BE(2) === 102), "the new socket enters the scene");
    // Its C2 still works after the old socket's close event (that must not remove the new session).
    second.send(frame(2, Buffer.from([0, 0, 78, 61])));
    for (let i = 0; i < 300 && !secondMessages.some(b => b.readInt32BE(2) === 103); i++) await new Promise(r => setTimeout(r, 10));
    assert.ok(secondMessages.some(b => b.readInt32BE(2) === 103), "the new session is in the world");
    assert.equal(second.readyState, WebSocket.OPEN);
    second.close();
    await once(second, "close");
    // A packet before login: S114 "Chưa đăng nhập", then 1008.
    ws = new WebSocket("ws://127.0.0.1:" + port + "/ws");
    await once(ws, "open");
    let early = [];
    ws.on("message", b => early.push(b));
    ws.send(frame(2, Buffer.from([0, 0, 78, 33])));
    let [code] = await once(ws, "close");
    assert.equal(code, 1008);
    assert.deepEqual(early.filter(b => b.readInt32BE(2) === 114).map(kickText), ["Chưa đăng nhập"]);
    // A bad session token: S114 with the client's expired-session text, then 1008.
    ws = new WebSocket("ws://127.0.0.1:" + port + "/ws");
    await once(ws, "open");
    early = [];
    ws.on("message", b => early.push(b));
    hello.fill(120, 4, 4 + token.length);
    ws.send(frame(1, hello));
    [code] = await once(ws, "close");
    assert.equal(code, 1008);
    assert.deepEqual(early.filter(b => b.readInt32BE(2) === 114).map(kickText), ["Phiên đăng nhập hết hạn, hãy đăng nhập lại"]);
    // Client error reports are accepted (and dropped) at both paths the client may use.
    for (const route of ["/debug/client-error", "/lapi/debug/client-error"]) {
      const res = await fetch("http://127.0.0.1:" + port + route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ msg: "x" }) });
      assert.equal(res.status, 204, route);
    }
  } finally {
    ws?.terminate();
    child.kill();
    await once(child, "exit");
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

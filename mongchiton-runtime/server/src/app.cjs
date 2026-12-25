const http = require("http"),
  fs = require("fs"),
  path = require("path"),
  crypto = require("crypto");
const { WebSocketServer } = require("ws");
const ROOT = path.resolve(__dirname, "../.."),
  CDN = path.join(ROOT, "client/cdn-mct.tepaylink.vn/h5"),
  WEB = path.join(ROOT, "client/h5.mongchiton.vn");
// OFFLINE=1: never contact the original CDN; a file missing from the mirror is a 404 (fill the
// mirror with server/scripts/fetch-assets.cjs). Default: fetch it once and cache it in the mirror.
const OFFLINE = process.env.OFFLINE === "1";
// Every MISS and every on-demand CDN fetch is remembered (batched writes, docs/ASSET-AUDIT.md).
const cdnMisses = require("./assets/miss-log.cjs").fromEnv();
const config = require("./config/index.cjs");
const { Budget } = require("./network/budget.cjs");
const { Sessions } = require("./session/sessions.cjs");
const { metrics, health } = require("./monitoring/metrics.cjs");
let draining = false;
const owners = new Map();
let sessions = new Sessions(config.sessionTtlMs);
// Portal sessions (32 hex), remembered logins (64 hex, 30 days) and single-use game tickets (2 min).
let portalSessions = new Sessions(config.sessionTtlMs, 10000, { tokenLength: 32 });
let rememberTokens = new Sessions(30 * 24 * 3600 * 1000, 50000, { tokenLength: 64 });
const { newTicket, TICKET_LENGTH, TICKET_RATE } = require("./auth/portal.cjs");
// Tickets are single-use and short-lived: when the store is full the oldest one gives way, so
// nobody can lock everyone else out by minting them.
let tickets = new Sessions(120000, 10000, { tokenLength: TICKET_LENGTH, evictOldest: true });
const ticketLimiter = new (require("./auth/limiter.cjs").Limiter)(TICKET_RATE);
const isLoadtest = require("./auth/loadtest-key.cjs").createLoadtestCheck(process.env.LOADTEST_KEY);
// Optional event log (EVENT_LOG); every call is a no-op without it.
const events = require("./monitoring/event-log.cjs");
const economyLedger = require("./monitoring/economy.cjs");
let portal;
const registerPage = path.join(__dirname, "../public/dang-ky.html");
// The original portal's "Đăng ký" button points at the publisher's site; serve ours instead. The
// obfuscated chunk holds the URL as a string-table entry, the readable one as a plain literal.
const { encodeLiteral } = require("./auth/client-strings.cjs");
const REGISTER_URL = "https://id.tpl.vn/register?utm_source=MCT";
const REGISTER_LINK = {
  original: [encodeLiteral(REGISTER_URL), encodeLiteral("/dang-ky/")],
  readable: [JSON.stringify(REGISTER_URL), JSON.stringify("/dang-ky/")],
};
// The client's JS (v/<build>/src/**.js) is served from the readable copy generated beside the
// mirror (server/scripts/deobfuscate-client.cjs, docs/CLIENT-CHUNKS.md): same paths, same behaviour,
// plain strings. CLIENT_READABLE=0 serves the obfuscated mirror. Patch and mobtalk keys stay the
// mirror path either way; only the bytes read change.
const CLIENT_READABLE = process.env.CLIENT_READABLE !== "0";
const READABLE_ROOT = path.join(ROOT, "client-readable");
const CLIENT_JS = /^v\/7c1bebf98598\/src\/.+\.js$/;
const readableMissing = new Set();
const TEXT_EXT = new Set([".html", ".js", ".css", ".json"]);
// Final bytes + ETag of each text file, rebuilt when the source's mtime or size changes (the readable
// main.js is 2 MB; the rewrites and the hash run once, not per request). Bounded by total bytes.
const textCache = new Map();
let textCacheBytes = 0;
function textResponse(source, cdnKey, variant) {
  const st = fs.statSync(source), stamp = st.mtimeMs + ":" + st.size;
  const hit = textCache.get(source);
  if (hit && hit.stamp === stamp) return hit;
  // Absolute original domains become local paths. In the readable client these could now match
  // inside JS strings; none does today, and readable-client.test.cjs keeps it that way.
  let text = fs
    .readFileSync(source, "utf8")
    .replaceAll("https://cdn-mct.tepaylink.vn/h5", "/cdn")
    .replaceAll("https://h5.mongchiton.vn", "");
  const swap = REGISTER_LINK[variant === "readable" ? "readable" : "original"];
  text = text.replaceAll(swap[0], swap[1]);
  if (cdnKey) text = clientPatches.apply(cdnKey, text, variant || undefined).text;
  const data = Buffer.from(text);
  const tag = variant === "readable" ? "r-" : variant === "original" ? "o-" : "";
  const entry = { stamp, data, etag: '"vlcm-' + tag + crypto.createHash("sha1").update(data).digest("hex").slice(0, 20) + '"' };
  if (hit) textCacheBytes -= hit.data.length;
  textCache.delete(source);
  textCache.set(source, entry);
  textCacheBytes += data.length;
  for (const [k, v] of textCache) {
    if (textCacheBytes <= 64 * 1024 * 1024) break;
    textCache.delete(k);
    textCacheBytes -= v.data.length;
  }
  return entry;
}
// If-None-Match: a list of tags, possibly weak (nginx gzip turns ours into W/"...").
function etagMatches(header, etag) {
  if (!header) return false;
  return header.split(",").some((t) => { t = t.trim(); return t === "*" || t.replace(/^W\//, "") === etag; });
}
// Exact-string patches applied to mirrored client files at serve time (CLIENT_PATCHES=0 disables).
const clientPatches = require("./client-patches.cjs").createPatcher();
// Monster speech tables: merged data/mobtalk.json (+ mobs.json without its talks), re-encrypted with
// the client's resenc key (MOBTALK_EXTRA=0 or CLIENT_PATCHES=0 serves the originals). docs/MOBTALK.md.
const mobtalk = require("./mobtalk.cjs").createMobtalk();
// Public origin of this request (behind nginx: Host + X-Forwarded-Proto). The client only
// accepts absolute URLs for the portal and game page links.
function publicOrigin(req) {
  const host = String(req.headers.host || "");
  if (!/^[A-Za-z0-9.-]+(:\d{1,5})?$|^\[[0-9a-fA-F:]+\](:\d{1,5})?$/.test(host)) return "";
  return (req.headers["x-forwarded-proto"] === "https" ? "https://" : "http://") + host;
}
function clientIp(req) {
  const remote = req.socket.remoteAddress || "";
  const proxied = /^(::ffff:)?127\.0\.0\.1$|^::1$/.test(remote) && req.headers["x-real-ip"];
  return String(proxied || remote).slice(0, 45);
}
const clients = new Set();
let sqlStore;
const store = process.env.STATE_FILE || path.join(__dirname, "../storage/state.json");
let db = !process.env.MYSQL_URL && fs.existsSync(store)
  ? JSON.parse(fs.readFileSync(store))
  : { roles: [], next: 100001 };
const { Checkpoint } = require("./persistence/checkpoint.cjs");
const checkpoint = new Checkpoint(store, () => db, {
  intervalMs: config.saveIntervalMs,
  onError: (error) => { console.error("checkpoint", error.code || "failed"); },
});
function save() { checkpoint.dirty(); }
// The client derives a character's sex from its sect and never sends it: Cổ Mộ (3) and Đào Hoa (4)
// use headSet 3, whose heads are the female ones (chunk-DIDV7LM4.js `k`, chunk-AW75MBJ3.js `p`).
const FEMALE_PARTIES = new Set([3, 4]);
const sexOfParty = (party) => (FEMALE_PARTIES.has(Number(party)) ? 1 : 0);
const { HEAD_MIN, HEAD_MAX } = require("./admin/actions.cjs");
const { planReply } = require("./admin/bots.cjs");
const ROLE_SLOTS = 4;
// The one place a character is born, shared by /api/role/create and the admin panel.
function createRole({ account, name, party, head, sex }) {
  const role = {
    id: db.next++,
    name: String(name || "Thiếu Hiệp").slice(0, 24),
    party: party || 1,
    head: head || 10,
    sex: sex ?? sexOfParty(party || 1),
    body: 158,
    level: 1,
    scene: 20001,
    x: 85,
    y: 92,
    account: account || "local",
  };
  if (FEMALE_PARTIES.has(Number(role.party))) role.sexFromParty = true;
  db.roles.push(role);
  return role;
}
// Characters created before /api/role/create derived the sex were all saved as male. Fix each
// Cổ Mộ / Đào Hoa character once; the marker keeps a later admin edit of the sex from being undone.
function fixFemaleSects(roles) {
  let changed = 0;
  for (const r of roles) {
    if (!FEMALE_PARTIES.has(Number(r.party)) || r.sexFromParty) continue;
    if (!r.sex) { r.sex = 1; changed++; }
    r.sexFromParty = true;
  }
  return changed;
}
function removeRole(role) {
  db.roles = db.roles.filter((r) => r !== role);
}
// Scenes: the 144 of the mirrored build 7c1bebf98598 are authoritative; an optional additive layer
// (the newer build 29ee050459b0's extra scenes) is loaded only if its directory exists and may only
// ADD scene ids, never change an existing one. SCENE_LAYER_DIR overrides the layer path ("" disables
// it); SCENE_MAP_LAYER_DIR overrides the matching terrain dir. See docs/BUILD-29ee050459b0.md.
const { loadScenes } = require("./world/scene-layers.cjs");
const SCENE_LAYER_DIR =
  process.env.SCENE_LAYER_DIR ??
  path.join(ROOT, "resolved-data/scene-29ee050459b0");
const SCENE_MAP_LAYER_DIR =
  process.env.SCENE_MAP_LAYER_DIR ??
  path.join(ROOT, "resolved-data/map-29ee050459b0");
const sceneLayerDirs =
  SCENE_LAYER_DIR && fs.existsSync(SCENE_LAYER_DIR) ? [SCENE_LAYER_DIR] : [];
const sceneMapLayerDirs =
  SCENE_MAP_LAYER_DIR && fs.existsSync(SCENE_MAP_LAYER_DIR)
    ? [SCENE_MAP_LAYER_DIR]
    : [];
const { scenes } = loadScenes(
  path.join(ROOT, "resolved-data/scene"),
  sceneLayerDirs,
);
const resourceFile = path.join(__dirname, "../config/resources.json");
const resourceConfig = () =>
  fs.existsSync(resourceFile)
    ? JSON.parse(fs.readFileSync(resourceFile))
    : undefined;
const sv = {
  state: "open",
  id: 1000,
  no: 1,
  name: "Local",
  label: "S1",
  status: 1,
  load: 1,
  recommended: true,
  url: "/choi/",
  game: "/choi/",
  http: "",
  ws: "/ws",
};
async function session(account) {
  let token = crypto.randomBytes(24).toString("hex");
  await sessions.set(token, account);
  return token;
}
// One short log line per client IP every 10 s; the body is read up to 16 KB and never stored.
const clientErrorSeen = new Map();
async function clientError(req, res) {
  if (req.method !== "POST") { res.writeHead(405, { Allow: "POST" }); return res.end(); }
  let raw = "";
  for await (const c of req) { raw += c; if (raw.length > 16384) break; }
  const ip = clientIp(req), now = Date.now();
  if (now - (clientErrorSeen.get(ip) || 0) >= 10000) {
    if (clientErrorSeen.size > 1000) clientErrorSeen.clear();
    clientErrorSeen.set(ip, now);
    console.warn("client error", ip, raw.replace(/\s+/g, " ").slice(0, 300));
  }
  res.writeHead(204);
  res.end();
}
const server = http.createServer(async (req, res) => {
  try {
    let u = new URL(req.url, "http://localhost"),
      p = u.pathname;
    function json(o, status = 200) {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(o));
    }
    if (p === "/healthz") return json({ ...health(clients.size, draining), storage: { database: sqlStore ? "mysql" : "json", sessions: process.env.REDIS_URL ? "redis" : "memory" }, instances: world.instances.size, persistence: { dirtyRevision: checkpoint.revision, savedRevision: checkpoint.saved, error: checkpoint.lastError } }, draining || checkpoint.lastError ? 503 : 200);
    if (draining) return json({ ok: false, error: "unavailable" }, 503);
    if (await admin.handle(req, res, p, clientIp(req))) return;
    // The bot process polls its market plan with the load-test key (docs/LOAD-TEST.md).
    if (p === "/lapi/loadtest/market-plan") {
      const reply = planReply(req.method, req.headers["x-loadtest-key"], isLoadtest, admin.marketPlan);
      return json(reply.body, reply.status);
    }
    if (p.endsWith("vlcm.client.json"))
      return json({
        api: "/lapi",
        assets: "/cdn",
        portal: (publicOrigin(req) || "") + "/",
        game: "/choi/",
        version: "7c1bebf98598",
        ws: "/ws",
        frameOrigins: [],
      });
    // Client performance beacons (main.js `gz`): accepted and dropped.
    if (p === "/debug/client-perf") { res.writeHead(204); return res.end(); }
    // Client error reports (chunk-ZJQM76WU.js `ee`: POST JSON to "/debug/client-error", prefixed with
    // the api base, so "/lapi/debug/client-error" with vlcm.client.json). Logged briefly, then dropped.
    if (p === "/debug/client-error" || p === "/lapi/debug/client-error") return clientError(req, res);
    if (p === "/dang-ky" || p === "/dang-ky/" || p === "/register" || p === "/register/") {
      if (!p.endsWith("/")) { res.writeHead(301, { Location: p + "/" }); return res.end(); }
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-cache",
        "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; form-action 'self'",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "same-origin",
      });
      return res.end(fs.readFileSync(registerPage));
    }
    if (p.startsWith("/api/") || p.startsWith("/lapi/")) {
      let raw = "";
      for await (const c of req) {
        raw += c;
        if (raw.length > 65536) return json({ ok: false }, 413);
      }
      const portalRoute = p.startsWith("/lapi/") ? p.slice(6) : null;
      if (req.method !== "POST" && !(portalRoute && req.method === "GET")) return json({ ok: false, error: "method" }, 405);
      let b;
      try { b = raw ? JSON.parse(raw) : {}; } catch { return json({ ok: false, error: "json" }, 400); }
      if (!b || typeof b !== "object" || Array.isArray(b)) return json({ ok: false }, 400);
      const bearer = req.headers.authorization?.replace("Bearer ", "");
      const unlimited = isLoadtest(req.headers["x-loadtest-key"]);
      if (portalRoute) {
        const result = await portal.handle(portalRoute, req.method, b, bearer, clientIp(req), publicOrigin(req), unlimited);
        if (result.retryAfter) res.setHeader("Retry-After", String(result.retryAfter));
        return json(result.body, result.status);
      }
      let a = await sessions.get(b.token || bearer);

      if (p.endsWith("/login")) {
        // Players arrive with a portal ticket. Name-only login exists for tests and offline dev (OPEN_LOGIN=1).
        a = typeof b.ticket === "string" ? await tickets.take(b.ticket) : config.openLogin ? b.account : undefined;
        if (!a && b.ticket === undefined && !config.openLogin) return json({ ok: false, error: "Vui lòng đăng nhập bằng tài khoản và mật khẩu." }, 401);
        if (typeof a !== "string" || !a.trim() || a.length > 128) return json({ ok: false, error: b.ticket !== undefined ? "Vé vào máy chủ đã hết hạn, hãy chọn máy chủ lại." : "account" }, b.ticket !== undefined ? 401 : 400);
        let token = await session(a);
        return json({
          ok: true,
          res: resourceConfig(),
          token,
          session: token,
          account: a,
          channels: [sv],
          servers: [sv],
          roles: db.roles.filter((r) => r.account === a),
          channel: 1000,
          server: 1000,
          ws: "/ws",
        });
      }
      if (p.endsWith("/servers"))
        return json({ ok: true, servers: [sv], last: 1000 });
      if (!a && !p.endsWith("/random-name")) return json({ ok: false, error: "session" }, 401);
      if (p.endsWith("/ticket")) {
        const wait = unlimited ? 0 : ticketLimiter.blocked(a);
        if (wait) { res.setHeader("Retry-After", String(wait)); return json({ ok: false, error: "Bạn thao tác quá nhanh, hãy thử lại sau." }, 429); }
        if (!unlimited) ticketLimiter.hit(a);
        const ticket = newTicket(); await tickets.set(ticket, a); return json({ ok: true, ticket, server: sv });
      }
      if (p.endsWith("/role/list"))
        return json({
          ok: true,
          roles: db.roles.filter((r) => r.account === (a || "local")),
        });
      if (p.endsWith("/random-name"))
        return json({ ok: true, name: "Thiếu Hiệp" + db.next });
      if (p.endsWith("/role/create")) {
        // Friends, guild applications and whispers find a character by name, so names stay unique
        // (case-insensitive, the same rule as the admin panel's create).
        const name = typeof b.name === "string" ? b.name.normalize("NFC").trim() : "";
        if (!name || name.length > 24 || [...name].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127))
          return json({ ok: false, error: "Tên nhân vật cần 1–24 ký tự và không chứa ký tự đặc biệt." });
        const lower = name.toLowerCase();
        if (db.roles.some((r) => String(r.name).toLowerCase() === lower))
          return json({ ok: false, error: "Tên nhân vật đã có người dùng." });
        // Same ranges as the admin panel's create; a missing value takes createRole's default (the
        // client's benchmark path sends party 0 and no head).
        const party = b.party || 1, head = b.head ?? HEAD_MIN;
        if (!Number.isInteger(party) || party < 1 || party > 4 || !Number.isInteger(head) || head < HEAD_MIN || head > HEAD_MAX)
          return json({ ok: false, error: "Môn phái hoặc kiểu đầu không hợp lệ." });
        // The role list holds at most 4 characters (chunk-4MXPQOSL.js `nn = 4`).
        if (db.roles.filter((r) => r.account === (a || "local")).length >= ROLE_SLOTS)
          return json({ ok: false, error: "Danh sách nhân vật đã đầy." });
        const role = createRole({ account: a || "local", name, party, head });
        save();
        // A character that could not be saved is not handed out: the client would enter with it and
        // lose it at the next restart, and a retry would create a second one.
        try { await checkpoint.flush(); }
        catch (error) {
          removeRole(role);
          save();
          console.error("role create save", error.code || error.message);
          return json({ ok: false, error: "Không lưu được nhân vật, hãy thử lại sau." });
        }
        events.emit("role_create", role, { ip: clientIp(req), party, head });
        return json({
          ok: true,
          role,
          roles: db.roles.filter((r) => r.account === role.account),
        });
      }
      if (p.endsWith("/channel/select") || p.endsWith("/session/resume"))
        return json({
          ok: true,
          token: b.token,
          channel: sv,
          server: sv,
          ws: "/ws",
          roles: db.roles.filter((r) => r.account === (a || "local")),
        });
      return json({ ok: false, error: "unknown route" }, 404);
    }
    if (p.includes("/data/scene/")) {
      let s = scenes.get(Number(path.basename(p, ".json")));
      if (s) return json(s);
    }
    let rel = p.startsWith("/cdn/") ? p.slice(5) : null,
      base = rel !== null ? CDN : WEB;
    let file = path.resolve(base, "." + (rel !== null ? "/" + rel : p));
    if (!file.startsWith(base + path.sep) && file !== base) {
      res.writeHead(403);
      return res.end();
    }
    if (p.endsWith("/")) file = path.join(file, "index.html");
    else if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
      res.writeHead(301, { Location: p + "/" + (u.search || "") });
      return res.end();
    }
    if (!fs.existsSync(file) && p.startsWith("/data/"))
      file = path.join(CDN, p);
    if (!fs.existsSync(file) && rel?.startsWith("rese/")) {
      const versioned = path.join(CDN, "v/7c1bebf98598", rel);
      if (fs.existsSync(versioned)) file = versioned;
    }
    if (!fs.existsSync(file) && rel !== null && !OFFLINE) {
      let upstream = await fetch("https://cdn-mct.tepaylink.vn/h5/" + rel, {
        signal: AbortSignal.timeout(15000),
      });
      if (upstream.ok) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, Buffer.from(await upstream.arrayBuffer()));
        cdnMisses.record(rel, "fetched");
      }
    }
    if (!fs.existsSync(file)) {
      console.log("MISS", p);
      if (rel !== null) cdnMisses.record(rel, "miss");
      res.writeHead(404);
      return res.end("Not found");
    }
    // Patch, mobtalk and readable-copy lookups are keyed by the mirror path under the CDN root.
    const cdnKey = file.startsWith(CDN + path.sep) ? path.relative(CDN, file).split(path.sep).join("/") : null;
    // A table this server re-encrypted (src/mobtalk.cjs) replaces the mirrored bytes.
    const generated = cdnKey ? mobtalk.serve(cdnKey) : null;
    const ext = path.extname(file);
    const mime = {
      ".html": "text/html; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".webp": "image/webp",
      ".svg": "image/svg+xml",
      ".webmanifest": "application/manifest+json",
    };
    let data, etag;
    if (generated) ({ data, etag } = generated);
    else if (TEXT_EXT.has(ext)) {
      let source = file, variant = null;
      if (cdnKey && CLIENT_JS.test(cdnKey)) {
        variant = "original";
        const readable = path.join(READABLE_ROOT, cdnKey);
        if (CLIENT_READABLE && fs.existsSync(readable)) (source = readable), (variant = "readable");
        else if (CLIENT_READABLE && !readableMissing.has(cdnKey)) {
          readableMissing.add(cdnKey);
          console.warn(`[client-readable] ${cdnKey} has no readable copy; serving the obfuscated mirror (npm run client:readable)`);
        }
      }
      ({ data, etag } = textResponse(source, cdnKey, variant));
    } else data = fs.readFileSync(file);
    // Text and generated files are revalidated on every load (no-cache + ETag of the final bytes), so
    // a browser never mixes readable and obfuscated chunks or keeps an older patch set, and an
    // unchanged file costs a 304.
    const headers = { "Content-Type": mime[ext] || "application/octet-stream" };
    if (etag) {
      Object.assign(headers, { "Cache-Control": "no-cache", ETag: etag });
      if (etagMatches(req.headers["if-none-match"], etag)) {
        res.writeHead(304, headers);
        return res.end();
      }
    }
    res.writeHead(200, headers);
    res.end(data);
  } catch (e) {
    console.error(e);
    res.writeHead(500);
    res.end("Server error");
  }
});
const { Writer, frames, validate, isProtocolError } = require("./network/codec.cjs");
function send(ws, id, fn = () => {}) {
  if (ws.readyState !== 1) return;
  if (ws.bufferedAmount > config.maxBufferedBytes) { metrics.backpressure++; events.emit("rate_limit", ws, { reason: "slow_consumer" }); ws.close(1013, "Slow consumer"); return; }
  const w = new Writer();
  w.u16(0).i32(id); fn(w);
  const b = w.bytes();
  if (b.length > 65535) throw Error("outgoing frame length");
  b.writeUInt16BE(b.length);
  metrics.packetsOut++; ws.send(b);
}
// `via` and `from` only feed the event log: how this scene entry happened and where from.
function enter(ws, via, from) {
  ws.ready = false;
  let r = ws.role;
  events.emit("scene", ws, { from, to: r.scene, via });
  send(ws, 102, (w) => w.i32(r.scene).i16(r.x).i16(r.y).u8(0));
}
const { World } = require("./world/world.cjs");
const world = new World({
  enter: (peer, entity) => { send(peer, 103, w => { w.u16(1); entity.write(w); }); gameplay.effects.snapshot(peer, entity); gameplay.jump.snapshot(peer, entity); },
  leave: (peer, entity) => send(peer, 104, w => w.u16(1).u32(entity.id)),
});
const collision = new (require("./map/collision.cjs").CollisionMaps)(scenes,path.join(ROOT,"resolved-data/map"),sceneMapLayerDirs);
// Player walking (C3 Stop, C10061 Walk): the client's own pathing decides the steps and normal walking
// is never answered with an S107 reposition (the old trail/rate guard rubber-banded players). By default
// only walls are checked (createTerrainGuard: each step must pass the client's canStep; a route into a
// wall is cut at the last good tile), so no character can stand inside a wall. WALK_TERRAIN=0 = bounds only.
// The stricter checks are kept but OFF by default:
//   WALK_GUARD=1        terrain plus route-start trail check (walk-guard.cjs), S107 on any bad step;
//   MOVE_SPEED_GUARD=1  that plus the walk-rate bucket (move-speed-guard.cjs, docs/PROTOCOL-MOVE-SPEED.md).
const speedGuard = process.env.MOVE_SPEED_GUARD === "1"
  ? require("./movement/move-speed-guard.cjs").createSpeedGuard({ speed: ws => gameplay.movementSpeed(ws) })
  : undefined;
const walkGuard = speedGuard || process.env.WALK_GUARD === "1"
  ? require("./movement/walk-guard.cjs").createWalkGuard({ collision, send, speedGuard })
  : process.env.WALK_TERRAIN === "0" ? null
  : require("./movement/walk-guard.cjs").createTerrainGuard({ collision, send });
// Dead-actor packet policy: while a player is dead, gameplay mutations are rejected. docs/PROTOCOL-DEAD-ACTOR.md.
const deadPolicy = require("./gameplay/dead-policy.cjs")({ send });
const gameplay = require("./gameplay/gameplay.cjs")({ send, clients, save, world, collision, scenes, roles:()=>db.roles, trainingDummy: process.env.TRAINING_DUMMY === "1", transfer: transferScene, landing: landingPoint, createRole });
// Walkable tile nearest the scene's first NPC (or its centre): where transfers and town revives land.
function landingPoint(sceneId) {
  const dest=scenes.get(sceneId),map=collision.maps.get(sceneId);
  if(!dest||!map)return null;
  const origin=dest.npcs?.[0]||{x:Math.floor(dest.w/2),y:Math.floor(dest.h/2)};
  for(let radius=0;radius<=30;radius++)for(let dx=-radius;dx<=radius;dx++)for(let dy=-radius;dy<=radius;dy++){
    const x=origin.x+dx,y=origin.y+dy;
    if(x>=0&&y>=0&&x<dest.w&&y<dest.h&&!map.solid(x,y))return {x,y};
  }
  return null;
}
// Scene entry levels from the captured world table. The client greys out gates and maps below
// levelLimit ("cần cấp N", main.js) and its route planner refuses them (`xa`, reason "level").
const sceneMeta = new Map(require(path.join(ROOT, "resolved-data/world.json")).scenes.map((s) => [s.id, s]));
// The level a role still needs to enter a scene, or 0 when it may.
function levelNeeded(r, sceneId) {
  const need = sceneMeta.get(sceneId)?.levelLimit || 0;
  return (r.level || 1) < need ? need : 0;
}
function transferScene(ws,sceneId) {
  if(gameplay.effects.blocked(ws.entity)||gameplay.jump.flying(ws))return false;
  const point=landingPoint(sceneId);
  if(!point)return false;
  gameplay.meditation.stop(ws);gameplay.auto.stop(ws);gameplay.jump.stop(ws);
  // No entity between S102 and C2 (a scene still loading): nothing to remove from the world.
  if(ws.entity)world.remove(ws.entity);ws.entity=null;ws.itemShop=null;
  const from=ws.role.scene;
  Object.assign(ws.role,{scene:sceneId,...point});enter(ws,"teleport",from);return true;
}
const titles = require("./gameplay/titles.cjs")({send,roles:()=>db.roles,clients,save});
const titleTimer=setInterval(()=>titles.sync(),2000);titleTimer.unref();
const ranking = require("./gameplay/ranking.cjs")({send, roles:()=>db.roles, clients, writeItem:gameplay.inventory.writeItem, power:r=>gameplay.power(r)});
const appearance=require("./gameplay/appearance.cjs");
const chatSettings = require("./gameplay/settings.cjs");
let accounts;
const admin = require("./admin/http.cjs")({
  token: config.adminToken, allowRemote: config.adminRemote, local: config.adminLocal,
  roles: () => db.roles, save, flush: () => checkpoint.flush(), scenes,
  init: r => gameplay.init(r), grant: (r, id, count, mint) => gameplay.inventory.grant(r, id, count, false, mint),
  recall: (r, itemId) => gameplay.economy.stall.recall(r, itemId),
  online: r => { const ws = owners.get(r.id); return ws?.readyState === 1 ? ws : null; },
  // Same packets the game sends after a purchase or an equipment change.
  // Re-push every piece of state the client holds, so an admin edit lands in a running game instead
  // of kicking the player out to reload it. Each call here is the same state push the subsystem
  // already makes when the player changes that thing themselves, so none of it is new behaviour.
  refresh: ws => {
    const r = ws.role;
    gameplay.self(ws); gameplay.sheet(ws); gameplay.resources(ws);
    gameplay.inventory.snapshot(ws); gameplay.inventory.body(ws); gameplay.inventory.wallet(ws);
    gameplay.state(ws);                                  // 211/1212: known skills and their levels
    send(ws, 1211, w => w.u8(r.head));                   // head avatar, as packet 1200 answers in game
    gameplay.meridian.login(ws);
    gameplay.mounts.login(ws);
    gameplay.tasks.sync(ws);
    gameplay.guild.login(ws);
    gameplay.jump.state(ws);                             // Ấn Lăng Ba and the jump pool
    for (const m of [gameplay.weapon, gameplay.dugu, gameplay.dck, gameplay.gl18, gameplay.dantian, gameplay.jingjie,
      gameplay.tuteng, gameplay.prestige, gameplay.mentor, gameplay.wedding,
      gameplay.arena, gameplay.huashan, gameplay.flying, gameplay.amulet, gameplay.feast, gameplay.luckycard,
      gameplay.doiPhai, gameplay.honHoan, gameplay.lucLong, gameplay.thienPhu, gameplay.yuanpan, gameplay.vanBao, gameplay.squirrel,
      gameplay.welfare, gameplay.achievements]) m.login(ws);
    const look = w => { w.u32(r.id); appearance.write(w, r); };
    if (ws.entity) for (const peer of world.observers(ws.entity)) send(peer, 116, look);
    else send(ws, 116, look);
  },
  notice: (ws, text) => send(ws, 112, w => w.u8(1).str(text)),
  // A bare close makes the client log back in on its own (wanted after an edit). A locked account
  // gets S114 first, so the client stops and shows why instead of reconnecting.
  kick: ws => lockedAccount(ws.role?.account).catch(() => false).then(locked => {
    if (locked) send(ws, 114, w => w.str(KICK.locked));
    ws.close(4000, "Admin update");
  }),
  transfer: transferScene, landing: landingPoint, accounts: () => accounts,
  createRole, removeRole,
});
if (config.adminToken && !admin.enabled) console.warn("ADMIN_TOKEN ngắn hơn 16 ký tự: trang quản trị bị tắt");
if (config.adminLocal && config.adminRemote) console.warn("ADMIN_LOCAL=1 bị bỏ qua khi có ADMIN_REMOTE=1: trang quản trị cần ADMIN_TOKEN");
function writeEntity(w, r) {
  const [hp, maxHp] = gameplay.pvp.vitals(r);
  w.u32(r.id)
    .u8(1)
    .str(r.name)
    .i32(0)
    .i32(r.body)
    .u8(r.sex)
    .u16(r.level)
    .i16(r.x)
    .i16(r.y)
    .u8(0)
    .i32(hp)
    .i32(maxHp)
    .u8(hp <= 0 ? 1 : 0); // dead flag: a fallen player enters AOI as a corpse
  appearance.write(w,r).u16(0);
}
function autoTick(){for(const ws of clients){try{gameplay.tick(ws);gameplay.auto.tick(ws)}catch(e){console.error('auto tick',e.message);ws.auto=null}}}
const autoTimer=setInterval(events.enabled?()=>{const start=performance.now();autoTick();events.tick(performance.now()-start);}:autoTick,50);
autoTimer.unref();
// Monster speech bubbles (S825 MonsterSay) for what each player can see; rate and caps in the module.
const mobSpeech = require("./gameplay/mob-speech.cjs")({ send, world, table: mobtalk.table });
const mobSpeechTimer = setInterval(() => { for (const ws of clients) { try { mobSpeech.tick(ws); } catch (e) { console.error("mob speech", e.message); } } }, 500);
mobSpeechTimer.unref();
// A connected player keeps their session alive: once half the TTL has passed it is renewed (sliding).
// Without this the session expired exactly SESSION_TTL_MS after login and the next packet kicked the
// player with "Phiên đăng nhập hết hạn" (the client never renews it and stops reconnecting after that
// kick). A token that is gone (logout, admin revoke) cannot be renewed, so that kick still happens.
function renewSession(ws) {
  if (!ws.sessionToken || ws.renewing || Date.now() < ws.sessionExpires - config.sessionTtlMs / 2) return;
  ws.renewing = true;
  Promise.resolve(sessions.touch(ws.sessionToken))
    .then((expires) => { if (expires) ws.sessionExpires = expires; })
    .catch(() => { /* store unavailable: keep the current expiry, retry on the next ping */ })
    .finally(() => { ws.renewing = false; });
}
const pingTimer = setInterval(() => {
  for (const peer of clients)
    if (peer.role) { send(peer, 10002, (w) => w.f64(Date.now()).u16(0)); renewSession(peer); }
}, 5000);
pingTimer.unref();
function logLogout(ws) {
  const packets = Object.fromEntries(ws.packetCounts || []);
  events.emit("logout", ws, {
    code: ws.closeInfo?.code, reason: ws.closeInfo?.reason,
    seconds: Math.round((Date.now() - ws.loginAt) / 1000),
    packetsTotal: Object.values(packets).reduce((a, b) => a + b, 0), packets,
  });
}
// Logout work for one socket, run once: on its close event, or at once when a newer login of the same
// role takes over (then the old socket's late close event must not touch the new session).
function detach(ws) {
  if (ws.detached) return;
  ws.detached = true;
  clients.delete(ws);
  if (events.enabled && ws.role) logLogout(ws);
  if(ws.role)gameplay.social.logout(ws);
  if(ws.role)for(const m of [gameplay.mentor,gameplay.wedding,gameplay.arena,gameplay.huashan])m.logout(ws);
  if(ws.role)gameplay.questSpawns.logout(ws);
  gameplay.meditation.stop(ws);
  gameplay.jump.stop(ws);
  gameplay.death.stop(ws);
  if (ws.role && owners.get(ws.role.id) === ws) {
    owners.delete(ws.role.id);
    if (ws.entity) world.remove(ws.entity);
  }
  ws.entity = null; ws.ready = false;
  if (ws.role) { save(); checkpoint.flush().catch(error => console.error("logout save", error.code || "failed")); }
}
// S114 Kick (str reason) before closing. The client (chunk-QZCL2KT6.js) treats a close WITHOUT it as
// a lost connection and reconnects on its own; a reason from its list `I` stops that and shows the
// text. Every reason below is one of the client's own strings from that list.
const KICK = {
  format: "Gói đăng nhập sai định dạng",
  noRole: "Không tìm thấy nhân vật",
  noLogin: "Chưa đăng nhập",
  expired: "Phiên đăng nhập hết hạn, hãy đăng nhập lại",
  inUse: "Tài khoản đang được dùng ở nơi khác",
  replaced: "Bạn đăng nhập ở nơi khác, bị ngắt kết nối với server.",
  // Not in that list, but the client also stops for any text matching /bị (khóa|khoá)/ (chunk-NP2TEURA.js
  // `U`, checked in chunk-QZCL2KT6.js `soft`). Same text as the portal's refusal.
  locked: "Tài khoản đã bị khóa. Hãy liên hệ quản trị viên.",
};
async function lockedAccount(account) {
  if (!accounts || typeof account !== "string") return false;
  return !!(await accounts.get(account.toLowerCase()))?.lockedAt;
}
function kick(ws, text, reason) {
  send(ws, 114, w => w.str(text));
  ws.close(1008, reason);
}
// Chat channel ids of the client's chat window (chunk-QZICKGDA.js `J`).
const CHANNEL = Object.freeze({ near: 0, world: 1, whisper: 2, team: 3, guild: 4, horn: 6 });
// S400 (u8 channel, u8 flags, u32 fromId, str fromName, u32 toId, str toName, str text). A whisper
// goes to both ends with the same body: the client shows "Bạn > toName" or "fromName > Bạn".
function routeChat(ws, channel, targetName, text) {
  const r = ws.role;
  if (!text) return;
  const notice = (message) => send(ws, 112, (w) => w.u8(1).str(message));
  const deliver = (peers, to) => {
    for (const peer of peers)
      send(peer, 400, (w) =>
        w.u8(channel).u8(0).u32(r.id).str(r.name).u32(to?.id || 0).str(to?.name || "").str(text),
      );
  };
  const online = [...clients].filter((peer) => peer.role);
  if (channel === CHANNEL.whisper) {
    const target = online.find((peer) => peer.role.name === targetName);
    if (!target) return notice("Người chơi này hiện không trực tuyến.");
    if (target === ws) return notice("Không thể nhắn mật cho chính mình.");
    if (chatSettings.refuses(target.role, chatSettings.REFUSE.whisper))
      return notice("Người chơi này đã từ chối nhận tin nhắn mật.");
    deliver([ws, target], target.role);
  } else if (channel === CHANNEL.team) {
    if (!gameplay.social.team(ws)) return notice("Bạn chưa ở trong tổ đội.");
    const ids = new Set(gameplay.social.members(ws));
    deliver(online.filter((peer) => ids.has(peer.role.id)));
  } else if (channel === CHANNEL.guild) {
    // A guild record is stored on one of its members' roles (guild.cjs).
    const guild = db.roles.map((role) => role.guildData).find((g) => g?.members.some((m) => m.id === r.id));
    if (!guild) return notice("Bạn chưa gia nhập bang hội.");
    const ids = new Set(guild.members.map((m) => m.id));
    deliver(online.filter((peer) => ids.has(peer.role.id)));
  } else if (channel === CHANNEL.horn) {
    deliver(online);
  }
}
const wss = new WebSocketServer({ server, path: "/ws", maxPayload: 65536 });
wss.on("connection", (ws, req) => {
  if (draining || clients.size >= config.maxConnections) { ws.close(1013, "Unavailable"); return; }
  if (events.enabled) { ws.ip = clientIp(req); ws.userAgent = String(req.headers["user-agent"] || "").slice(0, 200); }
  ws.budget = new Budget(config.packetRate, config.packetBurst);
  clients.add(ws);
  ws.on("error", console.error);
  ws.on("close", (code, reason) => { ws.closeInfo ||= { code, reason: String(reason || "") }; detach(ws); });
  let pending = 0, pendingBytes = 0, processing = Promise.resolve();
  ws.on("message", (data, isBinary) => {
    if (pending >= 64 || pendingBytes + data.length > 131072) { events.emit("rate_limit", ws, { reason: "queue_full" }); ws.close(1008, "Command queue full"); return; }
    pending++; pendingBytes += data.length;
    processing = processing.then(async () => {
    try {
      if (draining || ws.readyState !== 1) return;
      if (!isBinary) throw Error("binary required");
      const batch = frames(data);
      if (!ws.budget.take(batch.length)) { metrics.rateLimited++; events.emit("rate_limit", ws, { reason: "packet_rate", packets: batch.length }); ws.close(1008, "Rate limit"); return; }
      for (const { id, body: b } of batch) {
        ws.lastPacket = id;
        try { validate(id, b); } catch (e) {
          if (id === 1) { metrics.packetErrors++; events.emit("packet_error", ws, { packet: id, error: e.message }); console.error("packet", e.message); kick(ws, KICK.format, "Malformed login"); return; }
          throw e;
        }
        metrics.packetsIn++;
        events.packet(ws, id);
        // A handler bug (anything but a malformed-packet error) is logged and the packet dropped; the
        // socket stays open. The catch is at the end of this loop body (left unindented).
        try {
        let p = 0;
        const str = () => {
          let n = b.readUInt16BE(p);
          p += 2;
          let v = b.toString("utf8", p, p + n);
          p += n;
          return v;
        };

        if (id === 1) {
          p = 2;
          let token = str(),
            rid = b.readInt32BE(p);
          let r = db.roles.find((r) => r.id === rid);
          if (!r) { kick(ws, KICK.noRole, "Invalid session"); return; }
          if (await sessions.get(token) !== r.account) { kick(ws, KICK.expired, "Invalid session"); return; }
          const expires = await sessions.expiresAt(token);
          if (ws.readyState !== 1) return;
          if (expires <= Date.now()) { kick(ws, KICK.expired, "Session expired"); return; }
          // An admin lock also ends game sessions issued before it, including the client's auto-reconnect.
          if (await lockedAccount(r.account)) { kick(ws, KICK.locked, "Account locked"); return; }
          if (ws.readyState !== 1) return;
          if (ws.role) { kick(ws, KICK.inUse, "Role already connected"); return; }
          // The same role logged in again (a second tab, or a reconnect while the old socket is
          // half-open): the newest login wins. The old one is told why (its client then stops
          // reconnecting, so two tabs cannot keep taking the role from each other) and detached now.
          const old = owners.get(r.id);
          if (old && old !== ws) {
            old.closeInfo ||= { code: 1008, reason: "Replaced by a new login" };
            detach(old);
            kick(old, KICK.replaced, "Replaced by a new login");
          }
          owners.set(r.id, ws);
          ws.sessionToken = token;
          ws.sessionExpires = expires;
          if (r.body === 1) r.body = 158;
          ws.role = r;
          ws.loginAt = Date.now();
          events.emit("login", ws, { level: r.level, ip: ws.ip, userAgent: ws.userAgent });
          send(ws, 101, (w) =>
            w.u32(r.id).str(r.name).u8(r.sex).i32(r.body).f64(Date.now()).u8(0),
          );
          delete r.meditating;
          gameplay.init(r);
          gameplay.death.login(r);
          gameplay.instances.login(r);
          gameplay.self(ws);
          gameplay.sheet(ws);
          gameplay.catalog(ws);
          gameplay.inventory.login(ws);
          enter(ws, "login");
          continue;
        }
        let r = ws.role;
        if (!r) { kick(ws, KICK.noLogin, "Login required"); return; }
        if (Date.now() >= ws.sessionExpires) { kick(ws, KICK.expired, "Session expired"); return; }
        // C9 LeaveGame (u8 1 "Đổi nhân vật" / 2 "Đăng xuất", main.js settings `a4`): the client waits for
        // S119 (u8 1 = allowed) and then closes the socket itself, which runs detach().
        if (id === 9) {
          if (b.length !== 1) throw Error("packet length");
          save();
          checkpoint.flush().catch((error) => console.error("leave save", error.code || "failed"));
          send(ws, 119, (w) => w.u8(1));
          continue;
        }
        // The client may still send movement/portal packets during its predicted
        // flight. Ignore them: S107 would cancel the animation and snap the camera.
        if ([3, 10061, 10051].includes(id) && gameplay.jump.flying(ws)) { gameplay.jump.queueGround(ws,id,b); continue; }
        if ([3, 10061, 10051].includes(id) && (gameplay.effects.blocked(ws.entity) || gameplay.death.dead(ws))) {
          send(ws, 107, w => w.u32(r.id).i16(r.x).i16(r.y).u8(0));
          continue;
        }
        if (titles.handle(ws, id, b)) continue;
        if (ranking(ws, id, b)) continue;
        // A dead player may only read/panel/chat/revive: reject gameplay mutations centrally.
        if (gameplay.death.dead(ws) && deadPolicy.blocks(id)) { deadPolicy.reject(ws, id); continue; }
        if (gameplay.handle(ws, id, b)) continue;
        // Local world travel costs 1 tpoint. Quote and charge use the same fee.
        if (id === 2040) {
          if (!ws.ready) continue;
          const target = b.readInt32BE(0);
          if (!scenes.has(target)) continue;
          send(ws, 2060, w => w.i32(target).i32(1).u8(0));
          continue;
        }
        if (id === 2041) {
          const target = b.readInt32BE(0);
          const notice = text => send(ws, 112, w => w.u8(1).str(text));
          if (!ws.ready || !ws.entity || target === r.scene || !scenes.has(target)) {
            notice("Không thể dịch chuyển tới bản đồ này.");
            continue;
          }
          if ((r.combat?.hp ?? 1) <= 0) {
            notice("Không thể dịch chuyển khi đã tử vong.");
            continue;
          }
          // Activity floors (arena, battlefield) are entered through their activity, never by flying.
          if (sceneMeta.get(target)?.isFuben) {
            notice("Không thể dịch chuyển tới bản đồ này.");
            continue;
          }
          const need = levelNeeded(r, target);
          if (need) {
            notice(`Cần đạt cấp ${need} để vào bản đồ này.`);
            continue;
          }
          if (!Number.isFinite(r.wallet?.gold) || r.wallet.gold < 1) {
            notice("Không đủ tpoint để dịch chuyển (cần 1 tpoint).");
            continue;
          }
          if (!transferScene(ws, target)) {
            notice("Hiện không thể dịch chuyển tới bản đồ này.");
            continue;
          }
          r.wallet.gold -= 1;
          send(ws, 850, w => w.f64(r.wallet.gold).f64(r.wallet.locked || 0).f64(0));
          save();
          continue;
        }
        if (id === 2) {
          if (b.readInt32BE() !== r.scene || ws.ready) continue;
          ws.ready = true;
          gameplay.dummy(ws);
          ws.entity = { id: r.id, scene: r.scene, x: r.x, y: r.y, peer: ws, write: w => writeEntity(w,r) };
          world.add(ws.entity);
          gameplay.effects.restore(ws.entity);
          gameplay.effects.snapshot(ws, ws.entity);
          gameplay.combo.reset(ws,true);
          gameplay.auto.configPacket(ws);
          gameplay.jump.state(ws);
          gameplay.resources(ws);
          gameplay.meridian.login(ws);
          gameplay.mounts.login(ws);
          gameplay.tasks.login(ws);
          gameplay.unlocks.login(ws);
          titles.ready(ws);
          gameplay.social.login(ws);
          gameplay.guild.login(ws);
          // Systems read out of the original client; each answers the panel's "request" op.
          for (const m of [gameplay.weapon, gameplay.dugu, gameplay.dck, gameplay.gl18, gameplay.dantian, gameplay.jingjie,
            gameplay.tuteng, gameplay.prestige, gameplay.mentor, gameplay.wedding,
            gameplay.arena, gameplay.huashan]) m.login(ws);
          gameplay.pvp.login(ws);
          gameplay.flying.login(ws);                     // Hiệu ứng bay (S 0xc9f); pushes only if the role owns any
          // Newer-build 29ee050459b0 ADD-SAFE panels; each pushes only if the role uses it (dormant for the mirror).
          for (const m of [gameplay.doiPhai, gameplay.honHoan, gameplay.lucLong, gameplay.thienPhu, gameplay.yuanpan, gameplay.vanBao, gameplay.squirrel]) m.login(ws);
          gameplay.inventory.qualities(ws);              // S1442: item quality colours (docs/ITEM-ASSETS.md)
          gameplay.equipSets.sync(ws);                   // S1214: combination-set counts, only when any is non-zero
          gameplay.welfare.login(ws);                    // Phúc lợi: count the login day, push the Hint dots
          // Once per socket, not per scene: enter() clears ws.ready on every transfer, so C2 comes again.
          if (!ws.loginDone) {
            ws.loginDone = true;
            gameplay.achievements.login(ws);             // silent catch-up of already-met achievements
            gameplay.feast.login(ws);                    // unclaimed red-packet reminder
          }
          send(ws,116,w=>{w.u32(r.id);appearance.write(w,r)});
          continue;
        }
        // C4 chat (u8 channel, str text): the client uses it for "Thường" (0) and "Thế giới" (1) only.
        // Other channel bytes are dropped so a forged packet cannot pose as a system or private line.
        if (id === 4) {
          let channel = b[p++],
            text = str().slice(0, 300);
          if (channel !== CHANNEL.near && channel !== CHANNEL.world) continue;
          events.emit("chat", ws, { channel, length: text.length });
          for (const peer of clients) {
            if (!peer.role) continue;
            // Same world key, so a private dungeon copy does not hear the shared scene or other copies.
            if (channel === CHANNEL.near && !(peer.role.scene === r.scene && (peer.entity?.place ?? peer.role.scene) === (ws.entity?.place ?? r.scene))) continue;
            send(peer, 108, (w) =>
              w.u8(channel).u32(r.id).str(r.name).str(text),
            );
          }
          continue;
        }
        // C390 chat (u8 channel, str target, str text): every other channel of the chat window.
        // `target` is the whisper recipient's name and empty otherwise.
        if (id === 390) {
          const channel = b[p++], target = str().normalize("NFC"), raw = str();
          if (p !== b.length) throw Error("chat length");
          events.emit("chat", ws, { channel, length: Math.min(raw.length, 300) });
          routeChat(ws, channel, target, raw.slice(0, 300));
          continue;
        }
        if (id === 3) {
          if (!ws.ready) continue;
          const x = b.readInt16BE(0), y = b.readInt16BE(2), scene = scenes.get(r.scene);
          if (x < 0 || y < 0 || x >= scene.w || y >= scene.h) continue;
          if (walkGuard && !walkGuard.stop(ws, x, y)) continue;
          r.x = x; r.y = y;
          world.move(ws.entity, x, y);
          for (const peer of world.observers(ws.entity))
            if (peer !== ws)
              send(peer, 106, (w) =>
                w
                  .u32(r.id)
                  .i16(r.x)
                  .i16(r.y)
                  .u8(b[4] || 0),
              );
          save();
        }
        if (id === 10061) {
          if (!ws.ready) continue;
          if (b.length < 5 || b[4] > 120 || b.length < 5 + Math.ceil(b[4] / 2))
            throw Error("walk length");
          let x = b.readInt16BE(0),
            y = b.readInt16BE(2),
            n = b[4],
            dx = [-1, 0, 1, 1, 1, 0, -1, -1],
            dy = [-1, -1, -1, 0, 1, 1, 1, 0];
          let s = scenes.get(r.scene);
          // Sanity only: a route that starts outside the scene is dropped silently (no S107).
          if (x < 0 || y < 0 || x >= s.w || y >= s.h) continue;
          for (let i = 0; i < n; i++) {
            let d = (b[5 + (i >> 1)] >> (i % 2 ? 0 : 4)) & 15;
            if (d > 7) throw Error("direction");
            x += dx[d];
            y += dy[d];
          }
          let body = b;
          if (walkGuard) {
            const ok = walkGuard.walk(ws, b);
            if (!ok) continue;
            if (ok.cut) { x = ok.x; y = ok.y; n = ok.n; body = ok.body; }
          }
          if (x >= 0 && y >= 0 && x < s.w && y < s.h) {
            r.x = x;
            r.y = y;
            world.move(ws.entity, x, y);
            for (const peer of world.observers(ws.entity))
              if (peer !== ws && n === 0) send(peer, 106, (w) => w.u32(r.id).i16(x).i16(y).u8(8)); // route cut to nothing
              else if (peer !== ws)
                send(peer, 105, (w) => {
                  w.u32(r.id).u16(gameplay.movementSpeed(ws));
                  w.parts.push(body.subarray(0, 5 + Math.ceil(n / 2)));
                });
            save();
          }
        }
        if (id === 10051) {
          let x = b.readInt16BE(0),
            y = b.readInt16BE(2),
            s = scenes.get(r.scene),
            t = s.trans?.find(
              (t) => Math.abs(t.x - x) <= 1 && Math.abs(t.y - y) <= 1,
            );
          const need = ws.ready && t ? levelNeeded(r, t.target) : 0;
          if (need) send(ws, 112, (w) => w.u8(1).str(`Cần đạt cấp ${need} để vào bản đồ này.`));
          else if (ws.ready && t && Math.max(Math.abs(r.x - t.x), Math.abs(r.y - t.y)) <= 1 && scenes.has(t.target)) {
            let dest = scenes.get(t.target),
              back = dest.trans?.find((t) => t.target === r.scene);
            world.remove(ws.entity);
            ws.entity = null;
            const from = r.scene;
            r.scene = t.target;
            r.x = back?.x || Math.floor(dest.w / 2);
            r.y = back?.y || Math.floor(dest.h / 2);
            enter(ws, "portal", from);
            save();
          }
        }
        } catch (e) {
          // A failed hello (e.g. the session store) still closes: without S114 the client retries.
          if (id === 1 || isProtocolError(e)) throw e;
          metrics.packetErrors++;
          events.emit("packet_error", ws, { packet: id, error: String(e?.message || e).slice(0, 200) });
          console.error("handler", id, e?.stack || e);
        }
      }
    } catch (e) {
      metrics.packetErrors++;
      events.emit("packet_error", ws, { packet: ws.lastPacket, error: String(e.message).slice(0, 200) });
      console.error("packet", e.message);
      ws.close(1002, "Malformed packet");
    } finally { pending--; pendingBytes -= data.length; }
    }).catch(() => { ws.close(1011, "Command processing failed"); });
  });
});
async function bootstrap() {
  if (process.env.MYSQL_URL) {
    sqlStore = require("./database/mysql.cjs").MysqlStore.connect(process.env.MYSQL_URL);
    db = await sqlStore.load();
    checkpoint.write = snapshot => sqlStore.write(snapshot);
  }
  if (events.enabled) checkpoint.onSaved = (ms, serializeMs) => events.saved(ms, serializeMs);
  if (fixFemaleSects(db.roles)) save();
  // Next to the state file; it has its own timer, so no game handler waits for it.
  economyLedger.start({ file: economyLedger.ledgerFile(store), roles: () => db.roles });
  if (process.env.REDIS_URL) {
    sessions = await require("./cache/redis-sessions.cjs").RedisSessions.connect(process.env.REDIS_URL, config.sessionTtlMs);
    portalSessions = sessions.scope("mct:portal:", config.sessionTtlMs, 32);
    rememberTokens = sessions.scope("mct:remember:", 30 * 24 * 3600 * 1000, 64);
    tickets = sessions.scope("mct:ticket:", 120000, TICKET_LENGTH);
  }
  const { JsonAccounts, MysqlAccounts } = require("./auth/accounts.cjs");
  accounts = sqlStore ? new MysqlAccounts(sqlStore.pool) : new JsonAccounts(() => db, save);
  portal = require("./auth/portal.cjs").createPortal({
    accounts,
    sessions: portalSessions, remember: rememberTokens, tickets, server: sv, roles: () => db.roles,
  });
  server.listen(Number(process.env.PORT || 3100), "127.0.0.1", () => {
    events.startSampler(clients);
    const port = process.env.PORT || 3100;
    console.log("Client local: http://localhost:" + port + "/choi/");
    if (admin.enabled) console.log("Trang quản trị: http://localhost:" + port + "/admin/" + (admin.open ? " (không cần mã, chỉ từ máy này)" : ""));
  });
}
bootstrap().catch(async () => {
  console.error("Khởi động thất bại: kiểm tra kết nối lưu trữ và các migration");
  clearInterval(pingTimer);
  clearInterval(autoTimer); clearInterval(mobSpeechTimer); clearInterval(checkpoint.timer);
  await sqlStore?.close(); await sessions.close?.(); process.exitCode = 1;
});

function shutdown() {
  if (draining) return;
  draining = true;
  clearInterval(pingTimer);
  clearInterval(autoTimer);
  clearInterval(mobSpeechTimer);
  gameplay.effects.close();
  gameplay.jump.close();
  const deadline = setTimeout(() => { for (const ws of clients) ws.terminate(); server.closeAllConnections(); }, 5000);
  deadline.unref();
  for (const ws of clients) ws.close(1001, "Server shutdown");
  server.close(async () => {
    cdnMisses.close();
    try { save(); await checkpoint.close(); } catch { process.exitCode = 1; console.error("shutdown save failed"); }
    finally { await economyLedger.close(); await events.close(); await sqlStore?.close(); await sessions.close?.(); clearTimeout(deadline); }
  });
  wss.close();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A local server for the H5 MMO client "Mộng Chí Tôn". The `client/` tree is a mirrored copy of the original web client. You don't edit it. `client-readable/` is the generated, readable copy of its JS (`npm run client:readable`), served by default; don't edit it by hand either. `server/` reimplements the game backend: an HTTP API, static/CDN serving, and a binary WebSocket protocol. Docs, comments and in-game strings are in Vietnamese. Keep new player-facing messages in Vietnamese.

## Commands

Run all commands from this directory (`mongchiton-runtime/`). CommonJS only (`.cjs`), no build step, no linter.

Requires Node.js ≥ 20. In production the server runs as the systemd service `mongchiton` behind nginx. It uses MySQL (characters, authoritative) and Redis (sessions), with credentials in `/etc/mongchiton.env`, never in git. Provisioning and configs live in `deploy/`; `deploy/setup-stack.sh` is idempotent. `server/storage/` is not tracked in git; locally it holds the JSON state when `MYSQL_URL` is unset. For experiments, run a separate instance with its own `PORT` and `STATE_FILE` and `MYSQL_URL=` `REDIS_URL=` empty, and don't touch the live DB. Write new docs in English. Don't put the production server's address, account names or other host-specific details in the repository: it is public.

```bash
npm ci
npm start                                  # http://127.0.0.1:3100/  (portal login; OPEN_LOGIN=1 for name-only dev login)
npm test                                   # node --test server/tests/*.test.cjs
node --test server/tests/jump.test.cjs     # single test file
node --test --test-name-pattern="respawn" server/tests/*.test.cjs   # filter by test name
curl http://127.0.0.1:3100/healthz
PORT=32180 STATE_FILE=/tmp/mct-staging.json node server/index.cjs  # isolated instance
```

- Integration tests use the `*.integration.cjs` suffix, so `npm test` skips them. Run them only against throwaway services: `MYSQL_TEST_URL=... node --test server/tests/mysql.integration.cjs`, and the Redis one the same way.
- `npm run db:migrate` (applies `server/migrations/*.sql` in order and tracks them in `schema_migrations`) and `npm run db:import` (copies JSON state into MySQL) both require `MYSQL_URL`.
- Env vars are listed in `.env.example`. Nothing loads dotenv automatically, so export them yourself. `TRAINING_DUMMY=1` enables the test dummy that many tests rely on.
- `server/README.md` mentions several scripts that aren't in this tree (`scripts/capture-*.cjs`, `download-missing-terrain.cjs`, `report-world-coverage.cjs`, `smoke-*.cjs`). What exists includes `server/scripts/{backup-state,client-data,decode-chunk,deobfuscate-client,verify-readable-client,fetch-assets,import-state,make-vip,migrate,set-password}.cjs`. `fetch-assets.cjs` replaces the terrain/asset downloaders (`--dry-run`, `--verify`).
- Runs on Windows too: `checkpoint.cjs` skips the directory fsync there (`EPERM`). Spawning tests that rely on `SIGTERM` must be skipped on `win32`, because `child.kill()` is a hard kill there. `run.sh`/`run.bat` in the repo root are the zero-to-local-run scripts. Keep them working on both OSes.

## Architecture

**Entry point:** `server/index.cjs` only requires `server/src/app.cjs`. That file owns everything at process level:
- HTTP routing: `/healthz`, the `/api/*` and `/lapi/*` JSON POST endpoints (login, role create/list, tickets), and `/data/scene/<id>.json` from `resolved-data/scene`.
- Static files. `/cdn/*` is served from `client/cdn-mct.tepaylink.vn/h5`. Missing files are fetched from the real CDN and cached to disk, unless `OFFLINE=1` (then 404 + `MISS`, no outbound request). The mirror is complete for build `7c1bebf98598`; keep it that way, since the server protocol depends on that build. Everything else comes from `client/h5.mongchiton.vn`. Text responses get the original absolute domains rewritten to local paths.
- The WebSocket at `/ws`, the 50 ms gameplay/auto tick, the 5 s ping, and graceful shutdown on SIGTERM/SIGINT (drain, then flush state).

**Wire protocol** (`network/codec.cjs`): frames are `u16 length | i32 packetId | body`, big-endian, and the length includes the 6-byte header. `Writer` builds outgoing bodies and `send(ws, id, fn)` in app.cjs writes the frame. `validate()` enforces exact body sizes per packet ID. If you add or change an inbound packet with a fixed size, update `validate()` too, because a size mismatch closes the socket. Packet IDs are the original client's numeric IDs (for example 1 hello/login, 2 scene ready, 3/10061 move/walk, 10051 portal, 200 cast, 102 enter scene, 103/104 AOI enter/leave, 110 HP update).

**Inbound dispatch:** each socket processes messages strictly in order through a promise chain. Packets go to `titles.handle`, then `ranking`, then `gameplay.handle(ws, id, b)`, and finally the core movement, portal and chat handlers inline in app.cjs. Every handler returns `true` when it consumes a packet. `gameplay/gameplay.cjs` is a factory that receives `{ send, clients, save, world, collision, scenes, roles, transfer }`. It wires up the subsystems (`combat/effects`, `combat/skill-runtime`, `movement/jump`, `monster-ai`, `auto`, `inventory`, `mounts`, `meridian`, `tasks`, `guild`, `social`, `pve-combo`, ...) and chains their `handle` methods. New features follow the same pattern: a module factory that takes deps and exposes `handle`, `login` and `tick`, registered in gameplay.cjs.

**World/AOI** (`world/world.cjs`): entities are `{ id, scene, x, y, peer?, actor?, write(w) }`. `world.add`, `move` and `remove` fire enter/leave callbacks that send packets 103/104 to observers. `world.observers(entity)` gives you the broadcast set. Entities are grouped by `world.key(e) = e.place ?? e.scene`: dungeon copies (`gameplay/instances.cjs`) share a scene id on the wire but have their own place key. Anything that asks "are these two in the same place" (PvP, trade, drops, scene chat) must compare place keys, not just `role.scene`. Monsters respawn with a full leave/enter cycle, not a revive packet, because the client deletes corpses after 3 seconds.

**State and persistence:** the in-memory `db = { roles: [], next }` is the source of truth. A role object is both the saved character and `ws.role`. Mutate it, then call `save()`, which marks the `persistence/checkpoint.cjs` checkpoint dirty. The checkpoint writes on an interval, either to `STATE_FILE` (default `server/storage/state.json`, with backups in `storage/backups/`) or to MySQL when `MYSQL_URL` is set. MySQL is then authoritative and uses revision checks against stale writers. Sessions live in memory, or in Redis when `REDIS_URL` is set. Don't add Redis or DB I/O to movement or combat handlers.

**Data:**
- `resolved-data/` holds world data captured from the original game: scenes (`scene/*.json`, with `w`, `h`, `npcs` and `trans` portals), terrain collision maps (`map/`, VMAP format), monsters and spawn spots, tasks, mall and mounts, plus `volamcm/` reference packs.
- `server/data/` holds skill, mount, meridian and task catalogs.
- `server/config/resources.json` is the client resource-decryption key returned at login.

**Auth** (`src/auth/`): players register at `/dang-ky/` (`server/public/dang-ky.html`) and log in through the original portal against `/lapi/*` (`portal.cjs`). The portal issues a single-use ticket, which the game redeems at `/api/login {ticket}`. Name-only `/api/login` works only with `OPEN_LOGIN=1`, so spawning tests must set it. Response shapes, token formats (32-hex session, 64-hex remember token, `v1.` ticket) and the absolute `portal`/`page`/`http` URLs are dictated by the client. To read a client chunk, open its readable copy in `client-readable/v/7c1bebf98598/src/` (plain strings, formatted, proven equivalent by `npm run client:verify`) rather than guessing; decode the mirror's string table only for a chunk not covered there (`docs/CLIENT-CHUNKS.md`).

**Admin** (`src/admin/`): `/admin/` page (`server/public/admin.html`) and `/admin-api/*`, off unless `ADMIN_TOKEN` (≥ 16 chars) or `ADMIN_LOCAL=1` (no token; `run.sh`/`run.bat` set it; also requires a localhost `Host`, ignored with `ADMIN_REMOTE=1`), loopback clients only unless `ADMIN_REMOTE=1`. Every API call needs the `X-VLCM-Admin: 1` header (CSRF guard). `actions.cjs` holds pure, validated edits (each `{ run, live }`); `http.cjs` applies them to the live role, calls `save()` + `checkpoint.flush()`, then refreshes an online client (`live`) or closes its socket with 4000 so it re-logs. New character edits belong in `actions.cjs`, with error messages in Vietnamese via `AdminError`. The page builds DOM with `textContent` only: character names are player input. Server settings (drop rates, Sóc Báu, welfare, giftcodes, other LOCAL balance files) are edited through `src/config/` (`store.cjs` overrides in `server/storage/config/`, applied in place; `registry.cjs` whitelist; `validate.cjs`); see docs/ADMIN-CONFIG.md. A module that derives caches from an editable config must rebuild them in `store.onChange`.

**Data fidelity rule (from the README):** monster names, cfgIds, models, levels, HP and spawn spots must come from observed original data. Don't invent monsters or substitute an unverified model for a map. Spawns go only on walkable tiles. EXP, coin rewards, the 5 s respawn, level progression, drop tables (`data/drop-rules.json`) and dungeon limits/rewards (`data/instances.json`) are local rules, not original tables. Quests: the publisher's real **507-quest table is now the base catalog** (`server/data/tasks.json`), with `4010` (Tỉnh Mộng) first and `source:'publisher'`; the earlier authored story chain and dailies are kept beneath it and stay `source:'local'` (identify authored quests by source, not id range — the publisher table also uses 5000+/6000+ ids). `tasks.cjs` documents the catalog schema; any invented quest must be marked local. Of the 507, **438 resolve to a field spawn**; the other **69 target elite/instance monsters that neither the training catalog nor volamcm place in the field**. Those 69 are still completable: `quest-spawns.cjs` spawns the target on accept at the objective point when the player is on that scene (beside the player otherwise), and its `DEFAULT_VERIFY` falls back to the operator-supplied play.volamcm.com reference models (`resolved-data/volamcm/monster-models.json`, provenance kept in its `source.json`) for name/model/HP, with the level taken from the quest itself — only the spawn position is local, and its HP is capped (LOCAL, user decision) at 10x the field monsters of its level so one player can finish it. So all 507 are finishable and no monster stats were invented. `resolved-data/publisher/tasks-report.json` records the field-spawn split; `scripts/volamcm-import-tasks.cjs` (`convert`/`unresolved`) is the field resolver. Guards give no EXP or coin. `reference-packs.test.cjs` and `monsters.test.cjs` enforce this.

**Newer subsystems worth knowing before you edit:**
- Item records: write any item instance with `inventory.writeInstanceTail(w, it)` (stars/opts/gems/innate/ascend tail). `economy-wire.writeRecord` (trade/mail/stall) already does; a hand-rolled tail drops forge state.
- Local catalog items (no captured record) live in the `localDefs` list in `inventory.cjs`; give them a comment saying which fields are sourced and which are local.
- Client JS (`/cdn/v/7c1bebf98598/src/**.js`) is served from `client-readable/` (`CLIENT_READABLE=0` serves the obfuscated mirror). After the mirror gains or changes a chunk, run `npm run client:readable` and commit the tree with its `manifest.json`; `readable-client.test.cjs` fails until then. Every text response gets `no-cache` + an ETag of the served bytes.
- `src/client-patches.cjs`: exact-string, serve-time patches of client files, keyed by the mirror path, matched against the served form (readable by default; a patch may set `variant`). Never edit `client/` or `client-readable/`. The list holds the full kungfu-name patches (Độc Cô Cửu Kiếm, Giáng Long Thập Bát Chưởng) and the self-play fixes `selfplay-row-revive`, the `selfplay-side-*` "Nhiệm vụ phụ" row, `selfplay-reach-step`, `selfplay-catch-step`, `selfplay-catch-act`, `trochien-train-fallback` and `trochien-train-giveup` (docs/FEATURE-UNLOCKS.md). Off with `CLIENT_PATCHES=0`. `src/mobtalk.cjs` + `src/assets/resenc.cjs` re-encrypt a merged `data/mobtalk.json`/`mobs.json` the same way; off with `MOBTALK_EXTRA=0`.
- `world/scene-layers.cjs`: optional extra scenes/terrain (`SCENE_LAYER_DIR`, `SCENE_MAP_LAYER_DIR`); the base 144 scenes never change.
- NPC menu function rows (S320) come from `data/npc-menus.cjs`: captured `resolved-data/captured/npc-menus.json` first, the local `data/npc-functions.json` as fallback (docs/NPC-FUNCTIONS.md). The Thủ Khố depot is `gameplay/depot.cjs`.
- `gameplay/unlocks.cjs` sends the S1190 feature list; a panel that "needs a quest" is usually a feature id left closed there.
- Dungeon floors with no verified monsters borrow real monsters from earlier floors (`instances.json` `floorMonsters`, `borrowRamp`), a deliberate user decision recorded as local.
- Newer-build (29ee050459b0) modules must stay dormant for the mirrored client: push their S-packets only when the role uses the feature.
- `CDN_MISS_LOG` records missing `/cdn` paths at runtime; spawning tests should point it at a temp file.

## Tests

Tests use `node:test` with `node:assert/strict`. Many are black-box tests that spawn `server/index.cjs` on a fixed high port with a temporary `STATE_FILE`, `MYSQL_URL=''` and `REDIS_URL=''`. They then speak the binary protocol over `ws`; see `multiplayer.test.cjs` for the frame and hello helpers. Pure modules are tested by calling their factories directly with stub `send` and `world`. Give a new spawning test its own unused port.

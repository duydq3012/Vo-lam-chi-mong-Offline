# Quái & đồ rơi theo nhiệm vụ — quest spawns & quest drops

Server module: `server/src/gameplay/quest-spawns.cjs`. There is **no client packet** for this: the
client has no quest-spawn message. A quest spawn is an ordinary monster actor — the same S103 AOI row
and combat path `gameplay.dummy` produces — so nothing new rides the wire and nothing new is added to
the kill path.

## Quest spawns

When a player holds a **kill** (kind 1) or **collect** (kind 3 with a `drop.monsters` source)
objective whose target monster is **not already live on the current scene**, the server spawns that
monster on a walkable tile, visible to that player only, and removes it when the quest ends (count
met, hand-in, abandon), the player leaves the scene, or logs out.

- **Where.** At the objective's own `x`,`y` when the player is in the objective's scene: the client's
  self-play walks there and starts auto-fight, so that is where the target has to be. A solid or
  occupied tile moves it to the nearest free walkable one (up to 12 tiles). With no point, or nothing
  free around it, the spawn appears next to the player instead (up to 7 tiles).

- **Scene gate.** A spawn is only created when the player stands on the objective's `sceneId` (where a
  kill or collect actually counts — `tasks.cjs event()` ignores kills on the wrong scene). The authored
  local quests never need it (`story-tasks.test.cjs` asserts their targets are monsters of their own
  scene); publisher quests that target elite monsters with no field spawn do.
- **Data fidelity.** Only monsters with captured data (name / model / maxHp, from
  `resolved-data/original-monsters.json`) are ever spawned, through `monsters.rewards` for the local
  EXP/coin formula. A target with no verified data is skipped — never invented.
- **HP cap (LOCAL, user decision).** A quest spawn is fought alone, but many source HP values are dungeon
  or group bosses (Quách Phù 1,476,001 at a level-60 quest). Its HP is capped at 10 times the median HP
  of the field monsters within 5 levels (`HP_CAP_FACTOR`, `LEVEL_WINDOW` in `quest-spawns.cjs`), e.g.
  79,500 at level 60. A spawn weaker than the cap keeps its own HP; field monsters are not affected.
- **Per-player visibility.** The spawn's entity carries `private = <owner player entity>`. `world.cjs`
  `show()` was given one additive, backward-compatible guard: an entity whose `private` is set is added
  to that one observer's visible set only, so it stays out of everyone else's AOI, combat targets and
  `observers()`. No existing entity sets `private`, so normal spawning, AOI and the `entity.place`
  dungeon model are untouched (`world.test.cjs` covers the guard).
- **Ids** use a dedicated range `1_800_000_000 .. 1_899_999_999`, clear of normal monsters
  (`10_000_000+`), players and ground items (`1.9e9+`).
- **Lifecycle.** The spawn is a normal actor, so killing it runs the ordinary
  `gameplay.killed → tasks.event + drops.killed` path (quest progress, EXP, loot) and the ordinary 5 s
  respawn while the quest is still active. On cleanup the entity is removed from the scene's actor map
  and the world; if a pending respawn timer re-adds it, its `private` is flipped to a sentinel (nobody
  sees it) and a short sweep takes it back out.

## Quest drops

Quest drops already exist in the project and are driven entirely by `server/data/tasks.json`'s
objective `drop` field (`{ "monsters": [cfgId…], "chance": 0..1 }`).

Two publisher collect objectives have no captured drop and no seller, so their drop is a **local rule**
(marked `"source": "local"` in the data). The item, monster and objective point are captured data:

| quest | item | dropped by | chance |
|---|---|---|---|
| 16227 | 20213 Bảo Lam Quán | 1700 Thích Khách Giang Hồ (field spawns in 20013) | 0.5 |
| 17843 | 20025 Hàn Ngọc Sàng | 1800 Cơ Quan Hung Thú (quest spawn in 20018, also the quest's kill target) | 1 |

Quests 601/602 (items 3004/3005, no scene) are still not completable: their text says to buy the hammers
in the mall, and the captured mall does not sell them.
 `tasks.cjs event()` rolls the
collect item for the player who lands the kill of a named monster, at the configured chance, on the
objective's scene — see `tasks.cjs` and the `story-tasks.test.cjs` end-to-end case. A quest spawn
simply feeds that same mechanism: kill the spawned monster and the collect item rolls for the questing
player. This task did not rewrite that into a competing ground-item path: the kill hook
(`gameplay.killed`) is append-only, `event()` has no corpse position to place a ground item at, and the
existing grant-on-kill behaviour is locked by `tasks.test.cjs` and `story-tasks.test.cjs`.

## Wiring

`quest-spawns.cjs` is a factory wired in `gameplay.cjs` (constructed with `actors`/`placeKey`/the task
`definitions`, `tick` appended to the per-player tick, exported). `app.cjs` calls `questSpawns.logout`
on socket close. No codec change (no wire packets).

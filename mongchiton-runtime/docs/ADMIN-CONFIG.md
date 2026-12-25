# Admin: server settings

The admin panel (`/admin/`, tab "Cấu hình server") edits the LOCAL balance files in `server/data/`
without touching git and, for most of them, without a restart.

## How it works

- Defaults stay in `server/data/<name>.json` (tracked). An edit is saved as an override in
  `<config dir>/<name>.json`. The config dir is `CONFIG_DIR`, else `config/` next to the state file
  (`server/storage/config/` by default; an isolated instance with its own `STATE_FILE` gets its own).
  `server/storage/` is untracked, so `git pull` never overwrites settings. Include it in backups.
- `server/src/config/store.cjs` applies an override by replacing the content of the object that
  `require()` returned for the default file, in place. Modules that read fields at call time see the
  change immediately. Modules that derive caches register `store.onChange(name, fn)`:
  `drops.cjs` (band and excluded indexes), `squirrel.cjs` (usable pools), `welfare.cjs` (tier lists,
  giftcode map).
- `server/index.cjs` calls `store.init()` before loading the game, so configs marked `live: false`
  (module-level constants) take effect at the next restart. Unit tests never call `init()` and see
  the defaults.
- Every save keeps the replaced version in `<config dir>/history/<name>-<ms>.json` and appends a line
  to `<config dir>/audit.log`. "Về mặc định" deletes the override (also kept in history).

## Editable configs

`server/src/config/registry.cjs` is the whitelist. Captured data (quests, skills, scenes, the item
catalog, Đan Điền/Cảnh Giới tables) is not editable.

| live | configs |
|------|---------|
| yes | drop-rules, drop-tables, squirrel, welfare, giftcodes, equip-upgrade, mount-rules |
| restart | instances, biguan-rules, feast-rules, kungfu-rules, pk-rules, solo-rules, voice-rules, amulet-rules, yuanpan, van-bao, luc-long, thien-phu, hon-hoan, party-change, local-shop-items, huashan |

## Validation (`server/src/config/validate.cjs`)

A value must keep the default's shape and top-level keys. Generic rules over the whole tree: reward
rows (`id`/`itemId` with `count`/`weight`) and `sect` maps name catalog items (or ids the default
already uses); `*chance` in [0, 1] unless the default counts per 10000; `weight` ≥ 0; `count` ≥ 1 or
`[lo, hi]`; `minLevel` ≤ `maxLevel`. Specific: drop tiers `maxPerKill` 1–50; every Sóc Báu box keeps
≥ 16 distinct usable prizes (the panel shows 16 cells); giftcodes are 3–32 chars, unique ignoring
case, with optional `expires` (YYYY-MM-DD, last valid day) and `maxUses` (accounts, server-wide).
Item `name` fields are refreshed from the catalog on save.

## API (`/admin-api/`, same auth as the rest of the panel)

| method | route | |
|--------|-------|--|
| GET | `config` | list with `overridden`, `live`, last change |
| GET | `config/:name` | `value`, `defaults`, `history`; giftcodes add `usage` |
| POST | `config/:name` `{value}` | validate, save, apply; 400 with `errors` |
| POST | `config/:name/check` `{value}` | validate only |
| POST | `config/:name/reset` | back to the default |
| GET | `config/:name/history/:at` | an older version (load it, then save to restore) |
| POST | `config/drop-rules/simulate` `{level, kills, boss, party}` | roll the saved drop tables N times |

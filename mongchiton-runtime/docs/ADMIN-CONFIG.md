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
| yes | drop-rules, drop-tables, equip-quality, squirrel, welfare, giftcodes, equip-upgrade, mount-rules, economy, bot-market |
| restart | instances, biguan-rules, feast-rules, kungfu-rules, pk-rules, solo-rules, voice-rules, amulet-rules, yuanpan, van-bao, luc-long, thien-phu, hon-hoan, party-change, local-shop-items, huashan |

`equip-quality` (LOCAL) colours equipment when a monster or chest drops it; a catalog colour (level 1-20 gear blue, level 40 gear green) is the floor, so a roll below it lands on it and the weights mean the same at every level:
relative weights `normal` / `boss` (white 70/30, blue 22/40, green 7/22, purple 1/8) and `lines`, the
extra attribute lines per colour (white 0, blue 2, green 4, purple 6; only green = 4 is from the
original; at most 7). Line types and values are the Tẩy luyện ones in `equip-upgrade`. Bought, quest,
giftcode and admin-given items stay at catalog colour. The `drop-rules` simulator shows the colour
shares and sample pieces.

`mount-rules` (LOCAL) `qualityRates` is the success chance (%) of raising a mount's quality one step
in the "Tăng cấp thú cưỡi" panel: Thường→Tốt, Tốt→Hiếm, Hiếm→Thần (default 60 / 30 / 10). Each Đá May
Mắn added gives `qualityLuckyBonus` % and each earlier failure at the same step `qualityFailBonus` %
(reset on success), capped at 100. Each step up lifts the four potential caps by `qualityPotStep` %
of the breed's captured caps (default 25) and rolls each potential between its current value and the new
cap, the "Tiềm lực mới" range the panel shows. A failure still spends the Tư Chất Đơn, copper and Đá May Mắn. The
panel shows the current chance. Lĩnh ngộ (the client tooltip's rule, LOCAL rates): above `savvySkillFrom` savvy (default 60) a
successful "Tăng ngộ tính" teaches one new mount skill with `savvySkillRate` % (default 20) plus `savvySkillStep` %
per savvy point above the threshold (default 1), and a grade-up with `gradeSkillRate` % (default 2). A mount with 3
or more skills replaces a random old one instead with `forgetSkillRate` % (default 30), and always at `maxSkills` (8).

## Economy: tax and the "Kinh tế" page (LOCAL)

`economy` holds `stallTax` and `tradeTax` (0–1, default 0.05), the alert thresholds
`alerts.hourlyGainCopper` and `alerts.transferCopper` (0 turns an alert off) and
`botAccountPrefixes` (an account named prefix + at least 3 digits is flagged as a load-test bot).
Edits apply at once.

- Tax is `floor(amount × rate)`, so at 5% a payment under 20 copper is free.
- Stall: the buyer pays the listed price, the seller gets the price minus tax and is told by a notice
  (online) or in the sale mail (offline). The stall's sale log still shows the listed price.
- Trade: offered copper arrives minus tax; the receiver gets a notice.
- Only copper is taxed, not tpoint. Mail has no player-to-player copper (the client cannot compose
  mail), so there is no mail tax. Wedding red packets (lì xì) are player-to-player copper too: they
  are counted on the page but **not** taxed.

The ledger (`server/src/monitoring/economy.cjs`) is always on and independent of `EVENT_LOG`. It
buckets copper created (by source), destroyed (by sink, tax included) and moved between players per
server-local day, keeps 30 days and writes `economy-ledger.json` next to the state file every
30 seconds and at shutdown (include it in backups; a hard kill loses up to 30 seconds). Holdings are
bag plus depot copper; guild funds are never paid back out, so donating to one counts as destroyed. A
change that no code path reports is booked as `other` by comparing holdings. The hourly-gain list is
kept in memory only and starts empty after a restart; copper granted from the admin panel is not
counted in it.

## Economy: item rules (LOCAL)

Also in `economy`, applied at once:

- `salePriceOverrides` (`{ "<item id>": copper }`): NPC sale price of one unbound unit, replacing the
  catalog's; a bound unit sells for half. Default: Đĩnh Sắt (9318) at 50,000 (catalog: 1,760,000).
  NPC selling, Trợ Chiến auto-sell, the item definition sent to the client and the "nhận được N vạn
  đồng" description use it. An online client keeps the old definition until it logs in again.
- `giftcodeMinLevel` (20; 0 = no limit): character level needed to redeem a giftcode.
- `maxItemStat` (1,000,000): equipment whose attack, defence, hp, mp, sp, crit or dodge reaches it is
  broken test gear. Admin give-item and gear sets, bot seeding, giftcode redemption and saving the
  giftcodes, welfare, squirrel or yuanpan configs refuse it.

Fixed rules (`server/src/gameplay/item-rules.cjs` and the reward modules):

- Đĩnh Sắt handed out by the server (rewards, drops, admin and bot grants) is always bound. A mall
  purchase with tradable tpoint and pieces already in saved bags stay as they are.
- Giftcode, welfare (check-in, online box and gifts, login days, năng động chests, newbie mails) and
  achievement rewards are bound. Giftcode tpoint is paid as bound tpoint (`wallet.locked`), which
  only the mall's bound-tpoint tab spends.

The "Kinh tế" page lists every time a character receives Đĩnh Sắt or tpoint from another player
through trade or a stall (who, from whom, how much, when; the last 100, kept in the ledger file).
Players cannot send each other mail, so mail has no such entry.

An `economy` override saved before a key existed takes the default for that key.

## Bots and the "Bot" page (LOCAL)

The page manages the load-test bots (accounts matching `economy.botAccountPrefixes`, see
docs/LOAD-TEST.md). Nothing about it reaches players.

`bot-market` is the plan the bots poll: `paused`, `maxListingsPerBot` (default 8) and `items`, each
`{ id, target, price, maxPerBot }`: `target` listings of the item to keep on the market over all bots,
`price` in copper per unit (at least 1), `maxPerBot` listings per bot (default 2). Ids must be in the
item catalog and unique; all numbers are whole and not negative. There is no tpoint price: bots sell
for copper only. Edits apply at once.

- **Seed** grants `count` units (at most 10,000), unbound, split over `bots` random bots (default
  `min(count, 5)`), online ones first; a bot whose bag cannot take its share is skipped. `quality`
  (equipment only: 1 white, 2 blue, 3 green, 4 purple) sets the piece's colour and rolls that colour's
  extra lines from `equip-quality`. The ledger counts the units under `days[].items.seed`.
- **Recall** takes bot stall rows off the market (all, or one item's). Stock returns to the bag, or by
  mail when the bag is full. Bots list again unless the plan is paused or no longer asks for the item.
- **Sold to players** counts units real players bought from bot stalls: today (`days[].botSales` in the
  ledger) and a running total.

## Leveling pace (LOCAL)

`leveling` (`server/data/leveling.json`) sets how fast characters level. No level EXP table was captured from the original game, so the curve is derived from a play-time target: with the defaults a player who grinds monsters of their own level reaches level 120 after 30 days of 6 hours (180 hours) and level 200 after about 93 days.

- `pace.targetLevel`, `pace.days`, `pace.hoursPerDay`: the target. Cumulative hours to level L are `days × hoursPerDay × ((L-1)/(targetLevel-1))^shape`.
- `pace.shape`: how back-loaded the curve is (higher = faster early levels, slower late ones).
- `pace.killsPerHour`, `pace.monsterShare`: one hour at level L is worth `killsPerHour` kills of a level-L monster (EXP `35 + 15 × L`), divided by the share of EXP that comes from monsters.
- `questCapMinutes`: one quest pays at most this many minutes of grinding at the quest's level. The publisher quest table gives up to 200,000,000 EXP; uncapped, one quest jumped a character to level 200.
- `pillCapMinutes`: one EXP pill (Tu Đơn, Hộp Kinh Nghiệm, Lệnh Ân Sư) pays at most this many minutes of grinding at the user's level. Their catalog values (10,000 to 1,000,000,000) were made for the original curve; quest rewards alone held more pill EXP than the whole curve to level 40.
- `sourceMultiplier`: scales EXP per source: `monster`, `quest`, `activity` (dungeons, arena, events), `afk` (Bế Quan, Hoa Sơn), `feast`, `mentor`, `pill` (EXP pills) and `other`.
- `maxLevel` stays 200.

The editor has a "Xem trước tiến độ" button (`POST /admin-api/config/leveling/simulate` with `{ pace }`): hours, days, EXP and kills for milestone levels under the pace being edited, nothing saved. Edits apply live; characters keep their level and EXP.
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
| GET | `economy` | `days` (newest first), `totals`, `top` (20 richest), `stall` (average listed price per piece), `tax`, `alerts` |
| GET | `bots` | `bots` (bag, stall), `items` (held, listed, `averagePrice`, `soldToday`, `soldTotal`), `totals` |
| POST | `bots/seed` `{itemId, count, quality?, bots?}` | hand stock to bots; returns `given` and `missing` |
| POST | `bots/recall` `{itemId?}` | take bot stall rows off the market; returns `rows`, `mailed`, `from` |
| GET | `config` | list with `overridden`, `live`, last change |
| GET | `config/:name` | `value`, `defaults`, `history`; giftcodes add `usage` |
| POST | `config/:name` `{value}` | validate, save, apply; 400 with `errors` |
| POST | `config/:name/check` `{value}` | validate only |
| POST | `config/:name/reset` | back to the default |
| GET | `config/:name/history/:at` | an older version (load it, then save to restore) |
| POST | `config/drop-rules/simulate` `{level, kills, boss, party}` | roll the saved drop tables N times |

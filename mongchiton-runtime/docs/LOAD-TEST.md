# Load testing: server side

The bot client lives in `server/loadtest/`. This page covers what the server provides for it.
Bot accounts and characters use the name prefix `lt` (`lt001` … `lt100`).

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `EVENT_LOG` | unset (off) | Path of the JSONL event log. |
| `EVENT_LOG_MAX_MB` | `200` | When the next write would pass this size the file is renamed to `<file>.1`, replacing the older one. |
| `EVENT_LOG_SAMPLE_MS` | `5000` | Interval of the `metrics` lines. |
| `LOADTEST_KEY` | unset (off) | At least 16 characters. A `/lapi/*` or `/api/*` request with header `X-Loadtest-Key` equal to it skips the registration, login and ticket rate limits and does not count towards them. |

`LOADTEST_KEY` is a secret: keep it out of the repository and unset it after the test. The server never
logs it. It does not change `MAX_CONNECTIONS` (500), `PACKET_RATE` or `PACKET_BURST`, and it does not
affect limits set in nginx.

## Market plan endpoint

`GET /lapi/loadtest/market-plan` with header `X-Loadtest-Key`. Without a valid key, or with
`LOADTEST_KEY` unset, it answers 404. The plan is the `bot-market` config, edited on the admin "Bot"
page (docs/ADMIN-CONFIG.md).

```json
{ "paused": false, "maxListingsPerBot": 8,
  "items": [{ "id": 900001, "target": 10, "price": 25, "maxPerBot": 2 }],
  "listed": { "900001": 4 }, "updatedAt": 1798200000000 }
```

`price` is copper per unit. `listed` counts the stall rows (not units) all bots have now, per item id;
an item with none is absent. `updatedAt` is the time (epoch ms) the response was built.

## Event log

Lines are buffered and appended asynchronously about once a second, and flushed on a graceful shutdown
(`SIGTERM` / `SIGINT`). A hard kill loses up to the last second. If the disk cannot keep up, lines are
dropped and counted in `metrics.dropped`. The file holds player IP addresses and user agents: treat it as
personal data. Chat text is never recorded.

Every line has `t` (epoch ms) and `ev`. Lines about a character also have `role` (id), `name`, `account`,
`scene`, `x`, `y`.

| `ev` | Extra fields |
|---|---|
| `login` | `level`, `ip`, `userAgent` |
| `logout` | `code`, `reason` (WebSocket close), `seconds`, `packetsTotal`, `packets` (`{packetId: count}`) |
| `role_create` | `ip`, `party`, `head` |
| `scene` | `from`, `to`, `via` (`login`, `portal`, `teleport`, `instance`), `place` (dungeon copy) |
| `death` | `killer`, `killerName`, `mode` (0 field, 1 assassination, 3 duel) |
| `revive` | `mode` (`here`, `town`), `paid` |
| `kill` | `cfgId`, `monster`, `level`, `exp`, `copper` |
| `player_kill` | `victim`, `victimName`, `mode` (the line is the killer's) |
| `level_up` | `level`, `from` |
| `quest_accept`, `quest_abandon` | `quest`, `questName` |
| `quest_progress` | `quest`, `questName`, `counts`, `need` |
| `quest_complete` | `quest`, `questName`, `exp`, `copper` |
| `item` | `action` (`grant`, `pickup`, `use`, `sell`, `buy`), `item`, `count`, `source`; `copper` / `tpoint` when money moved |
| `money` | `copper`, `gold`, `locked`, `dCopper`, `dGold`, `dLocked` |
| `chat` | `channel`, `length` |
| `team` | `action` (`create`, `invite`, `apply`, `join`, `leave`, `kick`, `leader`), `team`, `target`, `size` |
| `guild` | `action` (`create`, `apply`, `join`, `donate`, …), `guild`, `guildName` |
| `friend` | `action` (`request`, `add`, `remove`, `block`, `unblock`), `target` |
| `trade` | `action` (`request`, `accept`, `cancel`, `complete`), `with`; on complete `items`, `copper`, `gold` offered by this side |
| `rate_limit` | `reason` (`packet_rate`, `queue_full`, `slow_consumer`), `packets` |
| `packet_error` | `packet` (id), `error` |
| `metrics` | see below |

`item.source` is one of `drop`, `bag`, `shop`, `mall`, `restock`, `stall`, `quest`, `quest_drop`, `mail`,
`mount`, `mentor`, `wedding`, `huashan`, `yuanpan`, `squirrel`, `welfare`, `achievement`. Admin edits, the
depot and a few systems that write the bag directly are not recorded. Money has no single place where it
changes, so `money` is the net change of an online character since the previous sample.

`metrics` fields (window = since the previous sample):

- `connections`, `ready` (in a scene)
- `rss`, `heapUsed` (bytes), `cpuPct` (process CPU, 100 = one core)
- `loopP50Ms`, `loopP99Ms`, `loopMaxMs`: event-loop delay. It includes the 10 ms probe interval (and the
  OS timer granularity), so an idle server does not read 0.
- `ticks`, `tickAvgMs`, `tickMaxMs`: the 50 ms gameplay tick
- `packetsInPerSec`, `packetsOutPerSec`, `topPackets` (10 busiest inbound ids, `{id: count}`)
- `saves`, `saveAvgMs`, `saveMaxMs`, `serializeMaxMs` (the blocking `JSON.stringify` of a checkpoint)
- `packetErrors`, `rateLimited`, `backpressure` (totals since start), `dropped` (log lines lost)

## Removing the bots afterwards

JSON state only (the script refuses to run when `MYSQL_URL` is set). Stop the server first: a running
server would write the removed rows back.

```bash
node server/scripts/loadtest-cleanup.cjs                      # dry run, prefix lt
node server/scripts/loadtest-cleanup.cjs --prefix lt --yes    # back up, then remove
```

`STATE_FILE` or `--state <file>` selects the file. It removes matching accounts and their characters,
takes them out of friend and block lists, PK records, mentor and marriage links and guilds (a guild whose
leader is removed goes to another member, or disappears when none is left). The backup is
`<state file>.backup-<time>`.

**Every account starting with the prefix is removed.** Real players can pick names such as `ltuan`: read
the dry run, which warns about names that are not the prefix followed by digits, and use a longer prefix
if one shows up.

## Bots

`server/loadtest/run.cjs` runs bot players over the same HTTP and WebSocket protocol as the client. It
reads scenes, collision maps, monster spots and item kinds from this checkout, so run it from the same
revision as the server under test.

```powershell
$env:LOADTEST_PASSWORD = '<password for all bot accounts>'
$env:LOADTEST_KEY = '<same value as on the server>'   # optional
node server/loadtest/run.cjs --base https://<server> --count 100 --ramp 120 --duration 1800
```

| Option | Default | Meaning |
|---|---|---|
| `--base` | `http://127.0.0.1:3100` | Server origin. `https` gives `wss`. |
| `--count`, `--prefix`, `--first` | `10`, `lt`, `1` | Accounts and characters `lt001`, `lt002`, … |
| `--auth` | `portal` | `portal`: register or log in, ticket, `/api/login`. `open`: name only, for `OPEN_LOGIN=1` servers. |
| `--ramp`, `--duration` | `30`, `300` | Seconds. The duration includes the ramp. |
| `--mix` | `newbie:35,farmer:25,wanderer:10,social:15,churn:10,idle:5` | Scenario weights, split exactly over the bots. |
| `--seed` | `1` | Same seed, same scenario assignment and choices. Timing still depends on the network and the server. |
| `--pace` | `1` | Multiplier on human pauses. Below 1 is busier. |
| `--out` | `loadtest-logs/<timestamp>` | Log directory (ignored by git). |
| `--log-packets` | `important` | `all`, `important` or `none`. Packet counts and sizes are summed in every mode. |
| `--market-budget` | `200000` | Copper a day that all bots together may pay real players for stall stock; `0` never buys from players. Env `LOADTEST_MARKET_BUDGET`. |
| `--market-player-cap` | budget / 4 | Of that, at most to one player a day. Env `LOADTEST_MARKET_PLAYER_CAP`. |
| `--market-item-cap` | budget / 5 | Of that, at most for one kind of item a day. Env `LOADTEST_MARKET_ITEM_CAP`. |

Without `LOADTEST_KEY` the portal allows 5 new accounts per IP per hour. Ctrl+C logs every bot out and
writes the summary; a second Ctrl+C quits at once.

Scenarios: `newbie` follows the quest chain and grinds when it waits; `farmer` grinds a map fit for its
level and buys potions; `wanderer` uses portals, talks to NPCs and opens panels; `social` chats, adds
friends, forms teams and trades with other bots; `churn` plays 1–5 minutes, logs out and returns; `idle`
stands in town; `merchant` keeps a stall (bày bán) open in town.

`merchant` (`server/loadtest/stall.cjs`) names its stall, lists 3–8 rows of unbound items it owns (potions
above a reserve of 10, drops, spare gear), restocks by hunting or buying potions, claims the mail that
expired stock comes back in, and shops at the market. Stalls stay on the market while their bot is
offline. A bot is recognised as a bot once it has been online (remembered in `market.json`); until then
its stall counts as a player's.

#### The bots' market rules

The bots act as a market maker, so that they do not distort the players' economy. Prices are in đồng
only.

- **Value** of a stack: the shop value of one item (the larger of the sale price and 70 % of the buy
  price; twice the sale price without a buy price; level-based with neither) times the count. Each
  colour above white doubles it for equipment.
- **Listing:** after the stall tax the seller keeps the value plus 2–10 % (a fixed share per item, with
  ±1 % per bot), so one item has about one price across the market. The tax is `stallTax` from the
  admin override or `server/data/economy.json` (a fraction, `0.05` = 5 %), else 5 %. A stack that
  would need more than 500,000 is not listed, never listed cheaper.
- **Buying from bots:** up to 1.6 times the value.
- **Buying from real players:** only at or below the value (white goods also at most the shop's price),
  as floor support: about 5 % of market visits, at most one purchase per session, out of the daily
  budget and its per-player and per-item caps (above). The day is the Vietnamese one. A buy that got no
  answer stays counted against the budget.
- Bots give nothing to players: they trade only with bots.

#### The operator's market plan

With `LOADTEST_KEY` set, each bot process reads `GET /lapi/loadtest/market-plan` (header
`X-Loadtest-Key`) at start and then about every 2 minutes (`server/loadtest/plan.cjs`):

```json
{ "paused": false, "maxListingsPerBot": 8,
  "items": [{ "id": 1003, "target": 20, "price": 500, "maxPerBot": 2 }],
  "listed": { "1003": 7 }, "updatedAt": 0 }
```

- `price` is copper per unit; `listed` is the bot stall rows per item across all bots.
- A bot lists the plan items in its bag first, up to `target` rows of an item over all bots (`listed`
  plus what this process has put up since), `maxPerBot` rows of it per bot and `maxListingsPerBot`
  rows of anything per bot. Stacks over 10 go up in lots of 5–10 (potions in their usual lots).
- A row asks price × count, 3–6 % up or down (fixed per bot and item), rounded to two significant
  digits, or finer when another bot already asks that price per unit. It never ends up more than 7 %
  from the plan price. Goods worth a few copper may share a price. Gold and tpoint are always 0.
- At most one row of an item goes up every 45–90 s over the whole process.
- Bots hold plan items: they do not sell them to merchants, wear, eat, drink or trade them, and do not
  buy them from other bots' stalls.
- `paused`: no new listings of any item; rows already up stay.
- Items not in the plan follow the market rules above.
- No key, no endpoint (404, 401) or a failed fetch: the bots follow the market rules above for
  everything until a fetch succeeds. Items of the last plan received stay held.

Seeded stock is listed when its bot next lists (a merchant's turn, or a town trip). Spacing and unique
prices are kept per process, so two processes against one server do not coordinate with each other.
Each fetch is a `market.plan` line in `bots.log` (`ok`, `items`, `paused`, or `status`), and a plan
listing is a `market` line with `plan: true`.

Audit: `bots.log` (live mode; otherwise `bots/<name>.jsonl`) has `market` lines, `side` = `list`, `buy`
or `sell`, with `price`, `value` (not for sales), `player` and `counterparty`. A sale is logged when the
server reports it, which for an offline bot is at its next login. `status.json` has today's `market`
figures: `budgetUsed`, `spentOnPlayers`, `purchasesFromPlayers`, `itemsBoughtFromPlayers`,
`avgPriceRatio` (paid / value), `listings`, `soldToPlayers` and `soldToBots`. The ledger is
`<out>/market.json`; deleting it resets the day's budget.

On a server with real players: bots send world and nearby chat that players can read, and they can be
seen, attacked and invited. They accept friend, team and trade invitations only from bots of the same
process.

Output:

- `bots/<name>.jsonl`: packets, HTTP calls, scenario steps, actions with their latency, errors, closes.
- `summary.json`, `summary.md`: latency p50/p95/p99/max, successes and failures per action, closes by
  code, packet rates, progress per scenario and a 10 s timeline.

Reading the latencies: `move.observed` is the time from one bot sending a walk to another bot receiving
the broadcast (the server does not answer a walk to its sender). `net.wsPing` is the bare WebSocket round
trip, a baseline for network distance. `botEventLoopDelayMs` is the delay inside the bot process: when it
is high, the other numbers overstate the server's latency, so split the bots over two processes with
`--first`.

Not covered: client-side auto-combat (`C1121`), jumping, mounts, dungeons and activities, PvP, mail,
guilds, forging, voice chat, and the downloading of game assets over HTTP.

### Live mode

`--live` (or `--duration 0`) keeps the world populated until the process is stopped.

- `--count` is the number online at the evening peak. Twice as many accounts (`--pool`) take turns.
- The number online follows Vietnam time: about 20–30 % of the peak from 02:00 to 07:00, about 50–65 %
  in the daytime, the peak from 19:00 to 23:00.
- A session lasts 20–120 minutes, a break 10–240 minutes. Each session picks its scenario from
  `lifecycle:85,merchant:10,idle:5`.
- `lifecycle` reads the character's phase off its real state, so it carries over sessions and restarts:
  - *quest*: hand in, work on and accept quests, story (type 1) first, side and daily quests with it;
  - *grind*: the next story quest needs a higher level, so hunt monsters around the bot's level;
  - *train*: no story quest left, or the one left cannot be done, so hunt, then go to town to list
    coloured equipment on a stall, sell the rest to a merchant and buy potions.
  It wears better equipment, eats EXP pills, and now and then takes a short detour (stroll, panel, NPC,
  team, friend, a line of chat). A quest with no progress after 6 minutes of work is abandoned or set
  aside, tried again three levels later, and dropped after three rounds. Recharge objectives (kind 51)
  cannot be done. Set-aside quests are listed as `questSkip` lines in `bots.log`.
- Bots pick up the loot of their own kills, and other drops only after the 30 s protection.
- New characters get player-like names of at most 12 characters; existing characters keep theirs.
  Accounts stay `ltbot001`, `ltbot002`, …, which is how to tell bots apart.
- A bot says a few lines an hour at most. It never whispers, invites, befriends or trades with a real
  player, and never attacks one.
- After a disconnect, a failed request or a server restart it retries with exponential backoff (up to
  about a minute) and jitter.
- Logging is bounded: `bots.log` (50 MB, three files), a status line in the journal and `status.json`
  every 5 minutes (`--status-every`), packets not logged unless `--log-packets` asks.

Install on the game host, from `mongchiton-runtime` (the server needs the same `LOADTEST_KEY` in its
own environment):

```bash
sudo install -m 0600 deploy/mongchiton-bots.env.example /etc/mongchiton-bots.env
sudoedit /etc/mongchiton-bots.env
sed -e "s|__BOTS_USER__|$(id -un)|" -e "s|__BOTS_DIR__|$PWD|" deploy/mongchiton-bots.service |
  sudo tee /etc/systemd/system/mongchiton-bots.service >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable --now mongchiton-bots
journalctl -u mongchiton-bots -f
```

`sudo systemctl stop mongchiton-bots` logs every bot out. To remove the bot accounts, stop both
services and run `server/scripts/loadtest-cleanup.cjs --prefix ltbot` (above), then `--yes`.

To try the rhythm quickly against a local server, add `--time-scale 40 --clock-hour 19 --ramp 60
--status-every 0.5`.

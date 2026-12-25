# Phúc lợi — welfare (điểm danh / quà online / giftcode / thành tựu)

Decoded from the shipped client, build `7c1bebf98598`. Decode a chunk's string table with
`node server/scripts/decode-chunk.cjs <chunk.js>` (see `docs/CLIENT-CHUNKS.md`).

Server module: `server/src/gameplay/welfare.cjs`. Local content: `server/data/welfare.json`,
`server/data/giftcodes.json`. Persistent state: `role.welfare`.

## Where the pieces live (chunk + symbol evidence)

- `chunk-ZRPDO3P5.js` — the shared message registry. Two frozen objects map message names to ids:
  the C→S request table `L` (exported `j`) and the S→C response table `D` (exported `k`):

  ```
  L (C→S): SignInfo 0x212  SignCheck 0x213  SignClaim 0x214  OnlineInfo 0x215  LoginClaim 0x216
           BoxClaim 0x217   ActiveInfo 0x218 ActiveCheck 0x219 ChestClaim 0x21a BenefitInfo 0x21b
           CodeCheck 0x21c  CodeRedeem 0x21d PendingTake 0x21e Affiche 0x21f
  D (S→C): Sign 0x226  Online 0x227  Box 0x228  Active 0x229  Benefit 0x22a  Code 0x22b
           CodeDone 0x22c Pending 0x22d Hint 0x22e Affiche 0x22f Open 0x230
  ```

- `chunk-MN4IK5S6.js` — the "daily" store/HUD (`css/daily.css`). Builds the sign/online/login widgets
  and wires receive: `for (let id of Object.values(D)) socket.on(id, packet => dispatch(store.apply(id, packet, now())))`.
  Sends are `socket.send(L[name], writer => …)`:
  - `SignInfo ()`, `SignCheck ()`, `SignClaim w=>w.i32(day)`
  - `OnlineInfo ()`, `ActiveInfo ()`, `ActiveCheck ()`, `ChestClaim w=>w.u8(i)`, `LoginClaim w=>w.i32(day)`,
    `BoxClaim ()`, `PendingTake w=>w.i32(id)`, `BenefitInfo ()`, `Affiche ()`.
- `chunk-ZLY6HURM.js` — the store class, method `apply(id, reader, now)`: the exact body parsers (below).
- `m-phuc-loi-T5MWNJ36.js` — the "Phúc lợi / 限时大奖兑换" panel (điểm danh + giftcode tabs).
- `main.js` — the giftcode connector: `redeem: (code,id) => socket.send(L.CodeRedeem, w => w.str(code).i32(id))`.

The decoder for `apply` gives every reader call, so the bodies below are the client's own parse order.

## S→C response bodies

A **reward** is `{ i32 id, i32 count, str name, i32 icon }` (the client sets `bind = id>0`). A **reward
list** is `u8 n` followed by `n` rewards.

| id | name | body |
|----|------|------|
| 550 | Sign | `u8 open`; if 1: `u8 month`, `u8 days`, `u8 today`, `u8 firstWeekday` (Mon=1), `u32 mask` (bit `1<<day` = signed), `u8 focus`, `u8 nTiers × { u8 day, u8 state (0 locked / 1 claimable / 2 claimed), rewardList }` |
| 551 | Online | `i32 seconds`, `u8 nTiers × { u16 minutes, rewardList }`, `u8 loginDays`, `u8 nLogins × { u8 day, u8 state, rewardList }` |
| 552 | Box | `u8 has`, `i32 cooldownSeconds` |
| 553 | Active | `i32 score`, `i32 max`, `u8 vip`, `u8 checked`, `u8 week`, `u16 nTasks × { str name, str tip, u16 done, u16 max, u16 score }`, `u8 nChests × { reward, i32 need, u8 state }` |
| 554 | Benefit | `f64 exp`, `i32 monsters`, `i32 pve`, `i32 chanKhi`, `i32 boss`, `i32 tasks`, `u8 advice` (signed) |
| 555 | Code | `i32 copper`, `i32 locked`, `i32 gold`, `rewardList items` |
| 556 | CodeDone | (empty) — clears the client's code input |
| 557 | Pending | `u16 n × reward` |
| 558 | Hint | `u8 flags` — bits sign 0x1, active 0x2, login 0x4, pending 0x8, box 0x10 |
| 559 | Affiche | `u8 n × { f64 at, str text }` |
| 560 | Open | `u8 panel` — 1 open activity, 2 open điểm danh |

## Implemented (this task)

- **Điểm danh** (`SignInfo` / `SignCheck` / `SignClaim` → `Sign`): a monthly calendar. One `SignCheck`
  per server-local day grants the `daily` reward and sets today's bit; the month's accumulated check-in
  count unlocks the `tiers`, each claimed once with `SignClaim(tierDay)`. The whole thing resets on the
  server-local month (mask and claimed tiers cleared).
- **Quà online** (`OnlineInfo` / `LoginClaim` → `Online`): online-time `tiers` auto-grant into the bag
  once the day's accumulated online seconds reach `minutes × 60` (the client's "tự động đưa vào túi"),
  each once per day; the accumulator resets on the server-local day. `logins` are total-login-day
  rewards claimed by hand with `LoginClaim(day)`.
- **Giftcode** (`CodeRedeem` → `Code` + `CodeDone`): redeem a code (matched case-insensitively) once
  per account for its copper / tpoint / items (LOCAL: items and tpoint arrive bound, and the character
  needs `economy.giftcodeMinLevel`); a used, unknown or already-redeemed code is refused with
  a notice (S112). The event id argument is accepted and ignored (single local code namespace).
- **Thành tựu**: the danh-hiệu (title) half is in `server/src/gameplay/titles.cjs`
  (572/576/577/578 → 586/587). The achievement half — the shared Catalog(570→580)/Info(571→581) packets
  plus Claim/Search/Compare/Done — is in `server/src/gameplay/achievements.cjs`; see
  docs/PROTOCOL-THANH-TUU.md. (An earlier pass treated titles.cjs as covering the whole panel with an
  empty-achievement stub; that stub is gone now that achievements.cjs owns those packets.)

- **Năng động** (`ActiveInfo` / `ActiveCheck` / `ChestClaim(u8 index, 1-based)` → `Active`): a daily score
  from `welfare.json` `active.tasks`, each tracking one counter: `check` (Báo danh), `sign` (today's điểm
  danh bit), `online` (minutes today), `kill` and `task` (counted from gameplay: monster kills and quests
  handed in), `box` (online boxes opened). A task adds its `score` once `done` reaches `max`. Chests
  open at `need` points, once a day. Everything resets on the server-local day (`role.welfare.daily`).
- **Hộp quà online** (`BoxClaim` → `Box`; `OnlineInfo` also pushes `Box`): one box per `box.everyMinutes`
  of today's online time, at most `box.perDay`. `has` = boxes left today, `cd` = seconds until the next.
  A box rolls the weighted `box.pool`; `potion` rows give the HP/MP potion tier the role's level may use.
- **Quà chưa nhận** (`PendingTake(i32 id)` → `Pending`): an online-time tier refused for a full bag is kept
  in `role.welfare.pending` instead of being lost.
- **Quà tân thủ**: not a client panel. `welfare.newbie.gifts` sends one system mail (copper + bound items)
  per level milestone, checked at login and every 10 s; level 1 is the first login. A character that
  existed before this rule is not paid the milestones it already passed.

The client's "Việc tự làm" helper (main.js `diem-danh`, `nang-dong`, `qua-dang-nhap`, `hop-online`)
drives these same packets, so all four of its jobs can finish.

`Benefit` and `Affiche` are answered with a well-formed empty response.

## Local rules

- `server/data/welfare.json` (marked `source` local): check-in `daily` + `tiers`, online `tiers` +
  `logins`. All reward ids are real catalog ids (small consumables/materials, never VIP gear).
- `server/data/giftcodes.json` (marked `source` local): sample codes, all items real catalog ids:
  - `MONGCHITON` → 100000 copper + 20× Kim Sang Dược (900001) + 20× Nội Lực Đan (900002)
  - `TANTHU2026` → 50000 copper + 100 tpoint + 5× Tục Mệnh Đơn (2014) + 5× Tụ Pháp Đơn (2015)
  - `PHUCLOI` → 10× Nguyên liệu cao cấp (9298) + 10× Đĩnh Sắt (9318)
  - `VIPTHANG` → 200 tpoint + 5× Hồi Thể Đơn (2016)

## Admin & persistence

`role.welfare` (sign / online / redeemed codes) is part of the role, so it persists with the rest of
the character. The admin action `welfare` (`server/src/admin/actions.cjs`) can `resetSign`,
`resetOnline`, `clearCodes`, or `clearCode <CODE>` for testing/support.

## Wiring

`welfare.cjs` is a factory wired in `gameplay.cjs` (constructed, `handle` appended to the dispatch
chain, `tick` appended to the per-player tick, exported). `app.cjs` calls `welfare.login` on scene
ready and in the admin refresh. `codec.cjs` imports `welfare.packets.sizes` for the fixed-size
requests (530-539, 542, 543); `CodeCheck` (540) and `CodeRedeem` (541) vary and are checked inside the
module.

## Giftcode tab (C1240/C1241 -> S1260/S1261)

The Giftcode tab (desktop chunk-HGOYDMSI, phone m-phuc-loi) sends C1241 Info for event 9100000 and shows
the code box only for a content row of view 64 that carries a code object; that row's code.id comes back
as CodeRedeem's eventId. welfare.cjs answers C1240 List with an empty S1260 and C1241 Info 9100000 with
one view-64 row (code id 1, LOCAL wording); any other event id gets an empty Info. Redemption stays in
CodeRedeem (once per account; optional admin limits `expires` and `maxUses`, docs/ADMIN-CONFIG.md).

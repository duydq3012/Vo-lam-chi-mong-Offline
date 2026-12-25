# Feature unlocks and quest gates

The original server opened several systems only after a quest. Since 2026-12-11 this server follows
the original for the three side-quest gates of the Trưởng Lão (NPC 1724, Tương Dương): Ám khí, the
first bow and Đan điền open when their quest is handed in, and the client shows its own text while
they are locked. Every other gate listed here is opened by the server, because the system behind it
has no quest in the captured catalog (`server/data/tasks.json`, 541 publisher quests). This file
lists every gate found in client build `7c1bebf98598`, what it reads, and how it is handled.

How the gates were found: every chunk was decoded with its string table inlined (the method in
`docs/CLIENT-CHUNKS.md`), then searched for "nhiệm vụ" / "chưa mở" / `未开启功能` copy, for every
reader of `game.features`, and for every per-system `have` / `open` / `unlocked` flag a panel checks
before opening. The client keeps no list of completed quests (the quest store only holds active
ones), so no gate compares task ids: **every quest gate is driven by server data**.

## Gates and how each is handled

| Feature | Mechanism | Where in the client | Handled by |
|---|---|---|---|
| Công pháp tab (whole tab in the character window) and its three pages: Dịch Cân Kinh, Độc Cô 9 Kiếm, GL 18 Chưởng | `game.features.get(id) === true` for `0x82a` (2090), `0x816` (2070), `0x81d` (2077). The map is filled only by **S 1190**; without it the tab is hidden for everyone ("Tính năng hiện chưa mở"). | `main.js`, `kungfu` plugin: `Bi` table, `al7()` / `alf()` | `gameplay/unlocks.cjs` sends S 1190 at login with these ids open |
| Đan điền guide step, Chiến hồn guide step, Thích Khách guide step | same map: `Fc = {cisha: 0x7d2, chienhon: 0x810, dck: 0x82a, dantian: 0x82c}` checked by `Gc()` in the guide (`kx` steps `dan-dien`, `chien-hon`, `thich-khach`) | `main.js`, guide | same S 1190 (2002, 2064, 2092 open). The guide text itself is the original "Đan điền: mở sau nhiệm vụ của Trưởng Lão ở Tương Dương" |
| Ám khí (Binh khí tab) | **S 781** `have`. While it is 0 the tab's `block('anqi')` shows the original "Hoàn thành nhiệm vụ phụ tuyến cấp 14 có thể nhận được Ám khí". | `chunk-X7RXBXQZ.js`, class `Mt` (`block`, `enter`), page `nt.setActive` | **quest 508** "Sát thủ bóng tối" (level 14): `tasks.cjs` `onComplete` → `weapon.questDone` grants ám khí 1 (Kim Tiền Tiêu), switched on. A completed 508 found at login is reconciled once. |
| Cung tiễn | **S 785** `id > 0`; original tip "Hoàn thành nhiệm vụ phụ tuyến cấp 60 có thể nhận được Cung tên" | same class, `block('bow')` | **quest 509** "Thần Tiễn Xạ Nhật" (level 60) grants bow 1 (Long Thiệt Cung) the same way. A better bow item only upgrades a bow already owned (level 60 and up); with no bow it is refused with notice-table [1739] "Bạn không có cung tiễn" and stays in the bag. |
| Binh khí sub-tabs | **S 795** `anqi/bow/xiao` flags (`features[tab] !== false`) | same class, `isOpen` | sent as 1/1/1 by `weapon.cjs`; each tab then shows its own lock text |
| Đan điền page | **S 754** `open` ("Chức năng chưa mở") and `unlocked` ("Hoàn thành nhiệm vụ phụ tuyến cấp 65 có thể tu luyện cấp kế tiếp") | `main.js`, page `Bf.render` | `open` is always 1; `unlocked` follows **quest 510** "Đào Thực Tinh Túy" (level 65). The quest id is inferred: it is the only level-65 Trưởng Lão quest, and both client texts point at it. See `PROTOCOL-DAN-DIEN.md`. |
| Cảnh giới page | state `open` (the original tied it to the Tàng Kinh Các dungeon) | `main.js`, meridian plugin `alv()` | always 1 in `jingjie.cjs` (see `PROTOCOL-CANH-GIOI.md`) |
| Viewing another player's Ám khí | S 783 `have` 0; original copy "Đối phương chưa hoàn thành nhiệm vụ phụ tuyến cấp 14, không thể xem" | `chunk-X7RXBXQZ.js`, `ie.viewNone` | follows from quest 508 |

Existing owners keep what they have: a character who already owns an ám khí or bow (from the older
level grant or an admin grant) is not touched when the quest is handed in, and a character who
already trained Đan điền (`level > 0` or any learned skill) starts unlocked. Each module marks its
quest `questDone` once handled, so an admin who later removes the weapon or locks Đan điền is not
overruled at the next login. The admin panel's "Binh khí và Đan Điền" card (`weapon` action) grants,
edits and removes ám khí and bow and opens or locks Đan điền without touching the quests.

Server side: besides these three hooks, no gameplay module checks a completed quest. The other uses
of `role.tasks` outside `tasks.cjs` are the admin editor. The quest-to-quest `premise` chain inside
`tasks.cjs` is quest logic and stays. Hoa Sơn, Đồ Đằng, Danh vọng, Sư đồ, Kết hôn, Đấu trường and
Bang hội were written without quest gates (their `PROTOCOL-*.md` files say so).

### S 1190 FeatureList

`u16 n × {i32 id, u8 open, i32 request}`, read by the `eventbar` plugin in `main.js`, which replaces
`game.features` with it on every packet and emits `game:features`. `request` is only read for ids
≤ 100 (the "Nhận quà" gift-event countdown). Ids the client checks:

| id | what it shows | state |
|---|---|---|
| 1..100 | "Nhận quà" gift-event button (`XIANSHI_MAX`), guide `nhan-qua` | closed: no gift-event system |
| 105 (`0x69`), 107 (`0x6b`) | mount upgrade "Thần" buttons | closed: operator/VIP switch, not a quest |
| 2002 | Thích Khách guide step | **open** |
| 2064 | Chiến hồn guide step | **open** |
| 2070 | Công pháp → Độc Cô 9 Kiếm | **open** |
| 2077 | Công pháp → GL 18 Chưởng | **open** |
| 2090 | Công pháp → Dịch Cân Kinh, guide `dan-dien` | **open** |
| 2092 | guide `dan-dien` | **open** |
| 2099 | event-bar "Bảng Xếp Hạng" button | closed: operator switch |
| 2221 | "Tiền Trang Chi Mộng" button | closed: system not implemented |
| 3004 | "Đoạn Chiến Thương" button | closed: system not implemented |
| 3005 | "Điểm danh" button | open: welfare.cjs runs the panel |

The closed ones are activity switches, not quest locks; opening them would show buttons for panels
nobody answers. Add an id to `FEATURE` in `unlocks.cjs` when its system exists.

## Client patches (`server/src/client-patches.cjs`)

The mirror under `client/` and its readable copy `client-readable/` are never edited. The static
handler in `app.cjs` passes every text file served for the CDN through `apply()` right after the
domain rewrite. For client JS, that is the readable form by default (`CLIENT_READABLE=0`: the
obfuscated one); a patch may set `variant: 'readable'` or `'original'` to apply to one form only.
Each patch is an exact-string replacement keyed by the file's path under
`client/cdn-mct.tepaylink.vn/h5/` (also for the readable copy) and must match exactly once; if any patch of a file does not, the whole file is served unpatched and one
warning is logged (`[client-patches] <file>: <id> (khớp N lần, cần đúng 1) …`). `CLIENT_PATCHES=0`
disables the layer. Every text response carries `Cache-Control: no-cache` and an `ETag` of the
bytes served, patched or not (304 on `If-None-Match`; docs/CLIENT-CHUNKS.md).

**No quest-copy patches since 2026-12-11.** The five patches that rewrote the quest copy into
level copy (`anqi-tip`, `bow-tip`, `anqi-view-none`, `dantian-tip`, `dantian-guide`) were removed
together with the level grants, so the client shows its original quest text again
(`tests/feature-unlocks.test.cjs` checks the call sites are served untouched).

**Self-play panel rows** (`selfplay-row-revive`, `main.js`): the bàn đa tab closes "Nhiệm vụ chính" /
"Nhiệm vụ ngày" for good after 6 s with nothing to do, for example while a finished quest is still below
its `endLevel`. The patch re-queues the row when work appears again (level reached, a quest skip expired),
only while the panel's own self-play is still running (`tests/selfplay-row-revive.test.cjs`).

**Self-play side quests** (`selfplay-side-row`, `-kinds`, `-case`, `-pick`, `-done`, `-keep`; `chunk-DUIZS5LM.js`
and `main.js`): the panel's rows only cover main (type 1) and daily quests, so side quests (type 2) such as
Trưởng Lão's Ám khí (508), bow (509) and Đan điền (510) were never done by self-play. The patches add a
"Nhiệm vụ phụ" row that runs the same self-play with the type-2 list `hpPhu`, is revived like the others,
and keeps self-play on while it is ticked.

**Self-play "go there" steps** (`selfplay-reach-step`, `main.js`): the step picker `H_` only walks to
talk, kill and collect objectives and stops at anything else. Objectives 52/53 that the server completes
by standing at a point (`reach` in `tasks.json`, the local quests 5011, 5018 and 5025) are now walked to,
so self-play no longer stalls the main chain there (`tests/selfplay-reach-step.test.cjs`, which also
checks every such point is a walkable tile).

**Self-play catches mounts** (`selfplay-catch-step` + `selfplay-catch-act`, `main.js`): catch-a-mount
objectives (kind 8, e.g. 4172 Bắt Thú Cưỡi) were skipped by `H_`. They now become a walk to the objective
point; there self-play clicks the nearest wild horse of that name through `game.interact`, the same call the
client's own quest runner uses, and never starts combat. A full stable sets the quest aside for 5 minutes
with a notice (`tests/selfplay-catch-step.test.cjs`).

**Trợ Chiến train fallback** (`trochien-train-fallback` + `trochien-train-giveup`, `main.js`): the Trợ Chiến
option "Xong việc tự làm thì Train quái Trợ Chiến" pauses the self-play panel and sends C 50617 TrainOpen in
place of the last treo máy row. The server now answers it (`gameplay/tro-chien.cjs`,
docs/PROTOCOL-TRO-CHIEN.md); the patch remains a safety net: after 3 unanswered TrainOpen requests the
controller drops train for the session and treo máy runs (`tests/trochien-train-fallback.test.cjs`).

The other patches are the **full kungfu names** (user decision): the client abbreviates them as
"Độc Cô 9 Kiếm" / "GL 18 Chưởng" on the Công pháp tab buttons (`main.js` `Bi[]`), the GL18 panel
title (chunk-TT4VHDC7) and the two lực chiến lines (chunk-E7IVD3HZ); they are served as
"Độc Cô Cửu Kiếm" / "Giáng Long Thập Bát Chưởng", the names the client's own tips use. These JS
patches target the readable client only. `kungfu.css` lets a tab button wrap to two lines, since the
80 px nowrap button is why the client shortened the names.

## Level gates

All are checked by the client itself and, where the server has the system, again by the server.

| Feature | Level | Source |
|---|---|---|
| Ám khí | 14 (also the level of quest 508) | `se.anqi` in `chunk-X7RXBXQZ.js` |
| Cung tiễn | 60 (also the level of quest 509) | `se.bow` |
| Ống Tiêu | 68 | `props.xiaoLevel` |
| Dịch Cân Kinh / Độc Cô 9 Kiếm / GL 18 Chưởng | 61 / 62 / 70 | `Bi[].level` in `main.js` |
| Cảnh giới tab | 60 | `Mx` in `main.js` |
| Đan điền tab | 65 (server accepts 61, `dantian.cjs` `minLevel`); training also needs quest 510 | `Nx` in `main.js` |
| Sư đồ | 15 | `PROTOCOL-SU-DO.md` |
| Hoa Sơn Luận Kiếm | 60 | `PROTOCOL-HOA-SON.md` |
| Danh vọng shop award | 60 | `PROTOCOL-DANH-VONG.md` |
| Guide steps | 15 (`Sd`); PK, Thích Khách, Đấu trường 20; Bang hội 30; Đan điền 61 (`Nf`) | `main.js` guide |

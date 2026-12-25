# Trợ Chiến (auto-assist), opcodes 50611–50699

Build `7c1bebf98598`. Server: `server/src/gameplay/tro-chien.cjs` runs Train quái, Nhật Trình (Thu Lộc +
Train steps), Thu Lộc, Hành Trang, Ân Oán (book + alerts), the server-side general flags (Bế Quan auto-claim,
copper repair), settings, the free pack answer and the session report. Phó bản, Vận tiêu, Truy kích, Săn lùng,
Nhiệm vụ vòng and Sát Trận answer with a disabled panel (`isEnabled 0`) and refuse Start with a notice. The
client patch `trochien-train-fallback` stays as a safety net for a train request that gets no answer.

Where it was read (all paths under `client-readable/v/7c1bebf98598/src/`):

- `chunk-5CCUKVRP.js`: opcode tables `X` (C, l.5) and `Q` (S, l.40), mode enum `d` (l.64), all S readers (l.114–497).
- `main.js` l.53160–53730: the `trochien` plugin (senders, S handlers, `game.trochien`). Panels: `yK` HUD
  48876, `vK` intro 49147, `TK` Ân Oán 49460, `CK` Hành Trang 49738, `SK` Hộ Pháp 50039, `MK` Nhật Trình 50223,
  `OK` Nhiệm vụ 50488, `BK` Phó bản 50689, `HK` Săn lùng 51103, `FK` Sát Trận 51299, `GK` Sát-ask 51806,
  `KK` Hiển thị 51868, `YK` Tổng quát 52068, `XK` Train 52240, `QK` Truy kích 52672, `t$` Vận tiêu (~52900).
  General flags `me`/`gK` 48329/48429, display `Fs`/`dK` 48229/48258.
- `main.js` l.62252–62880: `Ry`, the launcher-frame bridge (only when the client runs inside the companion
  launcher frame, `akO(window)`); self-play train hook l.47338–47370 and 47443.
- `chunk-YWUXSOYY.js`: tab labels `y` (l.479), tab list `M` (l.495), Gói tier math `bt` (l.81).
- `chunk-IHRIYAEX.js`: Streak toast `It` (l.11), report window `Ht` (l.92).
- `m-tro-chien-*.js`: mobile shells only; they send nothing (bus `trochien:m`, `trochien:m-hud`, `trochien:m-report`).

## Wire basics

Frame `u16 len (incl. 6-byte header) | i32 id | body`, big-endian. `str` = `u16 byteLen + UTF-8`; every client
string read goes through `i(x)` (`chunk-5CCUKVRP.js:111`), which strips trailing `\0`. Readers check `x.bad`
and drop the whole packet when it runs short, so **every field below is mandatory unless marked optional**
(optional tails are guarded by `x.left`). Report `exp` is an `f64`.

Opcode names register as `C.TroChien<Name>` / `S.TroChien<Name>` (`chunk-5CCUKVRP.js:62–63`).

## Mode enum `d` (`chunk-5CCUKVRP.js:64`)

| v | name | label (`q()`, l.82) | has Start | S info packet |
|---|---|---|---|---|
| 0 | NONE | Trợ Chiến | – | – |
| 1 | PHO_BAN | Phó bản | 50613 | 50612 |
| 2 | TRAIN | Train quái | 50619 | 50618 |
| 3 | VAN_TIEU | Vận tiêu | 50623 | 50622 |
| 4 | TRUY_KICH | Truy kích | 50635 | 50634 |
| 5 | SAN_LUNG | Săn lùng | 50641 | 50640 |
| 6 | HIEN_THI | Hiển thị | – (client-only display settings) | – |
| 7 | NHAT_TRINH | Nhật Trình | 50651 | 50650 |
| 8 | NHIEM_VU | Nhiệm vụ vòng | 50687 | 50686 |
| 9 | AN_OAN | Ân Oán | – (settings + book) | 50690 |
| 10 | HANH_TRANG | Hành Trang | – (settings, used while running) | 50694 |
| 11 | HO_PHAP | Hộ Pháp | – (level/tasks) | 50698 |
| 12 | SAT_TRAN | Sát Trận | 50657 | 50656 |

Also exported: `ie = 12` (Save key for Phó bản pair flags), `Z = 1` (ghepDoi bit), `ee = 2` (muaHoa bit).

## Status struct `T()` (`chunk-5CCUKVRP.js:114`)

| field | type | client use |
|---|---|---|
| isRunning | u8 (==1) | Start/Stop button state of every tab, HUD visible, `trochien:status` event |
| mode | u8 | which mode runs (enum above); HUD title `q(mode)` |
| state | u8 | **not read anywhere in this build** (send 0) |
| targetID | i32 | Truy kích: roleID of the target being chased (row highlighted, `main.js:52837`). 0 otherwise |
| statusText | str | HUD line and action bar text ("Đang trợ chiến: …") |
| runsDone | i16 | progress `done/planned` + unit (lượt/vòng) |
| runsPlanned | i16 | as above; bar hidden when both 0 |

Every per-mode info packet that ends in a Status calls `alM(status)` (`main.js:53562`): stores it as
`game.trochien.status`, updates the open panel, the HUD (`alA.update`), and emits bus `trochien:status`.
Client default is all-zero (`ae()`, l.125); it resets on `self:info`.

## Client → server

`alj(id, fn)` = `socket.send`. "Open" packets are throttled per tab to one per 2.5 s (`ult`, `main.js:53286`).
Every Start is guarded by `all()` (l.53192): not on a cross-server host, not while "Tự chơi nhiệm vụ" runs.
Stop always first calls `game.haltRoute()` locally.

| id | name | body | sent when |
|---|---|---|---|
| 50611 | PhoBanOpen | – | Phó bản tab opened / lobby opened |
| 50613 | PhoBanStart | `u8 useFlower, u8 autoAcceptTeam, u8 n, n×i32 phoBanId, u8 muc` | KHỞI HÀNH on Phó bản. ids in the user's pick order; `muc` = difficulty index into `mucs` (0-based) |
| 50615 | Stop | – | DỪNG LẠI on any tab, HUD stop, Sát-ask "DỪNG", `Ry` safety stops, self-play pause (`main.js:47248`) |
| 50617 | TrainOpen | `i32 hash` | Train tab opened (hash of cached static lists, 0 at first); self-play and `Ry` always send **0** |
| 50619 | TrainStart | `u8 n, n×(i32 sceneID, i32 monsterID, i16 x, i16 y)` | KHỞI HÀNH on Train (up to `maxSelect` points); self-play / `Ry` auto-pick (`qk`, `main.js:47069`). Bookmark points carry `monsterID 0` |
| 50621 | VanTieuOpen | – | Vận tiêu tab |
| 50623 | VanTieuStart | `i32 transportID, i32 sceneID, i32 rewardItemID` | KHỞI HÀNH on Vận tiêu (cart, destination, chosen reward) |
| 50625 | Save | `u8 key, …` (per key, see "Save keys") | any setting change (debounced 500 ms per key, `plt`); intro done; `Ry` sync |
| 50627 | SettingGet | – | first `scene:enter` after each login (with 50663) |
| 50629 | TrainMark | `u8 action` + (`action==2`: `i32 sceneID, i16 x, i16 y`) | 1 = bookmark the character's current spot ("Lưu điểm"), 2 = delete that bookmark |
| 50633 | TruyKichOpen | – | Truy kích tab |
| 50635 | TruyKichStart | `u8 priority, u8 n, n×(i16 startMin, i16 endMin)` | KHỞI HÀNH on Truy kích. priority 0 Theo thứ tự / 1 Gần nhất / 2 Ít máu nhất / 3 Cấp thấp nhất (`clt`, l.52611); windows in minutes of day 0..1439 |
| 50637 | TruyKichTarget | `u8 action` + (`1`: `str name`; else `i32 roleID`) | 1 add by name, 2 remove, 3 move up ("Lên") |
| 50639 | SanLungOpen | – | Săn lùng tab |
| 50641 | SanLungStart | `i32 flags` (Săn lùng bits) | KHỞI HÀNH; `Ry` sends its own bits |
| 50643 | ReportGet | – | "XEM CHIẾN BÁO" (Tổng quát) / mobile HUD; sets a flag so the next 50644 shows even if `isNew=0` |
| 50647 | ThuLocClaim | – | "NHẬN NGAY" in Nhật Trình › Thu Lộc |
| 50649 | NhatTrinhOpen | – | Nhật Trình tab |
| 50651 | NhatTrinhStart | `i32 flags` (Nhật Trình step bits) | KHỞI HÀNH; `Ry` sends 31 |
| 50655 | SatTranOpen | – | Sát Trận tab |
| 50657 | SatTranStart | `i32 flags, i16 radius, str leader` | KHỞI HÀNH, **also "ĐỔI THẾ" while Sát Trận runs** (restart with new stance) |
| 50659 | SatTranName | `u8 action` + (`1`/`2`: `str name`; `3`: `i32 roleID`) | 1 add to skip list ("BỎ QUA"), 2 add to priority list ("ƯU TIÊN"), 3 remove |
| 50661 | SatTranConfirm | – | "TIẾP TỤC LÙNG SÁT" in the Sát-ask dialog |
| 50663 | GoiOpen | – | first `scene:enter` after login, and every time the window opens |
| 50665 | GoiMua | `u8 tier, i32 seq, i32 price` | buy pack (tier = `pack.ma`, 1 Premium / 2 VIP); seq is a client counter; price = displayed `gia` |
| 50685 | NhiemVuOpen | – | Nhiệm vụ tab |
| 50687 | NhiemVuStart | `i32 flags` (Nhiệm vụ bits) | KHỞI HÀNH; `Ry` sends 3 |
| 50689 | AnOanOpen | – | Ân Oán tab |
| 50691 | AnOanAction | `u8 action, i32 roleID` | 1 "TRUY KÍCH" (add to Truy kích list), 2 remove from book, 3 "XÓA SỔ" clear all (roleID 0) |
| 50693 | HanhTrangOpen | – | Hành Trang tab |
| 50695 | HanhTrangKeep | `u8 1, i32 itemID` | click an item in "Sẽ bán" / "Trang bị trong túi" to keep it (only action 1 is ever sent) |
| 50697 | HoPhapOpen | – | every window open (with GoiOpen) |
| 50699 | HoPhapClaim | `u8 idx` | 0..2 = claim daily task `tasks[idx]`, 3 = claim the all-done gift |

Opening the window (`alH`, l.53526): desktop sends the current tab's Open; the lobby view (`showSanh`) sends
Open for Nhật Trình, Phó bản, Train, Vận tiêu, Nhiệm vụ, Sát Trận, Truy kích, Săn lùng (`flt`, l.53156); then
always HoPhapOpen + GoiOpen.

Fixed lengths for `codec.validate()`: 0 bytes for every Open/Stop/SettingGet/ReportGet/ThuLocClaim/
SatTranConfirm; 50617 = 4; 50623 = 12; 50641/50651/50687 = 4; 50665 = 9; 50691 = 5; 50695 = 5; 50699 = 1.
Variable: 50613, 50619, 50625, 50629 (1 or 9), 50635, 50637, 50657, 50659.

### Save keys (C 50625), `alu()` `main.js:53228`

| key | body after `u8 key` | meaning | sender |
|---|---|---|---|
| 0 | `i32 flags, u8 n, n×i32 skillID` | general flags (below) + buff skills (only 52008, 52009, 52006, 52007, 6003 are kept, `irt` l.48353). No UI in this build edits the buff list; it just round-trips | Tổng quát toggles / hotkeys F4, F9, Ctrl+F1, Ctrl+F4 |
| 1 | same as PhoBanStart body | Phó bản selection + flower/accept-team + muc | Phó bản tab |
| 2 | `u8 n, n×(i32 scene, i32 monster, i16 x, i16 y)` | Train selected points | Train tab |
| 3 | `i32 transportID, i32 sceneID, i32 rewardItemID` | Vận tiêu choice | Vận tiêu tab |
| 4 | `u8 priority, u8 n, n×(i16, i16)` | Truy kích priority + time windows | Truy kích tab |
| 5 | `i32` Săn lùng bits | | Săn lùng tab, `Ry` |
| 6 | `i32` display word | Hiển thị (below). Client applies it locally; server only persists it | Hiển thị tab |
| 7 | `i32` Thu Lộc flags: bits 0–5 = sources (`SOURCES 63`), `256` = auto-claim every minute (`TU_NHAN`) | | Nhật Trình › Thu Lộc, `Ry` (`63 \| 256?`) |
| 8 | `i32` Nhật Trình step bits | | Nhật Trình |
| 9 | `i32` Nhiệm vụ bits | | Nhiệm vụ |
| 10 | `i32` Ân Oán flags | | Ân Oán, `Ry` (`biDanh(1/2) \| 8`) |
| 11 | `i32` Hành Trang flags | | Hành Trang, `Ry` |
| 12 | `i32` Phó bản pair flags: 1 = auto-match party with players of the same dungeon (`ghepDoi`), 2 = auto-buy Hoa Hồng (`muaHoa`) | | Phó bản |
| 13 | `i32` Bảo vật flags: 1 = show the treasure banner (`lC`), 2 = also announce on world channel (`zK`) | | Tổng quát |
| 14 | `i32 flags, i16 radius, str leader` | Sát Trận settings | Sát Trận |
| 15 | `i32 1` | intro tutorial seen/skipped | intro `seen()` l.53359 |
| 16 | `i32 1` | **uncertain**: sent once per login by `Ry.vaoGame` (`Pdt`, l.62396) when the client runs inside the companion launcher frame | `Ry` |

Keys 7–13 all go through the default branch (`i32 flags`). Key 13 is also cached client-side (`ale`).

#### General flags (key 0, `me` `main.js:48329`; packed fields via `gK` l.48820)

| bit | name | effect | who acts |
|---|---|---|---|
| 0 | AUTO_USE_ALL_SKILL | F2 casts every skill on the bar | client |
| 1 | AUTO_JUMP | F4: auto-jump toward the cursor | client |
| 2 | AUTO_JUMP_DOANH_TRAI | auto-jump in Doanh Trại scenes 20060–20069, 20110–20119 | client |
| 3 | AUTO_MOUNT_ON_REVIVE | F9: ride mount 500 ms after revive | client |
| 4 | AUTO_USE_DA_MO_SHI | use item 1018 when equipment durability hits 0 | client |
| 5 | SKIP_PROTECTED_PK_TARGET | never target players with buffs 80001/80004/4001/4004/4011 | client |
| 6 | BLOCK_TEAM_SPAM | sets local `refuseTeam` | client |
| 7 | BLOCK_SHUANG_XIU_SPAM | auto-refuses dual-cultivation invites (S1011 kind 1 → C1002) | client |
| 8 | BLOCK_SHI_TU_INTRO_SPAM | hides master/disciple intro spam | client |
| 10 | SHOW_DU_LONG_DAO_LINE | Ctrl+F1: arrow to the Du Long Đao holder in scene 20037 | client |
| 11 | AUTO_BIGUAN | auto-claim Bế Quan reward | **server** |
| 12 | BIGUAN_DOUBLE | claim ×2 when a Bùa Bế Quan is in the bag | **server** |
| 13 | NO_DOUBLE_JUMP | inverse of "nhảy 2 lần" | client |
| 14 | AUTO_MERIDIAN | auto-raise meridian (Kinh mạch) | **server** |
| 15 | MERIDIAN_LUCK | top up with Kinh Mạch Đồng Nhân to reach the rate | **server** |
| 16–22 | meridianRate (7 bits) | target success %, 10..100 step 5, 0 → default 50 | server |
| 23 | AUTO_REPAIR | repair equipment with copper | **server** (Report `repairs/repairCost/repairPoor`) |
| 24–30 | repairPct (7 bits) | repair below this durability %, 5..95 step 5, 0 → default 20 | server |

`Ry` (l.62684) also forces bits 0, 3, 4, 11 and 6/7/8 from the launcher config.

#### Display word (key 6, `hK`/`srt` `main.js:48246–48257`, `Fs` l.48229)

bits 0–7 flags: 0 hide players, 1 hide names, 2 hide others' HP numbers, 3 hide all HP numbers, 4 no screen
shake, 5 no fullscreen FX. bits 8–13 = zoom/5 (0 → 100 %; snaps to 70,80,90,100,110,125,140,160). bits 14–15 =
render quality 0..2. Purely client-side; the server just stores and echoes it (S50626 `display`).

#### Per-mode bit sets

- **Nhật Trình** (`mp`, l.50207): 1 Thu Lộc, 2 Phó bản, 4 Vận tiêu, 8 Nhiệm vụ vòng, 16 Train quái (runs in this order).
  Step state (`IK` l.50216): 0 Chờ lượt, 1 Đang chạy, 2 Đã xong, 3 Bỏ qua, 4 Tắt.
- **Nhiệm vụ** (`As`, l.50478): 1 NGAY (task 3002, 20 loops/day), 2 TUAN (task 3001, 200/week), 4 LENH (spend
  5 Thưởng Phạt Lệnh on hard tasks), 8 MUA (buy collect items at shops), 16 CHINH (main quests), 32 PHU (side quests).
  Start needs at least one of 1|2|16|32.
- **Săn lùng** (`Sl`, l.50984): 1 Sóc báu Tương Dương, 2 Sóc báu bản đồ, 4 Boss thế giới, 8 CHEN_NGANG (interrupt the
  running mode, hunt, then resume it), 16 Quân Mông Cổ, 32 Tứ linh thú.
- **Ân Oán** (`Jo`, l.49450): bits 0–1 reaction when attacked while running: 0 ignore, 1 COUNTER (PK Toàn, fight back,
  restore PK mode), 2 AVOID (train: switch spot); `Ry` uses a client-only value 3 (flee + Hồi Thành Phù); 4 AUTO_TRUY_KICH,
  8 ALERT (send S50692).
- **Hành Trang** (`Brt`, l.49701): bit 0 on; bits 8–15 max quality to sell (1..3); bits 16–23 free-slot threshold (1..20)
  that triggers "go sell".
- **Sát Trận** (`Nn`, l.51219): bits 0–1 stance 0 Hộ Thân / 1 Hộ Giá (follow `leader`) / 2 Trấn Thủ (hold within
  `radius` tiles) / 3 Lùng Sát (hunt map-wide, hourly presence check); bits 2–3 priority 0 Bảo vệ / 1 Báo thù / 2 Kết liễu /
  3 Gần nhất; 16 spare players ≥gap levels lower; 32 also protect party; 64 idle → treo máy on monsters; 128 use the
  in-game combo table; bits 8–15 level gap (5..60, default 10); bits 16–22 retreat HP % (0..90, 0 = never);
  bit 23 use Hồi Thành Phù after retreat; bit 24 announce kill streaks server-wide.

## Server → client

`H` = handler in `main.js`. "Panel" = only applied when the window has been built at least once (`alD`).

### 50614 Status — `T` `5CC:114`, H 53568
Status struct only. Stores + broadcasts as above. The canonical answer to Start/Stop.

### 50612 PhoBan — `se` `5CC:136`, H 53572
```
u8 isEnabled, u8 isFollower, u8 isUseFlower, u8 isAutoAcceptTeam,
u16 n, n × { i32 id, i32 mapID, str name, i16 levelLimit, i16 enterCount, i16 maxCount,
             u8 isOpenToday, str openDays, u8 order }      // order: 1-based pick order, 0 = not picked
Status,
[optional, if bytes left] u8 muc, u8 m, m × { str name, u16 minLevel }   // difficulty tiers
```
Panel cards (art for ids 1–7, 13: `RK` l.50686); remaining = `maxCount-enterCount`. `isFollower=1` lets Start
with no dungeon picked (follow the party leader). Start enabled if `isEnabled && (picked>0 || isFollower)`.

### 50618 Train — `oe` `5CC:163`, H 53576
```
u8 isEnabled, i32 autoMinutes, u8 maxSelect, i16 switchSeconds,
u8 s, s × { i32 sceneID, i32 monsterID, i16 x, i16 y }     // selected points
i32 hash, u8 hasStatic,
  if hasStatic==1: u16 m, m × { i32 sceneID, str name, i16 levelLimit }            // maps
                   u16 k, k × { i32 sceneID, i32 monsterID, str monsterName, i16 level, i16 count, u8 isSuggested }
u8 b, b × { i32 sceneID, i16 x, i16 y, str mapName }       // bookmarks
Status
```
`maps/spots` are cached client-side under `hash`; with `hasStatic=0` the cached lists are reused. Emits bus
`trochien:train`, which the self-play panel (l.47443) and `Ry.coTrain` use to auto-pick spots with `qk()`
(suggested spots first, else level ≤ player, prefer `count ≥ 8`, at most `min(maxSelect,5)`).
**Server rule:** send `hasStatic=1` whenever the request hash ≠ current hash (self-play always sends 0).

### 50622 VanTieu — `ue` `5CC:196`, H 53581
```
u8 isEnabled, u8 canUse, str hint, i16 timesLeft, i32 copperCost, i32 bangGongNeed, i32 bangGongNow,
i32 selectedTransportID, i32 selectedSceneID, i32 selectedRewardItemID,
u8 c, c × { i32 id, str name, u8 isLearn, i32 hp, i32 speed,
            u8 d, d × { i32 sceneID, str mapName, i16 levelLimit },
            u8 r, r × { i32 itemID, str name, i16 count } }
Status
```
Start enabled if `isEnabled && canUse && timesLeft>0` and a learned cart + destination are chosen; `hint` shown
when `!canUse`; bang-cống (guild contribution) shown against `bangGongNeed`.

### 50634 TruyKich — `ce` `5CC:228`, H 53585
```
u8 isEnabled, u8 maxTargets, u8 maxWindows, u8 priority,
u8 w, w × { i16 start, i16 end },                 // minutes of day
u8 t, t × { i32 roleID, str name, u8 isOnline, i16 level },
Status                                            // Status.targetID = roleID being chased
```

### 50640 SanLung — `le` `5CC:242`, H 53589
```
u8 isEnabled, i32 flags,
5 × { str next, i16 alive }   // order: SocTuongDuong, SocBanDo, Boss, MongCo, TuLinh
Status
```
`next` = next spawn text, `alive` = currently alive count (card shows "live" when > 0).

### 50694 HanhTrang — `pe` `5CC:248`, H 53593 (no Status)
```
u8 isEnabled, i32 flags, i16 freeSlots, i16 bagSize,
u8 j, j × { i32 itemID, str name, u8 quality, i32 count, i32 price }   // would be sold
u8 k, k × { i32 itemID, str name, u8 quality }                         // keep list
u8 e, e × { i32 itemID, str name, u8 quality }                         // equipment in bag
```

### 50690 AnOan — `de` `5CC:271`, H 53597 (no Status)
```
u8 isEnabled, i32 flags, u8 maxEntries,
u8 n, n × { i32 roleID, str name, i32 killedMe, i32 revenge, str lastTime, str mapName,
            u8 isOnline, i16 level, u8 inTruyKich }
```
Reply to AnOanAction with a fresh 50690 (the client marks rows pending until then).

### 50692 Alert — `fe` `5CC:287`, H 53601
`u8 type, i32 roleID, str name, str mapName, i32 count`. HUD toast (`yK.alert` l.48981): 1 (or other)
"BỊ TẤN CÔNG!" (name attacking at map), 2 "TRỌNG THƯƠNG" (name killed you, `count`-th time, logged in Sổ Ân Oán),
3 "BÁO THÙ THÀNH CÔNG!" (`count`-th revenge). Not gated by panel.

### 50650 NhatTrinh — `re` `5CC:302`, H 53605
```
u8 isEnabled, i32 flags,
u8 s, s × { i32 flag, str name, u8 state, str note },       // per route step, state = IK
i32 score, i32 maxScore,                                    // Năng Động today
u8 a, a × { str name, i32 current, i32 max, i32 score, str coveredBy },   // activities ("Trợ Chiến lo: X" if coveredBy)
u8 w, w × { i32 itemID, str name, i32 score, u8 state },   // score awards: 1 claimable, 2 claimed
i32 thuLocFlags, ThuLocSources,
Status
```
`ThuLocSources` (`z` `5CC:290`) = `u8 n, n × { i32 flag, str name, u8 state, str detail }` (state 3 = greyed/done).

### 50648 ThuLoc — `me` `5CC:296`, H 53613
`u8 isManual, i32 flags, u8 n, n × { str source, i32 itemID, str name, u8 quality, i32 count }, ThuLocSources`.
Updates the Thu Lộc chips; if `n>0` the HUD shows "THU LỘC: Nhận k phần quà: …" (rows with itemID 0 are only
"Đã báo danh hôm nay."). Reply to ThuLocClaim; also pushed by the auto-claim (key 7 bit 256).

### 50686 NhiemVu — `he` `5CC:313`, H 53609
```
u8 isEnabled, i32 flags,
u8 n, n × { i32 taskID, str name, i16 level, u8 isAvailable, i16 loop, i16 maxLoop, u8 isGet,
            str target, i32 exp, i32 copper },     // client looks up taskID 3002 (ngày) and 3001 (tuần)
i16 lenhCount,                                      // Thưởng Phạt Lệnh held
Status
```

### 50656 SatTran — `xe` `5CC:330`, H 53631
```
u8 isEnabled, u8 openThes,        // bitmask of usable stances (1<<stance)
i32 flags, i16 radius, i16 maxRadius, str leaderName,
u8 isLungSatZone, str zoneText,   // Lùng Sát allowed only when 1
u8 maxNames,
u8 n, n × { i32 roleID, str name, u8 type, u8 isOnline, i16 level },   // type 1 = priority, else skip (exact skip value unknown, use 0)
i32 kills, i32 deaths, i32 assists, i16 streak, i16 bestStreak, i32 weekKills, i16 weekRank, u8 isTitleOn,
u8 t, t × { str name, i32 value },   // top list
u8 runningThe,                       // 255 = none, else running stance
str postText, i16 confirmSeconds,
Status
```

### 50660 Streak — `ge` `5CC:370`, H 53635
`u8 type, str name, i16 streak, i16 best, i32 weekKills`. Toast (`It`, `chunk-IHRIYAEX.js:11`): 1 kill /
"LIÊN TRẢM" (streak<2 → "HẠ GỤC!"), 2 you ended `name`'s streak, 3 `name` ended your streak.

### 50662 SatAsk — `Te` `5CC:373`, H 53640
`i16 seconds, str message`. Opens the "Hiệp sĩ còn ngồi đó chứ?" dialog with a countdown (Lùng Sát presence
check); `seconds ≤ 0` closes it. Buttons → C50661 or C50615. Server should stop Sát Trận when it times out.

### 50626 Setting — `be` `5CC:376`, H 53647
```
i32 flags, u8 n, n×i32 buffSkill          // general flags (key 0)
[if left ≥ 4]  i32 display                // key 6
[if left ≥ 8]  i32 baoVat, i32 pair       // key 13; key 12 (bit1 ghepDoi, bit2 muaHoa)
[if left ≥ 3]  u8 hoPhapLevel, str hoPhapTitle
[if left ≥ 5]  u8 isFree, str freeEnd, str freeMessage
[if left ≥ 1]  u8 intro                   // 0 none, 1 show intro once if not shown, 2 force (re)show
```
Effects: applies general flags (client toggles/hooks), display word, Bảo vật toggles, Phó bản pair toggles,
sidebar Hộ Pháp title; `isFree=1` shows "MIỄN PHÍ" badges/seals (all modes free); `intro` drives the tutorial,
which answers with Save key 15. Send it as the full struct (all optional tails present).

### 50698 HoPhap — `Ne` `5CC:436`, H 53665 (panel only)
```
u8 isEnabled, u8 level, str title, i32 exp, i32 levelExp, i32 nextExp, i32 minuteExp, i32 minuteMax,
u8 u, u × { u8 level, str text, u8 isOpen },                               // unlock list
u8 t, t × { u8 type, str title, i32 progress, i32 target, i32 exp, i32 copper, u8 isClaimed },  // 3 shown
u8 allClaimed, i32 allExp, i32 giftID, str giftName, i32 giftCount
```
Level bar = `(exp-levelExp)/(nextExp-levelExp)`. "NHẬN" enabled when `progress ≥ target && !isClaimed`.

### 50664 Goi — `Le` `5CC:474`, H 53673
```
u8 on, u8 tier,                    // tier 0 Miễn phí, 1 Premium, 2 VIP
i32 premiumLeft, i32 vipLeft,      // seconds
i32 usedToday, i32 limitToday,     // seconds of free-tier run time
u8 p, p × { u8 ma, str ten, i32 gia, i32 giaGach, i16 soNgay, i16 gioMoiNgay },
u8 f, f × { str ma, str ten, u8 goi, str the },   // `the` = tab label (e.g. "Phó bản"), goi = tier needed
str message, u8 ok
```
`on=0` disables the whole pack system (no locks, no badge). Reply to GoiOpen and GoiMua.

### 50644 Report — `Se` `5CC:391`, H 53677
```
u8 hasReport; if 1:
u8 isNew, u8 mode, str modeName, str startText, i32 durationSec, f64 exp, i32 copper, i32 soldCopper,
i32 kills, i32 eliteKills, i32 bossKills, i32 playerKills, i32 deaths, i16 runs, str stopReason,
u8 n, n × { i32 itemID, str name, u8 quality, i32 count },
[left ≥ 6] i32 assists, i16 bestStreak
[left ≥ 4] i32 soldItems
[left ≥ 12] i32 repairs, i32 repairCost, i32 repairPoor
```
"CHIẾN BÁO" window opens if `isNew=1` or after ReportGet. Send `isNew=1` when a session stops.

### 50646 Treasure — `ye` `5CC:426`, H 53681
`i32 itemID, str name, u8 quality, i32 count, str source, str mapName`. "BẢO VẬT HIỆN THẾ!" banner; emits
`trochien:treasure` (`Ry` relays it to the launcher). Send only when Save key 13 bit 1 is set.

## Minimal valid server sequences

| client sends | server replies |
|---|---|
| login → `scene:enter`: SettingGet + GoiOpen | S50626 Setting (full, `intro=0` or 1), S50664 Goi (`on=0, ok=1`), S50614 Status (restore if a session survives relog) |
| window open: HoPhapOpen | S50698 (may be `isEnabled=0`, empty lists) |
| `<Mode>Open` | the mode's info packet (ends with current Status where it has one) |
| TrainOpen(hash) | S50618 with `hasStatic=1` if hash ≠ server hash |
| `<Mode>Start` (valid) | S50614 `isRunning=1, mode=<mode>, statusText`, then autonomous work + periodic S50614 updates (`runsDone/Planned`, text). Optionally the info packet again |
| `<Mode>Start` (refused) | S50614 `isRunning=0` (the button simply stays "KHỞI HÀNH"); a system notice for the reason |
| Start while another mode runs | treat as switch: stop old, start new (only SatTranStart and `Ry` do this) |
| Stop | S50614 `isRunning=0, mode=0`; S50644 Report `isNew=1` |
| Save key k | persist; no reply needed (client already updated itself). Echo via the info packet / S50626 on next open |
| TrainMark / TruyKichTarget / SatTranName / AnOanAction / HanhTrangKeep | the same mode's info packet with updated lists |
| ThuLocClaim | S50648 ThuLoc |
| HoPhapClaim | S50698 |
| GoiMua | S50664 with `message`, `ok` |
| ReportGet | S50644 (`hasReport=0` if none) |
| SatTranConfirm | nothing (reset the presence timer) |

## Who does the work

The client drives **nothing** in any running mode: no client code reacts to `status.mode` by moving or
attacking (the only readers are UI, `Ry`, self-play, idle/power-save checks, auto-jump suppression). The
original server runs each mode autonomously (dungeon entry/clear, walking to spots, fighting, escort,
quest hand-in, selling, repairs, Bế Quan/meridian claims, PK logic, alerts). To move/fight the real character,
a server can reuse the existing treo-máy channel the client obeys (`main.js:48062–48110`, already implemented in
`server/src/gameplay/auto.cjs`): S1131 AutoState `u8 1/0` (start/stop client auto-fight), S1134 AutoTarget
`u32 charId`, S1135 AutoMove `i16 x, i16 y` (client path-finds and walks), plus normal teleport/scene packets.
The Nhiệm vụ panel text confirms this pattern ("Diệt quái: tới bãi tự treo máy … Tắt treo máy ở bãi nhiệm vụ là
Trợ Chiến dừng"): turning client auto off at the quest spot should stop the mode.

Client-side only: general flags 0–10, 13 (jump, skills, mount, whetstone, PK-target filter, spam blocks,
Du Long Đao line), display word, `Ry` launcher logic (flee/Hồi Thành Phù on PK when `biDanh=3`, stop on level/
bag full/out of HP potions, schedule of modes), self-play auto-picking train spots.

## Dependencies on other game systems

| mode | needs |
|---|---|
| Phó bản | dungeon system (`docs/PROTOCOL-PHO-BAN.md`): entries per day, party matching, Hoa Hồng revive/purchase |
| Train | monster spot table (same data as Auto Spot C1140/S1141), treo-máy (S1131–1135), bookmarks persisted |
| Vận tiêu | personal escort (carts, destinations, daily count, copper + guild contribution). Not in the server |
| Truy kích, Ân Oán, Sát Trận | PK (`docs/PROTOCOL-PK.md`): kill log per killer, online lookup by name, PK mode switching, streak/week stats |
| Săn lùng | Sóc Báu timed spawns (`docs/PROTOCOL-SOC-BAU.md`, spawns out of scope there), world boss, Mông Cổ siege, Tứ linh thú schedules |
| Nhiệm vụ | loop quests 3002/3001 (Trưởng Lão Kim Tiền Bang), Thưởng Phạt Lệnh, shop buying, main/side quest runner |
| Nhật Trình | Năng Động (daily activity score/awards), and the Thu Lộc/Phó bản/Vận tiêu/Nhiệm vụ/Train modes |
| Thu Lộc | free daily gifts / welfare (`docs/PROTOCOL-WELFARE.md`) |
| Hành Trang | NPC sell prices, item quality, keep list |
| Tổng quát | Bế Quan (`docs/PROTOCOL-BE-QUAN.md`), meridian, copper repair |
| Hộ Pháp, Gói | Trợ Chiến's own level/XP and pack purchases (gold) |

## Uncertain

- Status `state` is never read; any value works.
- Save key 16 meaning (launcher-frame presence) is a guess.
- Sát Trận `names[].type` value for "skip" (only `1 = priority` is tested by the client).
- Hộ Pháp task `type`, Alert `type` values other than 2/3, Thu Lộc source flags and their names, `openDays`
  format, `autoMinutes`, `copperCost` semantics: display-only, server-defined.
- Whether the original server sent the mode info packet in addition to Status after Start; the client works
  with Status alone.

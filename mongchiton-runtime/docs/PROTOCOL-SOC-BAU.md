# Sóc Báu / Tầm Bảo (treasure squirrel), client module `twitchgift`

Build `7c1bebf98598`. Server module: `server/src/gameplay/squirrel.cjs`. LOCAL reward table:
`server/data/squirrel.json` (the original table is not in the client). Covers Thông Lam/Lục/Tím
(3100/3200/3300), the friendship points (Độ hảo hữu) and the five gold nuts (3011-3015). Out of scope:
hammers (1116-1118), gift packs (S1307/S1313), timed squirrel spawns.

## Where it was read
- `src/main.js` (store `twitchgift`, opcodes, S handlers), `src/chunk-I7TJOWW2.js` (box ids, npc func 18,
  readers `H` Award, `bt` S1300, `mt` S1304), `src/chunk-2STCAOLI.js` (panel: show -> open 1108,
  take -> receive 1110, close -> check 1112, friend 1113; tier tables `ot`/`at`).
- NPC 9997 "Sóc Báu" (Tương Dương) has captured menu func 18, which makes the client open the panel itself.

## Client to server
| id | name | body | server |
|---|---|---|---|
| 1108 | open | i32 box | box in {3100,3200,3300,3011-3015}. Pending prize: resend S1300 (resume, free). Otherwise spend 1 nut, draw 16 awards + the winning cell, persist, send S1300 |
| 1110 | receive | i32 box, u8 0 | grant the pending prize; bag full keeps it pending; success sends S1303 (not S1302, see below) + inventory snapshot |
| 1112 | check | - | pending prize -> S1306 box |
| 1113 | friend | - | S1304 (see Friendship) |
| 1114 | claim | - | grant every reached gold nut not yet claimed today, then S1304 + inventory snapshot |
| 1109 roll, 1111 missed, 1115 take (i32,i16), 1116 hammerOpen (i32), 1117/1118 (i16,i32,u8,i32), 1119 choose (i32,i16,u8) | | | consumed, no-op |

All sizes are declared in `packets.sizes` (merged into `codec.validate()`); a wrong length closes the socket.

## Server to client
- **S1300** `u8 panel(0), u8 state(0 new / 2 resume), u8 n, n x Award, Award hit, i32 box`.
  Award = `i32 id, i32 pos(1..16), u8 quality, i16 count, u8 hot, u8 stars, u8 optN(0), u8 bind`.
  The client finds the winning cell as the index of the award whose `pos` equals `hit.pos`, so the hit is
  always a copy of one of the 16 awards.
- S1302 `i32 box` clear — never sent after a receive: the panel's `clear()` calls `stopTimers()`, which
  resets its `sent` flag, so the following S1303 `onNext()` skips `setLingjiang()` and the old board stays
  up until the panel is reopened. S1303 `i32 box` ready for next (resets the board when `sent` is set), S1304 `i32 points, u8 n(5), n x i16`,
  S1305 `i32 box` open the gold-nut panel, S1306 `i32 box` unclaimed prize reminder,
  S1308 `i32 itemId` open the normal panel from the item.

## State and rules
- `role.squirrel = { pending: {box, awards:[{itemId,count,hot,pos}], hit} | null, friend: {day, points, claimed[5]} }`.
  One pending prize at a time (normal or gold); opening another box while one is pending resumes the pending
  one. Closing the panel or relogging never loses a spent nut: login pushes S1306 only when a prize is pending.
- Double-clicking a Thông sends S1308 (normal) or S1305 (gold) and consumes nothing; the nut is spent on
  "Hiện bảo vật" (1108).
- Each play draws 16 distinct pool entries by weight, then the winning cell by weight among them. Pools hold
  only catalog item ids (unknown ids are skipped with a warning at load). Mount-soul items
  (Kim Ngưu / Sát Lang / Thánh Hổ Thần Hồn) keep about 1% weight. Quality/stars/options are always 0 on the
  wire, so what is shown is what `inventory.grant` hands over.
- Before S1300/S1304/S1305/S1308 the server sends the S240 definitions (and S1442 qualities) of every
  involved item id through `inventory.held`; without them the client draws a red "!" icon.

## Friendship (Độ hảo hữu) and gold nuts
- Day = date in UTC+7, checked lazily on every access; the counter and the claims reset at 24:00.
- Opening Lam/Lục/Tím adds +1/+2/+3 points (cap 1500). Resuming and gold boxes add nothing.
- Tiers 100/300/600/1000/1500 map to 3011 Kinh nghiệm, 3012 Chân khí, 3013 Bí kíp, 3014 Đá quý, 3015 Đầy sao.
  S1304 = `i32 points, u8 5, 5 x i16`; each i16 is 1 when points >= tier and not yet claimed today.
- Claim (1114) gives 1 of each claimable nut; a full bag leaves the failed ones unclaimed with a notice.
- Gold pools (LOCAL, `squirrel.json`): 3011 tu vi / kinh nghiệm pills (Sơ..Võ Tu Đơn, Kinh Nghiệm Đơn, Hộp
  Kinh Nghiệm); 3012 chân khí pills (the catalog has only 5 such items, so a few ids repeat with different
  counts); 3013 complete bí kíp; 3014 gems of grade 1-7 plus Cấp 10, higher grades rarer; 3015 the 4
  purple-tagged armors plus top-grade (g100/g120) gear. Stars are not granted for 3015 (the grant path cannot
  carry them), so the gear is not the 10-star purple the original describes.
- Layouts are proven with copies of the client readers in `server/tests/squirrel.test.cjs`; the friend panel
  and the gold panel flow have not been verified in a real browser.

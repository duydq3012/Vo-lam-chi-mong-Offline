# Auto-fight and self-play (Tự đánh / Tự chơi)

Code: `server/src/gameplay/auto.cjs`, `auto-spot.cjs`. Client: build `7c1bebf98598`, `main.js` (self-play)
and `m-treo-may-*.js` (panel).

## Packets added here

| packet | body |
|---|---|
| C1140 ask for a grinding spot | empty |
| S1141 spot | `i32 sceneId, i16 x, i16 y, i32 monsterId, u16 level, str name`; `sceneId` 0 = fight in place |

## Behaviour

- **Grinding spot** (level band is a local rule): a real field spawn with level in `[level-10, level+2]`,
  on the nearest map reachable through portals whose level limits the role meets; dungeons and bosses are
  never suggested. With nothing in the band, the strongest monsters below it.
- **Target order:** monsters that advance an active quest objective (kill targets and drop sources), then
  the nearest, both within `afkRangeCount`.
- **Selected skill not usable** (not learned, wrong faction): the basic attack is used and the player is
  told once. The stored choice is kept.
- **`afkTime`** counts active time only; a pause extends the deadline by its length.
- **`isAutoUseCharExp` / `isAutoUseCharZhenqi`** ("x2" in the panel): use item 1101 / 1102 from the bag
  while no pill of that kind is running. The x5/x10 pills are never used automatically.
- **`isAfkOverComeback`** ("Đóng tự đánh, về thành ngồi"): when `afkTime` runs out (not on a manual stop),
  the role returns to Tương Dương (the starter map below its level limit, local rule) and sits. Nothing
  happens when dead, in a dungeon copy, arena, duel or PK.
- **S320 `shopNeed`** is 1 at a merchant selling an item an unfinished collect objective still needs. The
  server does not buy it.

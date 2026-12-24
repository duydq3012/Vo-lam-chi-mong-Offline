// Self-play ("Tự chơi") and buy-at-shop main quests.
//
// The client's self-play (main.js H_ / alh) treats a kind-3 "Thu thập" objective like a kill: it walks to the
// objective point and sends C 1121 (start auto). It has no shop branch, so a quest whose item is only sold in
// a shop (Mua Thuốc: Linh Lộ at Lưu Thủ Nghĩa) made the character grind forever. kind 3 counts the bag, so the
// server only has to put the item there: once S 322 reports the quest done, self-play stops auto and walks to
// the hand-in NPC by itself.
//
// LOCAL rule (the original server is not known to do this): when C 1121 starts auto within 8 tiles of such an
// objective point (the client's own range), and a merchant on that scene sells the item, buy what is missing
// at the shop price instead of starting combat. No S 1131 is sent, so the client shows no "auto stopped" toast.
// Without enough copper (or bag space) auto starts as usual and the buy is retried every 3 s; once it works,
// auto is stopped so self-play can hand the quest in.
const RANGE = 8;
const RETRY_MS = 3000;
const NOTICE_MS = 30000;

module.exports = function createQuestBuy({ send, tasks, inventory, stopAuto, now = Date.now }) {
  const notice = (ws, text) => send(ws, 112, (w) => w.u8(1).str(text));

  // The first open main-quest objective near the role that a merchant on this scene can fill.
  function candidate(ws) {
    const r = ws.role;
    for (const { task, objective: v, have } of tasks.openObjectives(r)) {
      if (task.type !== 1 || v.kind !== 3 || v.drop || !v.sceneId || v.sceneId !== r.scene) continue;
      if (Math.max(Math.abs(r.x - v.x), Math.abs(r.y - v.y)) > RANGE) continue;
      if (!inventory.sceneSeller(r.scene, v.id)) continue;
      return { task, objective: v, count: v.need - have };
    }
    return null;
  }

  // true: bought; false: a buy is wanted but failed; null: nothing to buy here.
  function attempt(ws) {
    const c = candidate(ws);
    if (!c) {
      ws.questBuyPending = 0;
      return null;
    }
    const res = inventory.buyFromScene(ws, c.objective.id, c.count);
    if (res.ok) {
      ws.questBuyPending = 0;
      notice(ws, `Tự chơi: đã mua ${c.count} ${res.name} (${res.cost} đồng) cho nhiệm vụ ${c.task.name}.`);
      tasks.refresh(ws);
      return true;
    }
    ws.questBuyPending = c.task.id;
    const t = now();
    if (!ws.questBuyNoticeAt || t - ws.questBuyNoticeAt >= NOTICE_MS) {
      ws.questBuyNoticeAt = t;
      notice(ws, res.reason === 'copper'
        ? `Cần ${res.cost} đồng để mua ${res.name}, tự đánh quái kiếm thêm đồng.`
        : `Túi đồ đầy, chưa mua được ${res.name || c.objective.name}.`);
    }
    return false;
  }

  // C 1121 start: true when the buy replaced starting auto.
  function onAutoStart(ws) {
    if (!ws.ready || !ws.role) return false;
    ws.questBuyAt = now() + RETRY_MS;
    return attempt(ws) === true;
  }

  // Per auto tick, while a buy is pending.
  function retry(ws) {
    if (!ws.questBuyPending || !ws.auto) return;
    const t = now();
    if (t < (ws.questBuyAt || 0)) return;
    ws.questBuyAt = t + RETRY_MS;
    if (attempt(ws) === true) stopAuto(ws);
  }

  return { onAutoStart, retry };
};

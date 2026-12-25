// Giao dịch (player-to-player trade). Wire layout from the original client, build 7c1bebf98598:
// - src/chunk-XH24KRKJ.js exports the server ids (`H`), the client ops (`q`), the money kinds
//   (`Y` = 1 đồng, `z` = 2 tpoint), the 5-row limit (`S`) and the TradeBook readers (`D`).
// - src/main.js module "trade" sends every request as C 870 `u8 op` + body.
// Item records are the ItemStore layout (economy-wire.cjs writeRecord).
//
// Nothing moves while the window is open: offers only record {slot,id,count} plus a snapshot of
// the instance. Both sides lock, both confirm, then commit() re-checks everything and swaps in one
// synchronous step, rolling back on any failure, and calls save() once.
const { reader, writeRecord } = require('./economy-wire.cjs');
const events = require('../monitoring/event-log.cjs');
const defaultLedger = require('../monitoring/economy.cjs');
const { IRON_ID } = require('./item-rules.cjs');
const rules = require('../../data/economy.json');   // LOCAL: tradeTax, read at call time (admin edits apply live)

const IN = 870;
const S = { Invite: 871, Open: 872, Items: 873, Money: 874, Mount: 875, Lock: 876, Result: 877 };
const C = { Request: 1, Answer: 2, Cancel: 3, AddItem: 4, RemoveItem: 5, Money: 6, AddMount: 7,
  RemoveMount: 8, Lock: 9, Confirm: 10 };
// Body size after the op byte, per op.
const SIZES = { 1: 4, 2: 5, 3: 0, 4: 4, 5: 4, 6: 9, 7: 4, 8: 4, 9: 0, 10: 0 };
const COPPER = 1, GOLD = 2;
const MAX_ITEMS = 5;
const I32_MAX = 0x7fffffff;
// Local rules (the client carries no numbers for these).
const INVITE_MS = 60000;   // how long an invite can be answered
const RANGE = 10;          // tiles, to invite and to accept
const KEEP_RANGE = 20;     // tiles, beyond which an open trade is cancelled

module.exports = function trade({ send, clients, save, inventory, refresh = () => {}, now = Date.now, ledger = defaultLedger }) {
  const notice = (ws, text) => send(ws, 112, w => w.u8(1).str(text));
  const online = id => [...clients].find(p => p.ready && p.role?.id === id);
  const invites = new Map();               // `${targetId}:${fromId}` -> expiry
  const gone = p => !clients.has(p) || (p.readyState !== undefined && p.readyState !== 1);
  const dead = p => (p.role.combat?.hp ?? 1) <= 0;
  // Same scene id is not enough inside dungeons: each private copy has its own world key (entity.place).
  const far = (a, b, range) => a.role.scene !== b.role.scene || (a.entity?.place ?? a.role.scene) !== (b.entity?.place ?? b.role.scene) ||
    Math.max(Math.abs(a.role.x - b.role.x), Math.abs(a.role.y - b.role.y)) > range;
  const side = ws => ws.trade?.sides.get(ws);
  const peerOf = ws => ws.trade?.ws.find(p => p !== ws);
  const both = (t, id, fn) => { for (const p of t.ws) send(p, id, fn); };

  function items(t, owner) {
    const s = t.sides.get(owner);
    // The partner's client may not know a non-core item yet: send its S240 definition first, or the
    // trade window shows a bare id with no icon.
    for (const p of t.ws) inventory.held?.(p, s.items.map(o => o.item));
    both(t, S.Items, w => { w.i32(owner.role.id).u8(s.items.length); for (const o of s.items) writeRecord(w, o.item); });
  }
  function money(t, owner) {
    const s = t.sides.get(owner);
    both(t, S.Money, w => w.i32(owner.role.id).f64(s.copper).i32(s.gold));
  }
  // Ends the trade for both sides. `texts` maps a socket to its own message.
  function close(t, texts) {
    for (const p of t.ws) {
      if (p.trade === t) delete p.trade;
      send(p, S.Result, w => w.u8(0).str(texts.get(p) || texts.get(null) || 'Giao dịch đã bị hủy.'));
    }
  }
  function cancel(t, text) {
    events.emit('trade', t.ws[0], { action: 'cancel', with: t.ws[1].role.id });
    close(t, new Map([[null, text]]));
  }

  function bagItem(r, slot) {
    const inv = r.inventory;
    return slot >= 100 && slot < 100 + inv.pages * 30 ? inv.slots.find(it => it.slot === slot) : undefined;
  }
  function commit(t) {
    const [a, b] = t.ws, A = t.sides.get(a), B = t.sides.get(b);
    for (const p of t.ws) if (gone(p) || !p.ready || p.entity !== t.sides.get(p).entity || dead(p)) return cancel(t, 'Giao dịch bị hủy.');
    if (far(a, b, KEEP_RANGE)) return cancel(t, 'Hai bên cách nhau quá xa, giao dịch bị hủy.');
    for (const [p, s] of [[a, A], [b, B]]) {
      for (const o of s.items) {
        const it = bagItem(p.role, o.slot);
        if (!it || JSON.stringify(it) !== o.snap) return cancel(t, 'Vật phẩm giao dịch đã thay đổi, giao dịch bị hủy.');
      }
      if (s.copper > (p.role.copper || 0) || s.gold > (p.role.wallet?.gold || 0))
        return cancel(t, `${p.role.name} không đủ tiền, giao dịch bị hủy.`);
    }
    // LOCAL: offered copper arrives minus the trade tax; tpoint is not taxed.
    A.tax = defaultLedger.taxOf(A.copper, rules.tradeTax); B.tax = defaultLedger.taxOf(B.copper, rules.tradeTax);
    const copperA = a.role.copper - A.copper + B.copper - B.tax, copperB = b.role.copper - B.copper + A.copper - A.tax;
    const goldA = a.role.wallet.gold - A.gold + B.gold, goldB = b.role.wallet.gold - B.gold + A.gold;
    if (![copperA, copperB, goldA, goldB].every(Number.isSafeInteger)) return cancel(t, 'Số tiền vượt giới hạn, giao dịch bị hủy.');
    const backup = t.ws.map(p => structuredClone(p.role.inventory));
    const restore = () => t.ws.forEach((p, i) => { p.role.inventory = backup[i]; });
    const fromA = inventory.take(a.role, A.items.map(o => o.item));
    const fromB = fromA && inventory.take(b.role, B.items.map(o => o.item));
    if (!fromA || !fromB) { restore(); return cancel(t, 'Vật phẩm giao dịch đã thay đổi, giao dịch bị hủy.'); }
    if (!inventory.receive(a.role, fromB)) { restore(); return cancel(t, `Túi đồ của ${a.role.name} không đủ chỗ, giao dịch bị hủy.`); }
    if (!inventory.receive(b.role, fromA)) { restore(); return cancel(t, `Túi đồ của ${b.role.name} không đủ chỗ, giao dịch bị hủy.`); }
    a.role.copper = copperA; b.role.copper = copperB; a.role.wallet.gold = goldA; b.role.wallet.gold = goldB;
    ledger.transfer('trade', a.role, b.role, A.copper, A.tax);
    ledger.transfer('trade', b.role, a.role, B.copper, B.tax);
    const iron = list => list.reduce((n, it) => n + (it.id === IRON_ID ? it.count : 0), 0);
    ledger.received?.('trade', a.role, b.role, { iron: iron(fromA), tpoint: A.gold });
    ledger.received?.('trade', b.role, a.role, { iron: iron(fromB), tpoint: B.gold });
    save();
    // `s` is what the other side offered, i.e. what `p` receives.
    for (const [p, got, s] of [[a, fromB, B], [b, fromA, A]]) {
      delete p.trade;
      const from = (p === a ? b : a).role, net = s.copper - s.tax;
      events.emit('trade', p, { action: 'complete', with: from.id, items: got.map(it => ({ item: it.id, count: it.count })), copper: s.copper, tax: s.tax, gold: s.gold });
      send(p, S.Result, w => { w.u8(1).f64(net).i32(s.gold).str('').u8(got.length); for (const it of got) w.i32(it.id).i32(it.count); });
      if (s.tax) notice(p, `Nhận ${net} đồng từ ${from.name} (đã trừ thuế ${defaultLedger.percent(rules.tradeTax)}: ${s.tax} đồng).`);
      inventory.snapshot(p); inventory.wallet(p); refresh(p);
    }
  }

  function request(ws, targetId) {
    const target = online(targetId);
    if (!ws.ready || !target || target === ws || far(ws, target, RANGE)) return notice(ws, 'Người chơi không ở gần hoặc không trực tuyến.');
    if (require('./settings.cjs').refuses(target.role, require('./settings.cjs').REFUSE.trade)) return notice(ws, 'Người chơi này đã từ chối giao dịch.');
    if (ws.trade) return notice(ws, 'Bạn đang giao dịch.');
    if (target.trade) return notice(ws, `${target.role.name} đang bận giao dịch.`);
    if (dead(ws) || dead(target)) return notice(ws, 'Không thể giao dịch khi đã tử vong.');
    invites.set(`${targetId}:${ws.role.id}`, now() + INVITE_MS);
    send(target, S.Invite, w => w.i32(ws.role.id).str(ws.role.name));
    notice(ws, `Đã gửi lời mời giao dịch tới ${target.role.name}.`);
    events.emit('trade', ws, { action: 'request', with: targetId });
  }
  function answer(ws, accept, fromId) {
    const key = `${ws.role.id}:${fromId}`, until = invites.get(key);
    invites.delete(key);
    const from = online(fromId);
    if (!until || until < now() || !from) return notice(ws, 'Lời mời giao dịch đã hết hạn.');
    if (!accept) return notice(from, `${ws.role.name} từ chối giao dịch.`);
    if (ws.trade || from.trade) return notice(ws, 'Một bên đang bận giao dịch.');
    if (!ws.ready || far(ws, from, RANGE)) return notice(ws, 'Hai bên cách nhau quá xa.');
    if (dead(ws) || dead(from)) return notice(ws, 'Không thể giao dịch khi đã tử vong.');
    events.emit('trade', ws, { action: 'accept', with: fromId });
    const t = { ws: [from, ws], sides: new Map() };
    for (const p of t.ws) {
      // The entity is recreated on every scene entry, so a changed one means the side left the map.
      t.sides.set(p, { items: [], copper: 0, gold: 0, locked: false, confirmed: false, entity: p.entity });
      p.trade = t;
      const peer = t.ws.find(v => v !== p).role;
      send(p, S.Open, w => w.i32(peer.id).str(peer.name).u16(peer.level || 1));
    }
  }

  function handle(ws, id, b) {
    if (id !== IN) return false;
    if (!b.length) throw Error('trade length');
    const op = b[0];
    if (SIZES[op] === undefined) return true;
    if (b.length !== 1 + SIZES[op]) throw Error('trade length');
    const rd = reader(b, 1, 'trade');
    if (op === C.Request) { request(ws, rd.i32()); return true; }
    if (op === C.Answer) { const accept = rd.u8() !== 0; answer(ws, accept, rd.i32()); return true; }
    const t = ws.trade, s = side(ws);
    if (!t) return true;
    if (op === C.Cancel) {
      events.emit('trade', ws, { action: 'cancel', with: peerOf(ws)?.role.id });
      close(t, new Map([[ws, 'Bạn đã hủy giao dịch.'], [peerOf(ws), `${ws.role.name} đã hủy giao dịch.`]]));
      return true;
    }
    if (op === C.Confirm) {
      if (!t.ws.every(p => t.sides.get(p).locked) || s.confirmed) return true;
      s.confirmed = true;
      if (t.ws.every(p => t.sides.get(p).confirmed)) commit(t);
      else notice(peerOf(ws), `${ws.role.name} đã xác nhận giao dịch.`);
      return true;
    }
    if (s.locked) return true;                       // a locked offer never changes
    if (op === C.Lock) { s.locked = true; both(t, S.Lock, w => w.i32(ws.role.id).u8(1)); return true; }
    if (op === C.AddMount || op === C.RemoveMount) { notice(ws, 'Server local chưa hỗ trợ giao dịch thú cưỡi.'); return true; }
    if (op === C.AddItem || op === C.RemoveItem) {
      const slot = rd.i16();
      if (op === C.RemoveItem) { s.items = s.items.filter(o => o.slot !== slot); items(t, ws); return true; }
      const it = bagItem(ws.role, slot);
      if (!it) return true;
      if (it.bind) { notice(ws, 'Vật phẩm đã khóa, không thể giao dịch.'); return true; }
      if (s.items.some(o => o.slot === slot)) return true;
      if (s.items.length >= MAX_ITEMS) { notice(ws, `Mỗi lần chỉ giao dịch tối đa ${MAX_ITEMS} vật phẩm.`); return true; }
      s.items.push({ slot, item: { ...it }, snap: JSON.stringify(it) });
      items(t, ws);
      return true;
    }
    if (op === C.Money) {
      const kind = rd.u8(), amount = rd.f64();
      if (!Number.isSafeInteger(amount) || amount < 0 || amount > I32_MAX && kind === GOLD) return true;
      if (kind === COPPER) {
        if (amount > (ws.role.copper || 0)) { notice(ws, 'Không đủ đồng.'); return true; }
        s.copper = amount;
      } else if (kind === GOLD) {
        if (amount > (ws.role.wallet?.gold || 0)) { notice(ws, 'Không đủ tpoint.'); return true; }
        s.gold = amount;
      } else return true;
      money(t, ws);
      return true;
    }
    return true;
  }

  // Disconnect, scene change, death or distance ends the trade. Runs from every client's tick, so
  // the side still online notices when the other one has gone.
  function tick(ws) {
    if (invites.size) { const at = now(); for (const [key, until] of invites) if (until < at) invites.delete(key); }
    const t = ws.trade;
    if (!t) return;
    const left = t.ws.find(gone);
    if (left) return close(t, new Map([[left, 'Giao dịch bị hủy.'], [null, 'Đối phương đã rời mạng, giao dịch bị hủy.']]));
    if (t.ws.some(p => !p.ready || p.entity !== t.sides.get(p).entity)) return cancel(t, 'Đã rời khỏi khu vực, giao dịch bị hủy.');
    if (t.ws.some(dead)) return cancel(t, 'Có người tử vong, giao dịch bị hủy.');
    if (far(t.ws[0], t.ws[1], KEEP_RANGE)) return cancel(t, 'Hai bên cách nhau quá xa, giao dịch bị hủy.');
  }
  function logout(ws) { if (ws.trade) close(ws.trade, new Map([[ws, 'Giao dịch bị hủy.'], [null, 'Đối phương đã rời mạng, giao dịch bị hủy.']])); }

  return { handle, tick, logout };
};
module.exports.IN = IN;
module.exports.S = S;
module.exports.C = C;

// Bày bán / Mua hàng (随身摊位, the portable player stall). Wire layout from the original client,
// build 7c1bebf98598:
// - src/chunk-BIDSEZE7.js exports the client ids (`S`), server ids (`f`), the default open rows
//   (`r` = 10), the most rows a stall can open (`d` = 20), the stall-name and search-key lengths
//   (`L` = 18, `w` = 12), the search kinds (`b`), the sale-log length (`h` = 20) and the readers
//   (`l`: readMine, readShop, readMarket, readSold).
// - src/main.js module "stall" builds the requests: List `i16 slot, i32 copper, i32 gold`,
//   Remove `i16 slot`, Name `str`, View `i32 owner`, Buy `i32 owner, i16 slot, u32 lot, i32 itemId,
//   i32 copper, i32 gold, i32 count`, Market `i16 page, u8 kind, str key`. The market list shows
//   10 rows a page (its row number is `(page-1)*10+i`).
//
// A listed stack leaves the bag and is held on the seller's role (`role.stall.rows`) until it is
// sold, taken back, or expires; expired stock goes back by mail. Listings persist offline and can
// be bought from an offline seller, whose money is credited directly. The price is the whole
// stack's, in đồng and/or tpoint.
const { reader, writeRecord, itemName, fold } = require('./economy-wire.cjs');
const events = require('../monitoring/event-log.cjs');
const defaultLedger = require('../monitoring/economy.cjs');
const { IRON_ID } = require('./item-rules.cjs');
const { isBot } = require('../monitoring/bot-accounts.cjs');
const rules = require('../../data/economy.json');   // LOCAL: stallTax, read at call time (admin edits apply live)

const C = { List: 2120, Remove: 2121, Name: 2122, View: 2123, Buy: 2124, Market: 2125 };
const S = { Mine: 2140, View: 2141, Market: 2142, Sold: 2143 };
const KIND = { Seller: 0, Item: 1, Soul: 2, None: 10 };
const OPEN = 10, OPEN_MAX = 20, NAME_MAX = 18, KEY_MAX = 12, LOG_MAX = 20, PER_PAGE = 10;
const LISTING_MS = 3 * 86400000;   // local rule: unsold stock goes home by mail after 3 days
const SWEEP_MS = 30000;
const EXPAND_ITEM = 991401;          // Bùa Mở Quầy, main.js stall module `Se`
const ids = new Set(Object.values(C));

module.exports = function stall({ send, clients, roles, save, inventory, mail, refresh = () => {}, now = Date.now, ledger = defaultLedger }) {
  const notice = (ws, text) => send(ws, 112, w => w.u8(1).str(text));
  const online = r => [...clients].find(p => p.role === r);
  function state(r) {
    r.stall ??= { name: '', open: OPEN, rows: [], next: 1, log: [] };
    return r.stall;
  }
  function rows(w, s) {
    w.u8(s.rows.length);
    for (const row of s.rows) writeRecord(w, row.item, row.slot).i32(row.copper).i32(row.gold).u32(row.lot);
  }
  // The client's stall panels draw a row from the item's S240 definition and never ask for a missing
  // one, and the login S240 has the core catalog only: a listed publisher item (no longer in the bag
  // after a relog, or never held by the buyer) would show as "Vật phẩm <id>" with no icon.
  const defsFor = (ws, s) => inventory.held(ws, s.rows.map(row => row.item));
  function mine(ws) {
    const s = state(ws.role);
    defsFor(ws, s);
    send(ws, S.Mine, w => { w.str(s.name); rows(w, s); w.u8(s.open); });
  }
  function view(ws, owner) {
    const s = state(owner);
    defsFor(ws, s);
    send(ws, S.View, w => { w.i32(owner.id).str(owner.name).u16(owner.level || 1).str(s.name); rows(w, s); });
  }
  function sold(ws, entry) {
    const t = new Date(entry.at + 7 * 3600000);   // the game runs on Vietnam time
    send(ws, S.Sold, w => w.u8(t.getUTCHours()).u8(t.getUTCMinutes()).u8(t.getUTCSeconds()).str(entry.buyer).str(entry.item).i32(entry.copper).i32(entry.gold));
  }
  function login(ws) {
    sweep(true);
    mine(ws);
    for (const entry of state(ws.role).log) sold(ws, entry);
  }

  // Expired stock goes back to its seller by mail, online or not.
  let swept = 0;
  function sweep(force = false) {
    const at = now();
    if (!force && at - swept < SWEEP_MS) return;
    swept = at;
    for (const r of roles()) {
      const s = r.stall;
      if (!s?.rows.length) continue;
      const old = s.rows.filter(row => row.at + LISTING_MS <= at);
      if (!old.length) continue;
      s.rows = s.rows.filter(row => !old.includes(row));
      for (const row of old) {
        const { slot, ...item } = row.item;
        mail.deliver(r, { from: 'Gian hàng', title: 'Hàng bày bán đã hết hạn',
          body: `Món hàng [${itemName(item.id)}] x${item.count} đã hết hạn bày bán và được gửi trả lại.`, items: [item] });
      }
      save();
      const ws = online(r);
      if (ws) mine(ws);
    }
  }

  // Operator recall (admin bot panel): takes rows off the market, all or one item's. Stock goes back
  // to the bag, or by mail when the bag cannot take it. Returns what moved.
  function recall(r, itemId) {
    const s = r.stall, out = [];
    const picked = s?.rows.filter(row => itemId === undefined || row.item.id === itemId) || [];
    for (const row of picked) {
      const { slot, ...item } = row.item;
      const bagged = inventory.receive(r, [item]);
      if (!bagged) mail.deliver(r, { from: 'Gian hàng', title: 'Hàng bày bán được trả lại',
        body: `Món hàng [${itemName(item.id)}] x${item.count} được gỡ khỏi gian hàng và gửi trả lại.`, items: [item] });
      s.rows = s.rows.filter(v => v !== row);
      out.push({ id: item.id, count: item.count, via: bagged ? 'bag' : 'mail' });
    }
    if (out.length) {
      save();
      const ws = online(r);
      if (ws) { inventory.snapshot(ws); mine(ws); }
    }
    return out;
  }

  function list(ws, slot, copper, gold) {
    const r = ws.role, s = state(r), inv = r.inventory;
    if (copper < 0 || gold < 0) return;
    if (copper === 0 && gold === 0) return notice(ws, 'Tổng giá vật phẩm không được là 0!');
    if (s.rows.length >= s.open) return notice(ws, `Bày bán đã đạt giới hạn ${s.open} món!`);
    const it = slot >= 100 && slot < 100 + inv.pages * 30 ? inv.slots.find(v => v.slot === slot) : null;
    if (!it) return;
    if (it.bind) return notice(ws, 'Vật phẩm đã khóa, không thể bày bán.');
    if (ws.trade) return notice(ws, 'Đang giao dịch, không thể bày bán.');
    const [item] = inventory.take(r, [{ slot, id: it.id, count: it.count }]) || [];
    if (!item) return;
    const used = new Set(s.rows.map(row => row.slot));
    let at = 1;
    while (used.has(at)) at++;
    s.rows.push({ lot: s.next++, slot: at, item, copper, gold, at: now() });
    save();
    inventory.snapshot(ws);
    mine(ws);
  }
  function remove(ws, slot) {
    const r = ws.role, s = state(r), row = s.rows.find(v => v.slot === slot);
    if (!row) return;
    const { slot: _, ...item } = row.item;
    if (!inventory.receive(r, [item])) return notice(ws, 'Túi đồ đã đầy, không thể cất hàng.');
    s.rows = s.rows.filter(v => v !== row);
    save();
    inventory.snapshot(ws);
    mine(ws);
  }
  function buy(ws, ownerId, want) {
    const r = ws.role, owner = roles().find(v => v.id === ownerId);
    if (!owner) return notice(ws, 'Không tìm thấy gian hàng.');
    if (owner === r) return notice(ws, 'Không thể mua hàng của chính mình.');
    const s = state(owner), row = s.rows.find(v => v.lot === want.lot && v.slot === want.slot);
    if (!row || row.item.id !== want.id || row.item.count !== want.count || row.copper !== want.copper || row.gold !== want.gold) {
      view(ws, owner);
      return notice(ws, 'Món hàng đã được bán hoặc đã thay đổi.');
    }
    r.wallet ??= { gold: 0, locked: 0 }; owner.wallet ??= { gold: 0, locked: 0 };
    if ((r.copper || 0) < row.copper) return notice(ws, 'Không đủ đồng.');
    if ((r.wallet.gold || 0) < row.gold) return notice(ws, 'Không đủ tpoint.');
    // LOCAL: the seller pays the stall tax out of the copper price; tpoint is not taxed.
    const tax = defaultLedger.taxOf(row.copper, rules.stallTax), net = row.copper - tax;
    const copper = (owner.copper || 0) + net, gold = (owner.wallet.gold || 0) + row.gold;
    if (!Number.isSafeInteger(copper) || !Number.isSafeInteger(gold)) return notice(ws, 'Người bán không thể nhận thêm tiền.');
    const { slot, ...item } = row.item;
    if (!inventory.receive(r, [item])) return notice(ws, 'Túi đồ không đủ chỗ.');
    s.rows = s.rows.filter(v => v !== row);
    r.copper -= row.copper; r.wallet.gold -= row.gold;
    owner.copper = copper; owner.wallet.gold = gold;
    ledger.transfer('stall', r, owner, row.copper, tax);
    ledger.received?.('stall', owner, r, { iron: item.id === IRON_ID ? item.count : 0 });
    ledger.received?.('stall', r, owner, { tpoint: row.gold });
    if (isBot(owner) && !isBot(r)) ledger.botSale?.(item.id, item.count);
    const taxed = tax ? ` (đã trừ thuế ${defaultLedger.percent(rules.stallTax)}: ${tax} đồng)` : '';
    const entry = { at: now(), buyer: r.name, item: itemName(item.id), copper: row.copper, gold: row.gold };
    s.log.push(entry);
    if (s.log.length > LOG_MAX) s.log.splice(0, s.log.length - LOG_MAX);
    save();
    inventory.snapshot(ws); inventory.wallet(ws); refresh(ws);
    view(ws, owner);
    notice(ws, `Đã mua [${entry.item}] x${item.count}.`);
    events.emit('item', ws, { action: 'buy', item: item.id, count: item.count, source: 'stall', seller: owner.id, copper: row.copper, tpoint: row.gold });
    events.emit('item', owner, { action: 'sell', item: item.id, count: item.count, source: 'stall', buyer: r.id, copper: row.copper, tpoint: row.gold });
    const seller = online(owner);
    // The sale log shows the listed price; the notice (or mail) says what arrived after tax.
    if (seller) {
      mine(seller); sold(seller, entry); inventory.wallet(seller); refresh(seller);
      if (tax) notice(seller, `${r.name} mua [${entry.item}] x${item.count}, bạn nhận ${net} đồng${taxed}.`);
    } else mail.deliver(owner, { from: 'Gian hàng', title: 'Hàng đã bán',
      body: `${r.name} mua [${entry.item}] x${item.count}, bạn nhận được ${net} đồng và ${row.gold} tpoint${taxed}.` });
  }
  function market(ws, n, kind, key) {
    const k = fold(key.slice(0, KEY_MAX));
    const match = r => {
      if (kind === KIND.None || !k) return true;
      if (kind === KIND.Seller) return fold(r.name).includes(k);
      if (kind === KIND.Item) return r.stall.rows.some(row => fold(itemName(row.item.id)).includes(k));
      return false;                    // KIND.Soul: mounts are not sold on this server
    };
    const all = roles().filter(r => r.stall?.rows.length && match(r));
    const pages = Math.max(1, Math.ceil(all.length / PER_PAGE)), at = Math.min(Math.max(1, n), pages);
    const shown = all.slice((at - 1) * PER_PAGE, at * PER_PAGE);
    send(ws, S.Market, w => {
      w.i16(pages).i16(at).u8(shown.length);
      for (const r of shown) w.i32(r.id).str(r.name).i32(r.level || 1).str(r.stall.name).u8(r.stall.rows.length).u8(0);
      w.i16(all.length);
    });
  }

  // Bùa Mở Quầy (991401): the client's stall panel asks to use one bag copy (C260 `i32 itemId,
  // i16 slot, i32 count`, count 1) when every row is taken, and its desc reads "each one opens 1 more
  // row, up to 20". At 20 rows it is refused and kept. Runs before inventory's C260 handler.
  function expand(ws, slot, count) {
    const r = ws.role, s = state(r);
    if (s.open >= OPEN_MAX) return notice(ws, `Gian hàng đã mở tối đa ${OPEN_MAX} ô.`);
    const n = Math.min(count, OPEN_MAX - s.open);
    if (!(n > 0) || !inventory.take(r, [{ slot, id: EXPAND_ITEM, count: n }])) return;
    s.open += n;
    save();
    inventory.snapshot(ws);
    mine(ws);
    notice(ws, `Đã mở thêm ${n} ô bày bán (hiện có ${s.open} ô).`);
  }

  function handle(ws, id, b) {
    if (id === 260 && b.length === 10 && b.readInt32BE(0) === EXPAND_ITEM) { expand(ws, b.readInt16BE(4), b.readInt32BE(6)); return true; }
    if (!ids.has(id)) return false;
    const rd = reader(b, 0, 'stall');
    if (id === C.List) { const slot = rd.i16(), copper = rd.i32(), gold = rd.i32(); rd.end(); list(ws, slot, copper, gold); }
    else if (id === C.Remove) { const slot = rd.i16(); rd.end(); remove(ws, slot); }
    else if (id === C.Name) {
      const name = [...rd.str().trim()].slice(0, NAME_MAX).join(''); rd.end();
      state(ws.role).name = name; save(); mine(ws);
    } else if (id === C.View) {
      // Read the i32 once: inside find() it was re-read per role and threw past the body end.
      const ownerId = rd.i32(); rd.end();
      const owner = roles().find(r => r.id === ownerId);
      sweep();
      if (owner) view(ws, owner); else notice(ws, 'Không tìm thấy gian hàng.');
    } else if (id === C.Buy) {
      const owner = rd.i32(), want = { slot: rd.i16(), lot: rd.u32(), id: rd.i32(), copper: rd.i32(), gold: rd.i32(), count: rd.i32() };
      rd.end();
      sweep();
      buy(ws, owner, want);
    } else if (id === C.Market) {
      const n = rd.i16(), kind = rd.u8(), key = rd.str(); rd.end();
      sweep();
      market(ws, n, kind, key);
    }
    return true;
  }

  return { handle, login, tick: () => sweep(), sweep, state, recall };
};
Object.assign(module.exports, { C, S, KIND, OPEN, OPEN_MAX, LISTING_MS, EXPAND_ITEM });

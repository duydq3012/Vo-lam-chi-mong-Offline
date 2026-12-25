// Phi Cáp Truyền Thư (mailbox). Wire layout from the original client, build 7c1bebf98598:
// src/chunk-D4TFO44D.js exports the client ids (`ot`), server ids (`lt`), row flags (`g`), the
// "got" bits (`y`), result ops (`rt`) and codes (`ct`), and the readers for Summary (`at`), Page
// (`mt`), Detail (`pt`), New (`ft`) and Result (`ut`). src/main.js module "mail" drives it; the
// page size it asks for is `w` = 8 and the box size `ht` = 100.
//
// The client has an inbox only: there is no compose op, so players cannot write to each other.
// Mail is delivered by the server (deliver/sendTo below), for instance the stall's returns and
// sale notices. It lives on the recipient's role (`role.mail`), so it is saved with the character
// in both JSON and MySQL mode and reaches offline players.
const { reader, writeRecord } = require('./economy-wire.cjs');
const events = require('../monitoring/event-log.cjs');
const ledger = require('../monitoring/economy.cjs');

const C = { List: 2400, Read: 2401, Claim: 2402, ClaimAll: 2403, Delete: 2404, DeleteRead: 2405,
  ClaimItem: 2406, ReadAll: 2407, ClaimMany: 2408, DeleteMany: 2409 };
const S = { Summary: 2420, Page: 2421, Detail: 2422, New: 2423, Result: 2424 };
const FLAG = { Read: 1, Gift: 2, Claimed: 4, System: 8, Pinned: 16 };
const GOT = { Items: 1, Copper: 2, Gold: 4, Locked: 8 };
const OP = { Claim: 1, ClaimAll: 2, Delete: 3, DeleteRead: 4, Read: 5, ClaimItem: 6, ReadAll: 7, ClaimMany: 8, DeleteMany: 9 };
const CODE = { OK: 0, Gone: 1, NoGift: 2, BagFull: 3, MoneyFull: 4, NeedConfirm: 5, Busy: 6, Nothing: 7 };
const PER_PAGE = 8, BOX_MAX = 100, ATTENTION = 1;
const KEEP_MS = 30 * 86400000;   // local rule: a mail with nothing left to claim is purged after 30 days
const ids = new Set(Object.values(C));

module.exports = function mail({ send, clients, roles, save, inventory, refresh = () => {}, now = Date.now }) {
  const online = r => [...clients].find(p => p.role === r);
  const sec = ms => Math.floor(ms / 1000);
  function box(r) {
    r.mail ??= { next: 1, list: [] };
    return r.mail;
  }
  const pending = m => (m.flags & FLAG.Gift) !== 0 && (m.flags & FLAG.Claimed) === 0;
  function counts(r) {
    const list = box(r).list;
    return { total: list.length, unread: list.filter(m => !(m.flags & FLAG.Read)).length, gifts: list.filter(pending).length };
  }
  function purge(r) {
    const b = box(r), at = sec(now());
    b.list = b.list.filter(m => pending(m) || m.exp > at);
  }
  function summary(ws) {
    purge(ws.role);
    const c = counts(ws.role);
    send(ws, S.Summary, w => w.u16(c.total).u16(c.unread).u16(c.gifts).u8(c.unread ? ATTENTION : 0).u8(PER_PAGE).u16(BOX_MAX));
  }
  const sorted = r => [...box(r).list].sort((a, b) => (b.flags & FLAG.Pinned) - (a.flags & FLAG.Pinned) || b.at - a.at || b.id - a.id);
  function page(ws, n, per) {
    purge(ws.role);
    const list = sorted(ws.role), size = Math.max(1, Math.min(PER_PAGE, per || PER_PAGE));
    const pages = Math.max(1, Math.ceil(list.length / size)), at = Math.min(Math.max(1, n), pages);
    const rows = list.slice((at - 1) * size, at * size), c = counts(ws.role);
    send(ws, S.Page, w => {
      w.u16(at).u16(pages).u16(c.total).u16(c.unread).u16(c.gifts).u8(rows.length);
      for (const m of rows) w.i32(m.id).u8(m.flags).str(m.from).str(m.title).u32(m.at).u32(m.exp).i32(m.items[0]?.id || 0);
    });
  }
  function detail(ws, m) {
    send(ws, S.Detail, w => {
      w.i32(m.id).u8(m.flags).str(m.from).str(m.title).str(m.body).u32(m.at).u32(m.exp)
        .f64(m.copper).i32(m.gold).i32(m.locked).f64(0).u8(m.got).u8(m.items.length);
      for (const it of m.items) w.i32(it.id).i32(it.count).u8(it.bind ? 1 : 0);
      // zhenqi, per-item instances, per-item hours, then the claimed-lines bitmask. An instance (u8 line,
      // item record) lets the preview show a rolled piece's own colour and lines.
      const own = m.items.map((it, line) => [line, it]).filter(([, it]) => it.quality != null || it.opts);
      w.i32(0).u8(own.length);
      for (const [line, it] of own) writeRecord(w.u8(line), it, 0);
      w.u8(0).u16(m.gotLines);
    });
  }
  function result(ws, op, code, id = 0, done = 0, m = null) {
    const c = counts(ws.role);
    send(ws, S.Result, w => w.u8(op).u8(code).i32(id).u16(done).u16(c.gifts).u16(c.total).u16(c.unread).u16(c.gifts).u8(m ? m.flags : 0));
  }
  const want = m => (m.copper ? GOT.Copper : 0) | (m.gold ? GOT.Gold : 0) | (m.locked ? GOT.Locked : 0) | (m.items.length ? GOT.Items : 0);
  function settle(m) {
    if ((m.got & want(m)) === want(m)) m.flags |= FLAG.Claimed;
    m.flags |= FLAG.Read;
  }
  // Takes what is still attached (or one item line). All-or-nothing; returns a CODE.
  function claim(r, m, line = -1) {
    if (!pending(m)) return CODE.NoGift;
    const lines = m.items.map((it, i) => i).filter(i => !(m.gotLines >> i & 1) && (line < 0 || i === line));
    if (line >= 0 && !lines.length) return CODE.NoGift;
    const money = line < 0;
    const copper = money && !(m.got & GOT.Copper) ? m.copper : 0, gold = money && !(m.got & GOT.Gold) ? m.gold : 0,
      locked = money && !(m.got & GOT.Locked) ? m.locked : 0;
    r.wallet ??= { gold: 0, locked: 0 };
    const after = [(r.copper || 0) + copper, (r.wallet.gold || 0) + gold, (r.wallet.locked || 0) + locked];
    if (!after.every(Number.isSafeInteger)) return CODE.MoneyFull;
    if (lines.length && !inventory.receive(r, lines.map(i => ({ ...m.items[i] })))) return CODE.BagFull;
    for (const i of lines) {
      m.gotLines |= 1 << i;
      events.emit('item', r, { action: 'grant', item: m.items[i].id, count: m.items[i].count, source: 'mail' });
    }
    if (m.items.length && m.items.every((it, i) => m.gotLines >> i & 1)) m.got |= GOT.Items;
    // Only the server writes mail (players have no compose op), so claimed copper is a gift.
    if (money) { [r.copper, r.wallet.gold, r.wallet.locked] = after; ledger.source(r, 'gift', copper); m.got |= GOT.Copper | GOT.Gold | GOT.Locked; m.got &= want(m) | GOT.Items; }
    settle(m);
    return CODE.OK;
  }
  function changed(ws) { save(); inventory.snapshot(ws); inventory.wallet(ws); refresh(ws); }

  // Server-side delivery. `to` is a role; attachments are item instances ({id,count,...}) and
  // money. Mail carrying attachments is never dropped, even past the box size.
  function deliver(to, { from = 'Hệ thống', title = '', body = '', items = [], copper = 0, gold = 0, locked = 0, system = true } = {}) {
    if (items.length > 16) throw Error('mail carries at most 16 item lines');   // gotLines is a u16 mask
    const b = box(to), at = sec(now());
    const gift = items.length > 0 || copper > 0 || gold > 0 || locked > 0;
    const m = { id: b.next++, flags: (gift ? FLAG.Gift : 0) | (system ? FLAG.System : 0), from: String(from).slice(0, 32),
      title: String(title).slice(0, 64), body: String(body).slice(0, 1000), at, exp: sec(now() + KEEP_MS),
      copper, gold, locked, items: items.map(it => ({ ...it })), got: 0, gotLines: 0 };
    purge(to);
    // Make room by dropping the oldest mail that has nothing left to claim.
    while (b.list.length >= BOX_MAX) {
      const old = sorted(to).reverse().find(v => !pending(v));
      if (!old) break;
      b.list = b.list.filter(v => v !== old);
    }
    b.list.push(m);
    save();
    const ws = online(to);
    if (ws) { send(ws, S.New, w => w.i32(m.id).u8(m.flags).str(m.from).str(m.title)); }
    return m.id;
  }
  function sendTo(name, opts) {
    const key = String(name).normalize('NFC');
    const to = roles().find(r => r.name === key);
    return to ? deliver(to, opts) : 0;
  }

  function handle(ws, id, b) {
    if (!ids.has(id)) return false;
    const r = ws.role, rd = reader(b, 0, 'mail'), find = mid => box(r).list.find(m => m.id === mid);
    if (id === C.List) { const n = rd.u16(), per = rd.u8(); rd.end(); page(ws, n, per); return true; }
    if (id === C.Read) {
      const m = find(rd.i32()); rd.end();
      if (!m) { result(ws, OP.Read, CODE.Gone); return true; }
      if (!(m.flags & FLAG.Read)) { m.flags |= FLAG.Read; save(); }
      detail(ws, m);
      return true;
    }
    if (id === C.Claim || id === C.ClaimItem) {
      const mid = rd.i32(), line = id === C.ClaimItem ? rd.u8() : -1; rd.end();
      const m = find(mid), op = id === C.Claim ? OP.Claim : OP.ClaimItem;
      if (!m) { result(ws, op, CODE.Gone, mid); return true; }
      const code = claim(r, m, line);
      if (code === CODE.OK) changed(ws);
      result(ws, op, code, mid, code === CODE.OK ? 1 : 0, m);
      if (code === CODE.OK) detail(ws, m);
      return true;
    }
    if (id === C.ClaimAll || id === C.ClaimMany) {
      let list;
      if (id === C.ClaimMany) { const n = rd.u8(); list = []; for (let i = 0; i < n; i++) list.push(rd.i32()); rd.end(); list = list.map(find).filter(Boolean); }
      else { rd.end(); list = sorted(r); }
      let done = 0, code = CODE.Nothing;
      for (const m of list.filter(pending)) {
        const c = claim(r, m);
        if (c !== CODE.OK) { code = c; break; }
        done++; code = CODE.OK;
      }
      if (done) changed(ws);
      result(ws, id === C.ClaimAll ? OP.ClaimAll : OP.ClaimMany, code, 0, done);
      return true;
    }
    if (id === C.ReadAll) {
      rd.end();
      let done = 0;
      for (const m of box(r).list) if (!(m.flags & FLAG.Read)) { m.flags |= FLAG.Read; done++; }
      if (done) save();
      result(ws, OP.ReadAll, done ? CODE.OK : CODE.Nothing, 0, done);
      return true;
    }
    if (id === C.Delete) {
      const mid = rd.i32(), sure = rd.u8() !== 0; rd.end();
      const m = find(mid);
      if (!m) { result(ws, OP.Delete, CODE.Gone, mid); return true; }
      if (pending(m) && !sure) { result(ws, OP.Delete, CODE.NeedConfirm, mid, 0, m); return true; }
      box(r).list = box(r).list.filter(v => v !== m); save();
      result(ws, OP.Delete, CODE.OK, mid, 1);
      return true;
    }
    if (id === C.DeleteRead) {
      rd.end();
      const before = box(r).list.length;
      box(r).list = box(r).list.filter(m => !(m.flags & FLAG.Read) || pending(m));
      const done = before - box(r).list.length;
      if (done) save();
      result(ws, OP.DeleteRead, done ? CODE.OK : CODE.Nothing, 0, done);
      return true;
    }
    if (id === C.DeleteMany) {
      const sure = rd.u8() !== 0, n = rd.u8(), want = new Set();
      for (let i = 0; i < n; i++) want.add(rd.i32());
      rd.end();
      const hit = box(r).list.filter(m => want.has(m.id));
      if (!sure && hit.some(pending)) { result(ws, OP.DeleteMany, CODE.NeedConfirm); return true; }
      box(r).list = box(r).list.filter(m => !hit.includes(m));
      if (hit.length) save();
      result(ws, OP.DeleteMany, hit.length ? CODE.OK : CODE.Nothing, 0, hit.length);
      return true;
    }
    return true;
  }

  return { handle, login: summary, summary, deliver, sendTo, counts, box };
};
Object.assign(module.exports, { C, S, FLAG, GOT, OP, CODE, PER_PAGE, BOX_MAX });

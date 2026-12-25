// Frame codec of the game protocol: u16 length (header included) | i32 packet id | body, big-endian.
// Kept separate from server/src/network/codec.cjs so the harness does not load the game modules that
// file imports; the unit tests check the bot's packets against the server's validate().
'use strict';

function frame(id, body = Buffer.alloc(0)) {
  const b = Buffer.alloc(6 + body.length);
  if (b.length > 65535) throw new Error('frame too long');
  b.writeUInt16BE(b.length, 0);
  b.writeInt32BE(id, 2);
  body.copy(b, 6);
  return b;
}

function frames(data) {
  const out = [];
  for (let off = 0; off < data.length;) {
    if (data.length - off < 6) throw new Error('frame header');
    const length = data.readUInt16BE(off);
    if (length < 6 || off + length > data.length) throw new Error('frame length');
    out.push({ id: data.readInt32BE(off + 2), size: length, body: data.subarray(off + 6, off + length) });
    off += length;
  }
  return out;
}

class Writer {
  constructor() { this.parts = []; }
  num(method, size, value) {
    const b = Buffer.alloc(size);
    b[method](value);
    this.parts.push(b);
    return this;
  }
  u8(v) { return this.num('writeUInt8', 1, v); }
  u16(v) { return this.num('writeUInt16BE', 2, v); }
  i16(v) { return this.num('writeInt16BE', 2, v); }
  u32(v) { return this.num('writeUInt32BE', 4, v); }
  i32(v) { return this.num('writeInt32BE', 4, v); }
  f64(v) { return this.num('writeDoubleBE', 8, v); }
  str(v) {
    const b = Buffer.from(String(v), 'utf8');
    this.u16(b.length);
    this.parts.push(b);
    return this;
  }
  raw(b) { this.parts.push(b); return this; }
  bytes() { return Buffer.concat(this.parts); }
}

// Reading past the end throws Node's range error, which the caller counts as a decode error.
class Reader {
  constructor(buffer) { this.b = buffer; this.p = 0; }
  num(method, size) { const v = this.b[method](this.p); this.p += size; return v; }
  u8() { return this.num('readUInt8', 1); }
  u16() { return this.num('readUInt16BE', 2); }
  i16() { return this.num('readInt16BE', 2); }
  u32() { return this.num('readUInt32BE', 4); }
  i32() { return this.num('readInt32BE', 4); }
  f64() { return this.num('readDoubleBE', 8); }
  str() {
    const n = this.u16();
    if (this.p + n > this.b.length) throw new RangeError('string past end of packet');
    const v = this.b.toString('utf8', this.p, this.p + n);
    this.p += n;
    return v;
  }
  left() { return this.b.length - this.p; }
}

module.exports = { frame, frames, Writer, Reader };

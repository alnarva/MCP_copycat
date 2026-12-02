import { describe, it } from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { decodePng, encodeGif, lzwEncode } from "../src/gif.mjs";

function lzwDecode(bytes, minCodeSize = 8) {
  const clear = 1 << minCodeSize, eoi = clear + 1;
  let codeSize = minCodeSize + 1, dict = [], next, prev = null, pos = 0, bit = 0;
  const reset = () => { dict = []; for (let i = 0; i < clear; i++) dict[i] = [i]; next = eoi + 1; codeSize = minCodeSize + 1; prev = null; };
  const read = () => { let c = 0; for (let i = 0; i < codeSize; i++) { c |= ((bytes[pos] >> bit) & 1) << i; if (++bit === 8) { bit = 0; pos++; } } return c; };
  const out = [];
  reset();
  for (;;) {
    const code = read();
    if (code === clear) { reset(); continue; }
    if (code === eoi) break;
    let entry = dict[code] ?? (code === next && prev ? [...prev, prev[0]] : null);
    if (!entry) throw new Error(`bad code ${code}`);
    out.push(...entry);
    if (prev && next < 4096) { dict[next++] = [...prev, entry[0]]; if (next === 1 << codeSize && codeSize < 12) codeSize++; }
    prev = entry;
  }
  return out;
}

function makePng(w, h, pixel) {
  const rows = [];
  for (let y = 0; y < h; y++) {
    const row = [y % 5]; // exercise every filter type on decode? only 0..4 values used as filter bytes
    for (let x = 0; x < w; x++) row.push(...pixel(x, y), 255);
    rows.push(Buffer.from(row));
  }
  // Use filter 0 for correctness of the fixture (raw values).
  rows.forEach((r) => (r[0] = 0));
  const chunk = (type, data) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0);
    b.write(type, 4, "ascii");
    data.copy(b, 8);
    b.writeUInt32BE(zlib.crc32 ? zlib.crc32(Buffer.concat([Buffer.from(type), data])) : 0, 8 + data.length);
    return b;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}

describe("gif: page_record encoder", () => {
  it("LZW round-trips long, repetitive and random data across code-size growth and resets", () => {
    const data = [];
    for (let i = 0; i < 60000; i++) data.push(i % 7 === 0 ? (i * 31) % 252 : (i >> 6) % 252);
    for (let i = 0; i < 20000; i++) data.push(Math.floor(Math.random() * 252));
    assert.deepEqual(lzwDecode(lzwEncode(data)), data);
  });

  it("decodes Chrome-style RGBA PNGs and builds a valid looping GIF", () => {
    const png = makePng(20, 10, (x, y) => [x * 12, y * 25, 128]);
    const f = decodePng(png);
    assert.equal(f.width, 20);
    assert.deepEqual([...f.rgb.subarray(3 * 21, 3 * 21 + 3)], [12, 25, 128]);
    const gif = encodeGif([f, f]);
    assert.equal(gif.toString("ascii", 0, 6), "GIF89a");
    assert.equal(gif.readUInt16LE(6), 20);
    assert.equal(gif[gif.length - 1], 0x3b);
    assert.ok(gif.includes(Buffer.from("NETSCAPE2.0")));
  });
});

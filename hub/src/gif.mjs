// Zero-dependency PNG decoder (8-bit RGB/RGBA, what Chrome screenshots produce)
// and animated GIF encoder, for page_record.
import zlib from "node:zlib";

export function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error("Not a PNG");
  let pos = 8;
  let width, height, colorType, bitDepth, interlace;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    pos += 12 + len;
  }
  if (bitDepth !== 8 || ![2, 6].includes(colorType) || interlace) {
    throw new Error(`Unsupported PNG (depth ${bitDepth}, color ${colorType}, interlace ${interlace})`);
  }
  const bpp = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const out = Buffer.alloc(width * height * 3);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v = line[i];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      line[i] = v & 255;
    }
    for (let x = 0; x < width; x++) {
      out[(y * width + x) * 3] = line[x * bpp];
      out[(y * width + x) * 3 + 1] = line[x * bpp + 1];
      out[(y * width + x) * 3 + 2] = line[x * bpp + 2];
    }
    prev = line;
  }
  return { width, height, rgb: out };
}

// Fixed 6x7x6 color cube (252 colors): fast and good enough for UI screenshots.
const PALETTE = (() => {
  const p = Buffer.alloc(256 * 3);
  let i = 0;
  for (let r = 0; r < 6; r++)
    for (let g = 0; g < 7; g++)
      for (let b = 0; b < 6; b++, i++) {
        p[i * 3] = Math.round((r * 255) / 5);
        p[i * 3 + 1] = Math.round((g * 255) / 6);
        p[i * 3 + 2] = Math.round((b * 255) / 5);
      }
  return p;
})();

function quantize({ width, height, rgb }, W, H) {
  const idx = new Uint8Array(W * H).fill(PALETTE_WHITE);
  for (let y = 0; y < Math.min(H, height); y++)
    for (let x = 0; x < Math.min(W, width); x++) {
      const o = (y * width + x) * 3;
      idx[y * W + x] =
        Math.round((rgb[o] * 5) / 255) * 42 + Math.round((rgb[o + 1] * 6) / 255) * 6 + Math.round((rgb[o + 2] * 5) / 255);
    }
  return idx;
}
const PALETTE_WHITE = 5 * 42 + 6 * 6 + 5;

export function lzwEncode(indices, minCodeSize = 8) {
  const clear = 1 << minCodeSize;
  const eoi = clear + 1;
  let codeSize = minCodeSize + 1;
  let next = eoi + 1;
  let dict = new Map();
  const out = [];
  let cur = 0;
  let bits = 0;
  const emit = (code) => {
    cur |= code << bits;
    bits += codeSize;
    while (bits >= 8) {
      out.push(cur & 255);
      cur >>>= 8;
      bits -= 8;
    }
  };
  emit(clear);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = prefix * 256 + k;
    const found = dict.get(key);
    if (found !== undefined) {
      prefix = found;
      continue;
    }
    emit(prefix);
    if (next < 4096) {
      dict.set(key, next++);
      if (next > 1 << codeSize && codeSize < 12) codeSize++;
    } else {
      emit(clear);
      dict = new Map();
      codeSize = minCodeSize + 1;
      next = eoi + 1;
    }
    prefix = k;
  }
  emit(prefix);
  emit(eoi);
  if (bits > 0) out.push(cur & 255);
  return Buffer.from(out);
}

/** frames: [{width, height, rgb}], all drawn on the first frame's canvas size. */
export function encodeGif(frames, { delayMs = 800, lastDelayMs = 2000 } = {}) {
  if (!frames.length) throw new Error("No frames recorded.");
  const W = frames[0].width;
  const H = frames[0].height;
  const parts = [];
  const header = Buffer.alloc(13);
  header.write("GIF89a", 0, "ascii");
  header.writeUInt16LE(W, 6);
  header.writeUInt16LE(H, 8);
  header[10] = 0xf7; // global color table, 8 bits, 256 entries
  parts.push(header, PALETTE);
  parts.push(Buffer.from([0x21, 0xff, 0x0b, ...Buffer.from("NETSCAPE2.0"), 0x03, 0x01, 0x00, 0x00, 0x00]));
  frames.forEach((f, i) => {
    const delay = Math.round((i === frames.length - 1 ? lastDelayMs : delayMs) / 10);
    parts.push(Buffer.from([0x21, 0xf9, 0x04, 0x04, delay & 255, delay >> 8, 0x00, 0x00]));
    const desc = Buffer.alloc(10);
    desc[0] = 0x2c;
    desc.writeUInt16LE(W, 5);
    desc.writeUInt16LE(H, 7);
    parts.push(desc, Buffer.from([8]));
    const data = lzwEncode(quantize(f, W, H));
    for (let o = 0; o < data.length; o += 255) {
      const chunk = data.subarray(o, o + 255);
      parts.push(Buffer.from([chunk.length]), chunk);
    }
    parts.push(Buffer.from([0]));
  });
  parts.push(Buffer.from([0x3b]));
  return Buffer.concat(parts);
}

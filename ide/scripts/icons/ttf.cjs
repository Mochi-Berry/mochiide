/* Minimal TrueType reader/writer (no dependencies): enough to read the cmap / hmtx / loca of
 * codicon.ttf and write the font back with a new cmap. */
"use strict";
function readTables(buf) {
  const n = buf.readUInt16BE(4);
  const tables = {};
  for (let i = 0; i < n; i++) {
    const o = 12 + i * 16;
    const tag = buf.toString("latin1", o, o + 4);
    tables[tag] = { tag, offset: buf.readUInt32BE(o + 8), length: buf.readUInt32BE(o + 12) };
    tables[tag].data = buf.subarray(tables[tag].offset, tables[tag].offset + tables[tag].length);
  }
  return { sfntVersion: buf.readUInt32BE(0), tables };
}
function readCmap(cmap) {
  const map = new Map();
  const n = cmap.readUInt16BE(2);
  for (let i = 0; i < n; i++) {
    const off = cmap.readUInt32BE(4 + i * 8 + 4);
    const fmt = cmap.readUInt16BE(off);
    if (fmt === 4) {
      const segX2 = cmap.readUInt16BE(off + 6), seg = segX2 / 2;
      const ends = off + 14, starts = ends + segX2 + 2, deltas = starts + segX2, ranges = deltas + segX2;
      for (let s = 0; s < seg; s++) {
        const end = cmap.readUInt16BE(ends + s * 2), start = cmap.readUInt16BE(starts + s * 2);
        const delta = cmap.readInt16BE(deltas + s * 2), ro = cmap.readUInt16BE(ranges + s * 2);
        for (let c = start; c <= end && c !== 0xffff; c++) {
          let g;
          if (ro === 0) g = (c + delta) & 0xffff;
          else {
            const p = ranges + s * 2 + ro + (c - start) * 2;
            g = cmap.readUInt16BE(p);
            if (g) g = (g + delta) & 0xffff;
          }
          if (g) map.set(c, g);
        }
      }
    } else if (fmt === 12) {
      const groups = cmap.readUInt32BE(off + 12);
      for (let gi = 0; gi < groups; gi++) {
        const p = off + 16 + gi * 12;
        const a = cmap.readUInt32BE(p), b = cmap.readUInt32BE(p + 4), g0 = cmap.readUInt32BE(p + 8);
        for (let c = a; c <= b; c++) map.set(c, g0 + (c - a));
      }
    }
  }
  return map;
}
/* cmap with a format 4 (BMP) and a format 12 (all planes) subtable, Windows platform */
function buildCmap(map) {
  const codes = [...map.keys()].sort((a, b) => a - b);
  // format 12: one group per code (simple, small enough)
  const f12 = Buffer.alloc(16 + codes.length * 12);
  f12.writeUInt16BE(12, 0); f12.writeUInt32BE(f12.length, 4); f12.writeUInt32BE(codes.length, 12);
  codes.forEach((c, i) => { f12.writeUInt32BE(c, 16 + i * 12); f12.writeUInt32BE(c, 20 + i * 12); f12.writeUInt32BE(map.get(c), 24 + i * 12); });
  // format 4: BMP codes, one segment per code + final 0xFFFF
  const bmp = codes.filter((c) => c < 0xffff);
  const seg = bmp.length + 1;
  const f4 = Buffer.alloc(16 + seg * 8);
  f4.writeUInt16BE(4, 0); f4.writeUInt16BE(f4.length, 2);
  f4.writeUInt16BE(seg * 2, 6);
  let es = 0; while ((1 << (es + 1)) <= seg) es++;
  f4.writeUInt16BE(2 * (1 << es), 8); f4.writeUInt16BE(es, 10); f4.writeUInt16BE(seg * 2 - 2 * (1 << es), 12);
  const ends = 14, starts = ends + seg * 2 + 2, deltas = starts + seg * 2, ranges = deltas + seg * 2;
  bmp.forEach((c, i) => {
    f4.writeUInt16BE(c, ends + i * 2); f4.writeUInt16BE(c, starts + i * 2);
    f4.writeUInt16BE((map.get(c) - c) & 0xffff, deltas + i * 2); f4.writeUInt16BE(0, ranges + i * 2);
  });
  const L = bmp.length;
  f4.writeUInt16BE(0xffff, ends + L * 2); f4.writeUInt16BE(0xffff, starts + L * 2); f4.writeUInt16BE(1, deltas + L * 2); f4.writeUInt16BE(0, ranges + L * 2);
  const head = Buffer.alloc(4 + 2 * 8);
  head.writeUInt16BE(0, 0); head.writeUInt16BE(2, 2);
  head.writeUInt16BE(3, 4); head.writeUInt16BE(1, 6); head.writeUInt32BE(head.length, 8);
  head.writeUInt16BE(3, 12); head.writeUInt16BE(10, 14); head.writeUInt32BE(head.length + f4.length, 16);
  return Buffer.concat([head, f4, f12]);
}
function checksum(b) {
  const p = Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]);
  let s = 0;
  for (let i = 0; i < p.length; i += 4) s = (s + p.readUInt32BE(i)) >>> 0;
  return s;
}
function writeFont(sfntVersion, tables) {
  const tags = Object.keys(tables).sort();
  const n = tags.length;
  let es = 0; while ((1 << (es + 1)) <= n) es++;
  const header = Buffer.alloc(12 + n * 16);
  header.writeUInt32BE(sfntVersion, 0); header.writeUInt16BE(n, 4);
  header.writeUInt16BE(16 * (1 << es), 6); header.writeUInt16BE(es, 8); header.writeUInt16BE(n * 16 - 16 * (1 << es), 10);
  let off = header.length;
  const parts = [header];
  tags.forEach((tag, i) => {
    let data = Buffer.from(tables[tag]);
    if (tag === "head") { data = Buffer.from(data); data.writeUInt32BE(0, 8); tables[tag] = data; }
    const r = 12 + i * 16;
    header.write(tag, r, 4, "latin1");
    header.writeUInt32BE(checksum(data), r + 4); header.writeUInt32BE(off, r + 8); header.writeUInt32BE(data.length, r + 12);
    const pad = Buffer.alloc((4 - (data.length % 4)) % 4);
    parts.push(data, pad);
    off += data.length + pad.length;
  });
  const font = Buffer.concat(parts);
  const headOff = header.readUInt32BE(12 + tags.indexOf("head") * 16 + 8);
  font.writeUInt32BE((0xb1b0afba - checksum(font)) >>> 0, headOff + 8);
  return font;
}
module.exports = { readTables, readCmap, buildCmap, writeFont };

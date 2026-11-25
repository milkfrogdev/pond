import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ICONS_DIR = path.resolve(__dirname, "../public/icons");

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([len, tag, data, crc]);
}

function encodePng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", idat),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function roundedRectSdf(px, py, size, radius) {
  const cx = Math.abs(px - (size - 1) / 2) - (size / 2 - radius);
  const cy = Math.abs(py - (size - 1) / 2) - (size / 2 - radius);
  const ox = Math.max(cx, 0);
  const oy = Math.max(cy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(cx, cy), 0) - radius;
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const radius = size * 0.24;
  const center = (size - 1) / 2;
  const ringR = size * 0.265;
  const ringStroke = Math.max(1.3, size * 0.082);
  const dotR = size * 0.095;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const boxDist = roundedRectSdf(x, y, size, radius);
      const bgAlpha = clamp(0.5 - boxDist, 0, 1);

      let r = 15;
      let g = 23;
      let b = 42;

      const dist = Math.hypot(x - center, y - center);
      const ringDist = Math.abs(dist - ringR) - ringStroke / 2;
      const ringAlpha = clamp(0.5 - ringDist, 0, 1);

      const dotAlpha = clamp(0.5 - (dist - dotR), 0, 1);

      // Emerald #10b981 outer ripple ring + bright white-mint center drop
      if (ringAlpha > 0) {
        r = Math.round(r * (1 - ringAlpha) + 16 * ringAlpha);
        g = Math.round(g * (1 - ringAlpha) + 185 * ringAlpha);
        b = Math.round(b * (1 - ringAlpha) + 129 * ringAlpha);
      }
      if (dotAlpha > 0) {
        r = Math.round(r * (1 - dotAlpha) + 236 * dotAlpha);
        g = Math.round(g * (1 - dotAlpha) + 253 * dotAlpha);
        b = Math.round(b * (1 - dotAlpha) + 245 * dotAlpha);
      }

      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = Math.round(bgAlpha * 255);
    }
  }
  return encodePng(size, size, rgba);
}

fs.mkdirSync(ICONS_DIR, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  fs.writeFileSync(path.join(ICONS_DIR, `icon-${size}.png`), renderIcon(size));
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none">
  <rect width="128" height="128" rx="30" fill="#0f172a"/>
  <circle cx="64" cy="64" r="34" stroke="#10b981" stroke-width="10.5"/>
  <circle cx="64" cy="64" r="12" fill="#ecfdf5"/>
</svg>\n`;
fs.writeFileSync(path.join(ICONS_DIR, "icon.svg"), svg, "utf-8");
console.log("Generated Pond icons in", ICONS_DIR);

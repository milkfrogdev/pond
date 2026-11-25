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

function blend(dst, r, g, b, a) {
  const alpha = clamp(a, 0, 1);
  if (alpha <= 0) return;
  dst[0] = dst[0] * (1 - alpha) + r * alpha;
  dst[1] = dst[1] * (1 - alpha) + g * alpha;
  dst[2] = dst[2] * (1 - alpha) + b * alpha;
}

function roundedRectSdf(px, py, cx, cy, halfW, halfH, radius) {
  const qx = Math.abs(px - cx) - (halfW - radius);
  const qy = Math.abs(py - cy) - (halfH - radius);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
}

// Pond Swiss-Geometric "P" + Water Ripple Mark (0..128 canonical space)
function samplePondIcon(x, y) {
  const tileDist = roundedRectSdf(x, y, 64, 64, 60, 60, 28);
  const tileAlpha = clamp(0.5 - tileDist * 1.4, 0, 1);
  if (tileAlpha <= 0) return [0, 0, 0, 0];

  // Deep slate-obsidian tile (#0c141a) with subtle top-left depth
  const gradT = clamp((x + y) / 256, 0, 1);
  const col = [14 - gradT * 4, 22 - gradT * 4, 30 - gradT * 5];

  // Subtle hairline rim (#1e3636)
  const rimDist = Math.abs(tileDist + 1.5) - 1.0;
  blend(col, 48, 92, 86, clamp(0.5 - rimDist, 0, 1) * 0.45);

  // 1. Calm lower-right pond water ripple bar (rounded pill x=62..96, y=82..94)
  const rippleDist = roundedRectSdf(x, y, 79, 88, 17, 6.2, 6.2);
  blend(col, 16, 185, 129, clamp(0.5 - rippleDist, 0, 1) * 0.48);

  // 2. Left vertical rounded stem of "P" (x=34..52, y=28..100, rx=9)
  const stemDist = roundedRectSdf(x, y, 43, 64, 9, 36, 9);
  const stemAlpha = clamp(0.5 - stemDist, 0, 1);
  if (stemAlpha > 0) {
    const sy = clamp((y - 28) / 72, 0, 1);
    blend(col, 5 + (1 - sy) * 14, 150 + (1 - sy) * 38, 105 + (1 - sy) * 28, stemAlpha);
  }

  // 3. Soft shadow cut around upper bowl overlap for layered ribbon depth
  const bowlOuter = roundedRectSdf(x, y, 65, 51, 31, 23, 23);
  const bowlInner = roundedRectSdf(x, y, 66, 51, 15, 9.5, 9.5);
  const bowlRing = Math.max(bowlOuter, -bowlInner);

  // Subtle dark separation seam where lower curve of bowl crosses the stem
  const seamDist = Math.abs(bowlOuter) - 2.2;
  if (stemAlpha > 0 && y > 62) {
    blend(col, 10, 18, 24, clamp(0.5 - seamDist, 0, 1) * 0.72);
  }

  // Luminous emerald-mint upper loop ("P" bowl + bridge arch)
  const bowlAlpha = clamp(0.5 - bowlRing, 0, 1);
  if (bowlAlpha > 0) {
    const bx = clamp((x - 34) / 62, 0, 1);
    const r = 36 + bx * 96; // #24d399 -> #84f5c8
    const g = 206 + bx * 36;
    const b = 152 + bx * 52;
    blend(col, r, g, b, bowlAlpha);
  }

  // 4. Crisp highlight pearl dot at top-left anchor of the "P" stem (43, 37)
  const anchorDot = Math.hypot(x - 43, y - 37) - 3.6;
  blend(col, 236, 253, 245, clamp(0.5 - anchorDot, 0, 1) * 0.9);

  return [col[0], col[1], col[2], tileAlpha];
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const ss = 4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sa = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const cx = ((x + (sx + 0.5) / ss) / size) * 128;
          const cy = ((y + (sy + 0.5) / ss) / size) * 128;
          const [r, g, b, a] = samplePondIcon(cx, cy);
          sr += r * a;
          sg += g * a;
          sb += b * a;
          sa += a;
        }
      }
      const idx = (y * size + x) * 4;
      const avgA = sa / (ss * ss);
      if (avgA > 0) {
        rgba[idx] = Math.round(sr / sa);
        rgba[idx + 1] = Math.round(sg / sa);
        rgba[idx + 2] = Math.round(sb / sa);
        rgba[idx + 3] = Math.round(avgA * 255);
      }
    }
  }
  return encodePng(size, size, rgba);
}

fs.mkdirSync(ICONS_DIR, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  fs.writeFileSync(path.join(ICONS_DIR, `icon-${size}.png`), renderIcon(size));
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none">
  <rect x="4" y="4" width="120" height="120" rx="28" fill="#0c141a" stroke="#244242" stroke-width="2"/>
  <rect x="62" y="82" width="34" height="12" rx="6" fill="#10b981" fill-opacity="0.48"/>
  <rect x="34" y="28" width="18" height="72" rx="9" fill="#0d9f70"/>
  <path fill-rule="evenodd" clip-rule="evenodd" d="M57 28H73C85.7 28 96 38.3 96 51C96 63.7 85.7 74 73 74H57C44.3 74 34 63.7 34 51C34 38.3 44.3 28 57 28ZM60.5 41.5C55.3 41.5 51 45.8 51 51C51 56.2 55.3 60.5 60.5 60.5H71.5C76.7 60.5 81 56.2 81 51C81 45.8 76.7 41.5 71.5 41.5H60.5Z" fill="#34d399"/>
  <circle cx="43" cy="37" r="3.6" fill="#ecfdf5" fill-opacity="0.9"/>
</svg>\n`;
fs.writeFileSync(path.join(ICONS_DIR, "icon.svg"), svg, "utf-8");
console.log("Generated Pond geometric monogram icons (16, 32, 48, 128 PNG + SVG).");

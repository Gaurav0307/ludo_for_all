'use strict';

// Zero-dependency PNG icon generator for Ludo Royale PWA icons.
// Produces valid RGBA PNGs using Node's built-in zlib module.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  const crcInput = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter type None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
function mix(a, b, t) { return a + (b - a) * t; }

function blendPixel(buf, idx, r, g, b, a) {
  if (a <= 0) return;
  const sa = clamp01(a);
  const da = buf[idx + 3] / 255;
  const outA = sa + da * (1 - sa);
  if (outA <= 0) return;
  buf[idx] = Math.round((r * sa + buf[idx] * da * (1 - sa)) / outA);
  buf[idx + 1] = Math.round((g * sa + buf[idx + 1] * da * (1 - sa)) / outA);
  buf[idx + 2] = Math.round((b * sa + buf[idx + 2] * da * (1 - sa)) / outA);
  buf[idx + 3] = Math.round(outA * 255);
}

function roundedRectSDF(px, py, cx, cy, hw, hh, r) {
  const dx = Math.abs(px - cx) - hw + r;
  const dy = Math.abs(py - cy) - hh + r;
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  const inside = Math.min(Math.max(dx, dy), 0);
  return outside + inside - r;
}

function generateLudoIcon(size, { maskable = false } = {}) {
  const buf = Buffer.alloc(size * size * 4);
  const scale = size / 512;
  const pad = maskable ? 0 : 0;
  const innerScale = maskable ? 0.72 : 0.88;
  const cx = size / 2;
  const cy = size / 2;
  const cornerR = maskable ? 0 : 108 * scale;

  // Background walnut gradient + subtle wood grain
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const nx = x / size;
      const ny = y / size;
      const distBg = maskable ? -1 : roundedRectSDF(x + 0.5, y + 0.5, cx, cy, size / 2, size / 2, cornerR);
      if (distBg > 1) continue;

      const grain = Math.sin((ny * 28 + Math.sin(nx * 6) * 0.6) * Math.PI) * 0.5 + 0.5;
      const vignette = Math.hypot(nx - 0.5, ny - 0.35);
      let r = mix(92, 42, clamp01(vignette * 1.15)) + grain * 10;
      let g = mix(54, 24, clamp01(vignette * 1.15)) + grain * 6;
      let b = mix(30, 14, clamp01(vignette * 1.15)) + grain * 3;

      const alpha = maskable ? 1 : clamp01(1 - distBg);
      buf[idx] = Math.min(255, Math.round(r));
      buf[idx + 1] = Math.min(255, Math.round(g));
      buf[idx + 2] = Math.min(255, Math.round(b));
      buf[idx + 3] = Math.round(alpha * 255);
    }
  }

  // Gold bezel + 4-quadrant Ludo board emblem
  const boardHalf = (size * 0.42) * (innerScale / 0.88);
  const quadHalf = boardHalf * 0.46;
  const gap = boardHalf * 0.05;
  const qOffset = quadHalf + gap * 0.5;

  const quads = [
    { dx: -qOffset, dy: -qOffset, c1: [62, 168, 96], c2: [32, 114, 58] },   // Green top-left
    { dx: qOffset, dy: -qOffset, c1: [242, 198, 66], c2: [188, 134, 24] },  // Yellow top-right
    { dx: -qOffset, dy: qOffset, c1: [224, 68, 62], c2: [152, 32, 28] },    // Red bottom-left
    { dx: qOffset, dy: qOffset, c1: [58, 134, 232], c2: [28, 78, 168] }     // Blue bottom-right
  ];

  const minX = Math.max(0, Math.floor(cx - boardHalf - 20 * scale));
  const maxX = Math.min(size - 1, Math.ceil(cx + boardHalf + 20 * scale));
  const minY = Math.max(0, Math.floor(cy - boardHalf - 20 * scale));
  const maxY = Math.min(size - 1, Math.ceil(cy + boardHalf + 20 * scale));

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const idx = (y * size + x) * 4;

      // Drop shadow under board
      const shDist = roundedRectSDF(px - 2 * scale, py - 10 * scale, cx, cy, boardHalf + 10 * scale, boardHalf + 10 * scale, 40 * scale);
      if (shDist < 18 * scale) {
        const sA = clamp01(1 - (shDist + 2 * scale) / (20 * scale)) * 0.42;
        blendPixel(buf, idx, 10, 5, 2, sA);
      }

      // Gold frame border
      const outer = roundedRectSDF(px, py, cx, cy, boardHalf + 9 * scale, boardHalf + 9 * scale, 38 * scale);
      if (outer < 1) {
        const grad = clamp01(1 - ((py - (cy - boardHalf)) / (boardHalf * 2)));
        const gr = mix(178, 245, grad);
        const gg = mix(128, 204, grad);
        const gb = mix(54, 108, grad);
        blendPixel(buf, idx, gr, gg, gb, clamp01(1 - outer));
      }

      // Ivory board surface
      const inner = roundedRectSDF(px, py, cx, cy, boardHalf - 4 * scale, boardHalf - 4 * scale, 30 * scale);
      if (inner < 1) {
        const lgt = 1 - Math.hypot((px - cx) / boardHalf, (py - (cy - boardHalf * 0.3)) / boardHalf) * 0.08;
        blendPixel(buf, idx, 248 * lgt, 239 * lgt, 218 * lgt, clamp01(1 - inner));
      }

      // Four colored home yards
      for (const q of quads) {
        const qx = cx + q.dx;
        const qy = cy + q.dy;
        const qd = roundedRectSDF(px, py, qx, qy, quadHalf, quadHalf, 18 * scale);
        if (qd < 1) {
          const t = clamp01((py - (qy - quadHalf)) / (quadHalf * 2));
          blendPixel(buf, idx, mix(q.c1[0], q.c2[0], t), mix(q.c1[1], q.c2[1], t), mix(q.c1[2], q.c2[2], t), clamp01(1 - qd));

          // Inner cream diamond/slot
          const sd = roundedRectSDF(px, py, qx, qy, quadHalf * 0.62, quadHalf * 0.62, 12 * scale);
          if (sd < 1) {
            blendPixel(buf, idx, 250, 244, 228, clamp01(1 - sd) * 0.96);
          }

          // Turned pawn silhouette / pip dot in yard center
          const pawnD = Math.hypot(px - qx, py - qy);
          const pr = quadHalf * 0.28;
          if (pawnD < pr + 4 * scale) {
            // rim
            if (pawnD < pr + 2.5 * scale) {
              blendPixel(buf, idx, q.c2[0], q.c2[1], q.c2[2], clamp01(pr + 2.5 * scale - pawnD));
            }
            if (pawnD < pr) {
              const hl = clamp01(1 - Math.hypot(px - (qx - pr * 0.32), py - (qy - pr * 0.35)) / (pr * 1.25));
              const rr = mix(q.c2[0], 255, hl * 0.65);
              const gg = mix(q.c2[1], 255, hl * 0.65);
              const bb = mix(q.c2[2], 255, hl * 0.65);
              blendPixel(buf, idx, rr, gg, bb, clamp01(pr - pawnD));
            }
          }
        }
      }

      // Center ivory die badge tilted cleanly
      const dx = px - cx;
      const dy = py - cy;
      const dieHalf = boardHalf * 0.31;
      const dieShadow = roundedRectSDF(dx - 2 * scale, dy - 7 * scale, 0, 0, dieHalf + 2 * scale, dieHalf + 2 * scale, 18 * scale);
      if (dieShadow < 12 * scale) {
        blendPixel(buf, idx, 20, 12, 6, clamp01(1 - (dieShadow + 2 * scale) / (14 * scale)) * 0.5);
      }
      const dieBody = roundedRectSDF(dx, dy, 0, 0, dieHalf, dieHalf, 16 * scale);
      if (dieBody < 1) {
        const dt = clamp01((dy + dieHalf) / (dieHalf * 2));
        blendPixel(buf, idx, mix(255, 228, dt), mix(252, 214, dt), mix(244, 186, dt), clamp01(1 - dieBody));
        // Subtle bevel inner line
        const dieRim = Math.abs(roundedRectSDF(dx, dy, 0, 0, dieHalf - 4 * scale, dieHalf - 4 * scale, 12 * scale));
        if (dieRim < 1.5 * scale) {
          blendPixel(buf, idx, 255, 255, 255, 0.55 * (1 - dieRim / (1.5 * scale)));
        }
        // 6 crimson/obsidian pips on the die (classic 6!)
        const pipOffX = dieHalf * 0.44;
        const pipOffY = dieHalf * 0.52;
        const pipR = dieHalf * 0.175;
        const pips = [
          [-pipOffX, -pipOffY], [pipOffX, -pipOffY],
          [-pipOffX, 0], [pipOffX, 0],
          [-pipOffX, pipOffY], [pipOffX, pipOffY]
        ];
        for (const [pxx, pyy] of pips) {
          const pd = Math.hypot(dx - pxx, dy - pyy);
          if (pd < pipR + 1.5 * scale) {
            const innerPip = clamp01(pipR + 0.5 * scale - pd);
            const hl = clamp01(1 - Math.hypot(dx - (pxx - pipR * 0.25), dy - (pyy - pipR * 0.25)) / (pipR * 1.4));
            blendPixel(buf, idx, mix(155, 225, hl * 0.5), mix(22, 42, hl * 0.4), mix(26, 48, hl * 0.4), innerPip);
          }
        }
      }
    }
  }

  return encodePNG(size, size, buf);
}

function writeIcons() {
  const outDir = path.join(__dirname, '..', 'public', 'icons');
  fs.mkdirSync(outDir, { recursive: true });

  const specs = [
    { file: 'apple-touch-icon-180.png', size: 180, maskable: false },
    { file: 'icon-192.png', size: 192, maskable: false },
    { file: 'icon-512.png', size: 512, maskable: false },
    { file: 'maskable-512.png', size: 512, maskable: true }
  ];

  for (const s of specs) {
    const png = generateLudoIcon(s.size, { maskable: s.maskable });
    const target = path.join(outDir, s.file);
    fs.writeFileSync(target, png);
    console.log(`Generated ${s.file} (${png.length} bytes)`);
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#5a3620"/>
      <stop offset="100%" stop-color="#2b190e"/>
    </linearGradient>
  </defs>
  <rect width="64" height="64" rx="14" fill="url(#bg)"/>
  <rect x="7" y="7" width="50" height="50" rx="8" fill="#f7eed9" stroke="#d9a84e" stroke-width="2.5"/>
  <rect x="10" y="10" width="20" height="20" rx="4" fill="#2e8b57"/>
  <rect x="34" y="10" width="20" height="20" rx="4" fill="#e0a922"/>
  <rect x="10" y="34" width="20" height="20" rx="4" fill="#cf3d38"/>
  <rect x="34" y="34" width="20" height="20" rx="4" fill="#2b74d8"/>
  <rect x="22" y="22" width="20" height="20" rx="4" fill="#fffaf0" stroke="#c89e4b" stroke-width="1.5"/>
  <circle cx="28" cy="27.5" r="2" fill="#a82020"/>
  <circle cx="36" cy="27.5" r="2" fill="#a82020"/>
  <circle cx="28" cy="32" r="2" fill="#a82020"/>
  <circle cx="36" cy="32" r="2" fill="#a82020"/>
  <circle cx="28" cy="36.5" r="2" fill="#a82020"/>
  <circle cx="36" cy="36.5" r="2" fill="#a82020"/>
</svg>
`;
  fs.writeFileSync(path.join(outDir, 'favicon.svg'), svg);
  console.log('Generated favicon.svg');
}

writeIcons();

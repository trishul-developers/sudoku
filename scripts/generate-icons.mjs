#!/usr/bin/env node
/**
 * Zero-dependency deterministic raster PNG generator for Pure Sudoku.
 * Renders anti-aliased (4x supersampled) Indigo (#3B5BA9) Sudoku grid icons
 * for PWA manifest, iOS apple-touch-icon, and Android legacy API 24-25 mipmaps.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const INDIGO = [0x3B, 0x5B, 0xA9, 255];
const WHITE = [255, 255, 255, 255];

const DIGIT_SEGMENTS = {
  1: [[[0.55, 0.24], [0.55, 0.76]]],
  2: [[[0.30, 0.24], [0.70, 0.24]], [[0.70, 0.24], [0.70, 0.50]], [[0.70, 0.50], [0.30, 0.50]], [[0.30, 0.50], [0.30, 0.76]], [[0.30, 0.76], [0.70, 0.76]]],
  3: [[[0.30, 0.24], [0.70, 0.24]], [[0.70, 0.24], [0.70, 0.76]], [[0.30, 0.50], [0.70, 0.50]], [[0.30, 0.76], [0.70, 0.76]]],
  4: [[[0.30, 0.24], [0.30, 0.50]], [[0.30, 0.50], [0.70, 0.50]], [[0.70, 0.24], [0.70, 0.76]]],
  5: [[[0.70, 0.24], [0.30, 0.24]], [[0.30, 0.24], [0.30, 0.50]], [[0.30, 0.50], [0.70, 0.50]], [[0.70, 0.50], [0.70, 0.76]], [[0.70, 0.76], [0.30, 0.76]]],
  6: [[[0.70, 0.24], [0.30, 0.24]], [[0.30, 0.24], [0.30, 0.76]], [[0.30, 0.50], [0.70, 0.50]], [[0.70, 0.50], [0.70, 0.76]], [[0.70, 0.76], [0.30, 0.76]]],
  7: [[[0.30, 0.24], [0.70, 0.24]], [[0.70, 0.24], [0.70, 0.76]]],
  8: [[[0.30, 0.24], [0.70, 0.24]], [[0.30, 0.50], [0.70, 0.50]], [[0.30, 0.76], [0.70, 0.76]], [[0.30, 0.24], [0.30, 0.76]], [[0.70, 0.24], [0.70, 0.76]]],
  9: [[[0.30, 0.24], [0.70, 0.24]], [[0.30, 0.50], [0.70, 0.50]], [[0.30, 0.76], [0.70, 0.76]], [[0.30, 0.24], [0.30, 0.50]], [[0.70, 0.24], [0.70, 0.76]]]
};

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([len, tag, data, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  let t = lenSq > 0 ? ((px - x1) * dx + (py - y1) * dy) / lenSq : 0;
  t = Math.max(0, Math.min(1, t));
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  return Math.hypot(px - cx, py - cy);
}

function inRoundedRect(x, y, x0, y0, w, h, r) {
  const rx = Math.max(x0 + r - x, 0, x - (x0 + w - r));
  const ry = Math.max(y0 + r - y, 0, y - (y0 + h - r));
  return rx * rx + ry * ry <= r * r;
}

function renderIconPNG(size, shape, gridRatio) {
  const rgba = Buffer.alloc(size * size * 4);
  const gridSize = size * gridRatio;
  const offset = (size - gridSize) / 2;
  const cell = gridSize / 3;
  const cornerR = gridSize * (24 / 292);
  const bgR = size * (112 / 512);
  const outerHalfW = Math.max(1.0, (size * (9 / 512)) / 2);
  const digitHalfW = Math.max(0.75, (size * (5.5 / 512)) / 2);

  const segments = [];
  for (const i of [1, 2]) {
    segments.push([offset + i * cell, offset + outerHalfW, offset + i * cell, offset + gridSize - outerHalfW, outerHalfW]);
    segments.push([offset + outerHalfW, offset + i * cell, offset + gridSize - outerHalfW, offset + i * cell, outerHalfW]);
  }
  for (let idx = 0; idx < 9; idx++) {
    const r = Math.floor(idx / 3);
    const c = idx % 3;
    const cx = offset + c * cell;
    const cy = offset + r * cell;
    for (const [[x1, y1], [x2, y2]] of DIGIT_SEGMENTS[idx + 1]) {
      segments.push([cx + x1 * cell, cy + y1 * cell, cx + x2 * cell, cy + y2 * cell, digitHalfW]);
    }
  }

  const sub = [0.25, 0.75];
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let rAcc = 0;
      let gAcc = 0;
      let bAcc = 0;
      let aAcc = 0;

      for (const sy of sub) {
        for (const sx of sub) {
          const x = px + sx;
          const y = py + sy;

          let insideBg = true;
          if (shape === 'rounded') {
            insideBg = inRoundedRect(x, y, 0, 0, size, size, bgR);
          } else if (shape === 'circle') {
            const dx = x - size / 2;
            const dy = y - size / 2;
            insideBg = dx * dx + dy * dy <= (size / 2) * (size / 2);
          }
          if (!insideBg) continue;

          let isWhite =
            inRoundedRect(x, y, offset - outerHalfW, offset - outerHalfW, gridSize + 2 * outerHalfW, gridSize + 2 * outerHalfW, cornerR + outerHalfW) &&
            !inRoundedRect(x, y, offset + outerHalfW, offset + outerHalfW, gridSize - 2 * outerHalfW, gridSize - 2 * outerHalfW, Math.max(0, cornerR - outerHalfW));

          if (!isWhite && x >= offset - outerHalfW && x <= offset + gridSize + outerHalfW && y >= offset - outerHalfW && y <= offset + gridSize + outerHalfW) {
            for (let s = 0; s < segments.length; s++) {
              const seg = segments[s];
              if (distToSegment(x, y, seg[0], seg[1], seg[2], seg[3]) <= seg[4]) {
                isWhite = true;
                break;
              }
            }
          }

          const col = isWhite ? WHITE : INDIGO;
          rAcc += col[0];
          gAcc += col[1];
          bAcc += col[2];
          aAcc += col[3];
        }
      }

      const idx = (py * size + px) * 4;
      if (aAcc > 0) {
        rgba[idx] = Math.round(rAcc / (aAcc / 255));
        rgba[idx + 1] = Math.round(gAcc / (aAcc / 255));
        rgba[idx + 2] = Math.round(bAcc / (aAcc / 255));
        rgba[idx + 3] = Math.round(aAcc / 4);
      }
    }
  }
  return encodePNG(size, size, rgba);
}

const outputs = [
  ['www/icons/icon-192.png', 192, 'rounded', 0.56],
  ['www/icons/icon-512.png', 512, 'rounded', 0.56],
  ['www/icons/icon-maskable-512.png', 512, 'full', 0.50],
  ['www/icons/apple-touch-icon-180.png', 180, 'full', 0.56],
  ['android/app/src/main/res/mipmap-mdpi/ic_launcher.png', 48, 'rounded', 0.56],
  ['android/app/src/main/res/mipmap-mdpi/ic_launcher_round.png', 48, 'circle', 0.52],
  ['android/app/src/main/res/mipmap-hdpi/ic_launcher.png', 72, 'rounded', 0.56],
  ['android/app/src/main/res/mipmap-hdpi/ic_launcher_round.png', 72, 'circle', 0.52],
  ['android/app/src/main/res/mipmap-xhdpi/ic_launcher.png', 96, 'rounded', 0.56],
  ['android/app/src/main/res/mipmap-xhdpi/ic_launcher_round.png', 96, 'circle', 0.52],
  ['android/app/src/main/res/mipmap-xxhdpi/ic_launcher.png', 144, 'rounded', 0.56],
  ['android/app/src/main/res/mipmap-xxhdpi/ic_launcher_round.png', 144, 'circle', 0.52],
  ['android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png', 192, 'rounded', 0.56],
  ['android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_round.png', 192, 'circle', 0.52]
];

for (const [relPath, size, shape, ratio] of outputs) {
  const full = resolve(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, renderIconPNG(size, shape, ratio));
}

console.log(`Generated ${outputs.length} deterministic PNG icons.`);

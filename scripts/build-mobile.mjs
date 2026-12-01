import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const rootDir = process.cwd();
const docsDir = path.join(rootDir, 'docs');

fs.rmSync(docsDir, { recursive: true, force: true });
fs.mkdirSync(path.join(docsDir, 'icons'), { recursive: true });

// Copy static PWA shell files
for (const file of ['index.html', 'mobile.css', 'manifest.webmanifest', 'sw.js']) {
  fs.copyFileSync(path.join(rootDir, 'src/mobile', file), path.join(docsDir, file));
}
fs.writeFileSync(path.join(docsDir, '.nojekyll'), '');

// Signed distance to rounded box
function sdRoundBox(px, py, cx, cy, hx, hy, r) {
  const dx = Math.abs(px - cx) - (hx - r);
  const dy = Math.abs(py - cy) - (hy - r);
  const outDist = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  const inDist = Math.min(Math.max(dx, dy), 0);
  return outDist + inDist - r;
}

function sampleIconPixel(nx, ny) {
  const bgDist = sdRoundBox(nx, ny, 0, 0, 0.45, 0.45, 0.14);
  if (bgDist > 0) return [0, 0, 0, 0];

  const gradT = (nx + 0.5) * 0.55 + (ny + 0.5) * 0.45;
  let r = 18 + gradT * 36;
  let g = 96 + (1 - gradT) * 58;
  let b = 228 + gradT * 20;

  const sheen = Math.max(0, 0.35 - (nx + 0.35) - (ny + 0.35));
  r = Math.min(255, r + sheen * 55);
  g = Math.min(255, g + sheen * 55);
  b = Math.min(255, b + sheen * 35);

  const cardDist = sdRoundBox(nx, ny, 0, -0.02, 0.32, 0.24, 0.07);
  const inPointer =
    nx >= -0.2 &&
    nx <= -0.06 &&
    ny >= 0.2 &&
    ny <= 0.31 &&
    ny - 0.2 <= (nx + 0.2) * 0.9 &&
    ny - 0.2 <= (-0.06 - nx) * 1.1;

  if (cardDist <= 0 || inPointer) {
    r = 15;
    g = 23;
    b = 42;
    const py1 = sdRoundBox(nx, ny, -0.15, -0.145, 0.055, 0.018, 0.009) <= 0;
    const py2 = sdRoundBox(nx, ny, 0.0, -0.145, 0.055, 0.018, 0.009) <= 0;
    const py3 = sdRoundBox(nx, ny, 0.15, -0.145, 0.055, 0.018, 0.009) <= 0;
    const zh1 = sdRoundBox(nx, ny, -0.15, -0.065, 0.06, 0.032, 0.015) <= 0;
    const zh2 = sdRoundBox(nx, ny, 0.0, -0.065, 0.06, 0.032, 0.015) <= 0;
    const zhHigh = sdRoundBox(nx, ny, 0.15, -0.065, 0.06, 0.032, 0.015) <= 0;
    const viBar = sdRoundBox(nx, ny, -0.02, 0.075, 0.21, 0.032, 0.016) <= 0;

    if (py3 || zhHigh) {
      r = 251;
      g = 191;
      b = 36;
    } else if (py1 || py2 || zh1 || zh2) {
      r = 255;
      g = 255;
      b = 255;
    } else if (viBar) {
      r = 125;
      g = 211;
      b = 252;
    }
  }

  const liveDist = Math.hypot(nx - 0.28, ny + 0.28);
  if (liveDist <= 0.085) {
    if (liveDist <= 0.058) {
      r = 16;
      g = 185;
      b = 129;
    } else {
      r = 255;
      g = 255;
      b = 255;
    }
  }

  return [r, g, b, 255];
}

function createPngIcon(size) {
  const width = size;
  const height = size;
  const rawData = Buffer.alloc((width * 4 + 1) * height);
  const samples = 4;

  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 4 + 1);
    rawData[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sa = 0;

      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const nx = (x + (sx + 0.5) / samples) / width - 0.5;
          const ny = (y + (sy + 0.5) / samples) / height - 0.5;
          const [r, g, b, a] = sampleIconPixel(nx, ny);
          const alphaNorm = a / 255;
          sr += r * alphaNorm;
          sg += g * alphaNorm;
          sb += b * alphaNorm;
          sa += a;
        }
      }

      const finalAlpha = Math.round(sa / (samples * samples));
      const px = rowStart + 1 + x * 4;
      if (finalAlpha === 0) {
        rawData[px] = rawData[px + 1] = rawData[px + 2] = rawData[px + 3] = 0;
      } else {
        const weight = sa / 255;
        rawData[px] = Math.min(255, Math.round(sr / weight));
        rawData[px + 1] = Math.min(255, Math.round(sg / weight));
        rawData[px + 2] = Math.min(255, Math.round(sb / weight));
        rawData[px + 3] = finalAlpha;
      }
    }
  }

  function crc32(buf) {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      crc ^= buf[i];
      for (let j = 0; j < 8; j++) {
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
      }
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function chunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  }

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = zlib.deflateSync(rawData);
  return Buffer.concat([signature, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

for (const size of [180, 192, 512]) {
  fs.writeFileSync(path.join(docsDir, 'icons', `icon${size}.png`), createPngIcon(size));
}

await esbuild.build({
  entryPoints: ['src/mobile/index.ts'],
  bundle: true,
  minify: true,
  format: 'esm',
  target: ['safari16', 'chrome116'],
  outfile: 'docs/mobile.js'
});

console.log('✅ Mobile PWA built -> docs/ (ready for GitHub Pages)');

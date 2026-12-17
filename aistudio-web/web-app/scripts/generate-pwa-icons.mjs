import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, "../public");
fs.mkdirSync(publicDir, { recursive: true });

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function renderMizanPng(size, maskable = false) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const bg = [21, 94, 89, 255]; // #155E59 Deep Ledger Teal
  const fg = [248, 250, 252, 255]; // #F8FAFC Crisp Alabaster
  const accent = [203, 213, 225, 255]; // #CBD5E1 Slate Rule

  const pad = maskable ? 0.22 : 0.14;
  const minX = size * pad;
  const maxX = size * (1 - pad);
  const cx = size / 2;
  const cy = size / 2;
  const span = maxX - minX;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0; // Filter type 0
    for (let x = 0; x < size; x++) {
      let color = bg;

      const nx = (x - cx) / (span / 2); // -1..1 inside safe area
      const ny = (y - cy) / (span / 2);

      // Clean architectural balance scale emblem:
      // 1. Central vertical pillar
      const inPillar = Math.abs(nx) <= 0.08 && ny >= -0.62 && ny <= 0.62;
      // 2. Horizontal beam
      const inBeam = Math.abs(ny + 0.36) <= 0.075 && Math.abs(nx) <= 0.72;
      // 3. Base pedestal
      const inBase = ny >= 0.52 && ny <= 0.66 && Math.abs(nx) <= 0.44;
      // 4. Left & right balance pans
      const inLeftPan =
        ny >= 0.08 && ny <= 0.22 && nx >= -0.78 && nx <= -0.26;
      const inRightPan =
        ny >= 0.08 && ny <= 0.22 && nx >= 0.26 && nx <= 0.78;
      // 5. Left & right suspension stems
      const inLeftStem =
        Math.abs(nx + 0.52) <= 0.045 && ny >= -0.32 && ny <= 0.1;
      const inRightStem =
        Math.abs(nx - 0.52) <= 0.045 && ny >= -0.32 && ny <= 0.1;
      // 6. Outer subtle frame (non-maskable)
      const inFrame =
        !maskable &&
        Math.abs(nx) <= 1.06 &&
        Math.abs(ny) <= 1.06 &&
        (Math.abs(nx) >= 0.99 || Math.abs(ny) >= 0.99);

      if (inPillar || inBeam || inBase || inLeftPan || inRightPan) {
        color = fg;
      } else if (inLeftStem || inRightStem || inFrame) {
        color = accent;
      }

      const idx = rowStart + 1 + x * 4;
      raw[idx] = color[0];
      raw[idx + 1] = color[1];
      raw[idx + 2] = color[2];
      raw[idx + 3] = color[3];
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

fs.writeFileSync(path.join(publicDir, "pwa-192x192.png"), renderMizanPng(192, false));
fs.writeFileSync(path.join(publicDir, "pwa-512x512.png"), renderMizanPng(512, false));
fs.writeFileSync(path.join(publicDir, "pwa-maskable-512x512.png"), renderMizanPng(512, true));
fs.writeFileSync(path.join(publicDir, "apple-touch-icon.png"), renderMizanPng(180, false));

const faviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <rect width="64" height="64" rx="12" fill="#155E59"/>
  <rect x="29" y="13" width="6" height="36" rx="1.5" fill="#F8FAFC"/>
  <rect x="12" y="19" width="40" height="4.5" rx="1.5" fill="#F8FAFC"/>
  <rect x="19" y="47" width="26" height="4.5" rx="1.5" fill="#F8FAFC"/>
  <rect x="17" y="23.5" width="2.5" height="12.5" fill="#CBD5E1"/>
  <rect x="44.5" y="23.5" width="2.5" height="12.5" fill="#CBD5E1"/>
  <rect x="11" y="35" width="14.5" height="4.5" rx="1.5" fill="#F8FAFC"/>
  <rect x="38.5" y="35" width="14.5" height="4.5" rx="1.5" fill="#F8FAFC"/>
</svg>
`;
fs.writeFileSync(path.join(publicDir, "favicon.svg"), faviconSvg, "utf8");
console.log("Generated MIZAN ERP PWA PNG icons and favicon.svg in web-app/public/");

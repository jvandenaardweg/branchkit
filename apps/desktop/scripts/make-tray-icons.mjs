/**
 * Generates the menu-bar tray icons (a status disc) as RGBA PNGs — no image deps.
 * trayTemplate.png is a black template image macOS auto-tints for light/dark; trayAlert.png
 * is a red, non-template image for the attention state. @2x variants are for Retina.
 *
 *   node scripts/make-tray-icons.mjs   →   resources/tray/{trayTemplate,trayAlert}{,@2x}.png
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const outDir = join(dirname(fileURLToPath(import.meta.url)), "..", "resources", "tray");

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xed_b8_83_20 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xff_ff_ff_ff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xff_ff_ff_ff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function pngRGBA(size, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** A filled disc with a 1px feathered edge, in the given RGB. */
function disc(size, [r, g, b]) {
  const buf = Buffer.alloc(size * size * 4);
  const center = (size - 1) / 2;
  const radius = size * 0.42;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dist = Math.hypot(x - center, y - center);
      const coverage = Math.max(0, Math.min(1, radius - dist + 0.5));
      const i = (y * size + x) * 4;
      buf[i] = r;
      buf[i + 1] = g;
      buf[i + 2] = b;
      buf[i + 3] = Math.round(coverage * 255);
    }
  }
  return buf;
}

const BLACK = [0, 0, 0];
const RED = [220, 38, 38];

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "trayTemplate.png"), pngRGBA(16, disc(16, BLACK)));
writeFileSync(join(outDir, "trayTemplate@2x.png"), pngRGBA(32, disc(32, BLACK)));
writeFileSync(join(outDir, "trayAlert.png"), pngRGBA(16, disc(16, RED)));
writeFileSync(join(outDir, "trayAlert@2x.png"), pngRGBA(32, disc(32, RED)));
console.log("wrote tray icons to", outDir);

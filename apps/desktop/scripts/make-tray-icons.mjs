/**
 * Generates the menu-bar tray icons as RGBA PNGs — no image deps.
 *
 * The icon is the app's "stack" glyph (the sidebar LayersIcon) with a small status dot
 * in the corner. Because the dot is coloured, the image can't be a macOS template image
 * (those are monochrome + auto-tinted), so we bake a light/dark glyph per theme and let
 * the main process pick by `nativeTheme.shouldUseDarkColors`. Output, for tone in
 * {green,amber,red,muted} × theme in {light,dark}:  stack-<tone>-<theme>{,@2x}.png
 *
 *   node scripts/make-tray-icons.mjs   →   resources/tray/stack-*.png
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const outDir = join(dirname(fileURLToPath(import.meta.url)), "..", "resources", "tray");

// --- PNG encoder ---------------------------------------------------------------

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

  for (const byte of buf) {
    c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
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

// --- drawing -------------------------------------------------------------------

// The sidebar LayersIcon paths, in its 24x24 viewBox, as line segments.
const STACK_SEGMENTS = [
  // top diamond: M12 2 2 7 l10 5 10-5 -10-5 Z
  [12, 2, 2, 7],
  [2, 7, 12, 12],
  [12, 12, 22, 7],
  [22, 7, 12, 2],
  // middle chevron: m2 12 10 5 10-5
  [2, 12, 12, 17],
  [12, 17, 22, 12],
  // bottom chevron: m2 17 10 5 10-5
  [2, 17, 12, 22],
  [12, 22, 22, 17],
];

function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;

  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

const clamp01 = (v) => Math.max(0, Math.min(1, v));

/** Compose the stack glyph (in `glyph` RGB) + a corner status dot (in `dot` RGB) at `size`px. */
function drawIcon(size, glyph, dot) {
  const buf = Buffer.alloc(size * size * 4);
  const pad = size * 0.09;
  const content = size - 2 * pad;
  const toPx = (v) => pad + (v / 24) * content;
  const strokeHalf = Math.max(0.6, size * 0.05);

  // pre-scale the segments into pixel space
  const segs = STACK_SEGMENTS.map(([ax, ay, bx, by]) => [toPx(ax), toPx(ay), toPx(bx), toPx(by)]);

  const dotR = size * 0.22;
  const margin = size * 0.05;
  const cx = size - dotR - margin;
  const cy = size - dotR - margin;
  const halo = size * 0.07; // transparent ring separating the dot from the glyph

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;

      // glyph stroke coverage = distance to the nearest segment
      let minDist = Number.POSITIVE_INFINITY;

      for (const [ax, ay, bx, by] of segs) {
        const d = distToSegment(px, py, ax, ay, bx, by);

        if (d < minDist) {
          minDist = d;
        }
      }

      let [r, g, b] = glyph;
      let a = clamp01(strokeHalf - minDist + 0.5) * 255;

      // status dot in the corner (knocks a small transparent halo out of the glyph)
      const dd = Math.hypot(px - cx, py - cy);

      if (dd <= dotR + halo) {
        [r, g, b] = dot;
        a = clamp01(dotR - dd + 0.5) * 255;
      }

      const i = (y * size + x) * 4;

      buf[i] = r;
      buf[i + 1] = g;
      buf[i + 2] = b;
      buf[i + 3] = Math.round(a);
    }
  }

  return buf;
}

// --- palette + output ----------------------------------------------------------

const GLYPH = { light: [17, 24, 39], dark: [249, 250, 251] };

const DOT = {
  green: [48, 209, 88],
  amber: [255, 159, 10],
  red: [255, 69, 58],
  muted: [152, 152, 157],
};

mkdirSync(outDir, { recursive: true });

for (const theme of ["light", "dark"]) {
  for (const tone of ["green", "amber", "red", "muted"]) {
    const glyph = GLYPH[theme];
    const dot = DOT[tone];

    writeFileSync(join(outDir, `stack-${tone}-${theme}.png`), pngRGBA(16, drawIcon(16, glyph, dot)));
    writeFileSync(join(outDir, `stack-${tone}-${theme}@2x.png`), pngRGBA(32, drawIcon(32, glyph, dot)));
  }
}

console.log("wrote tray icons to", outDir);

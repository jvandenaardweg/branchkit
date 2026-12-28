/**
 * Generates the macOS app icon as RGBA PNGs — no image deps.
 *
 * The icon is the app's "stack" glyph (the sidebar LayersIcon) stroked in the theme's
 * primary green (#1fb86b) on a flat dark squircle (#0a0a0a, Tailwind neutral-950) — the
 * sidebar mark, promoted to an app icon. The squircle follows Apple's icon grid: an
 * 824/1024 rounded-rect body centered on a transparent 1024 canvas.
 *
 * Output: build/icon.png (1024) plus build/icon.icns (via iconutil, macOS only), and
 * two full-bleed vector variants for use outside macOS (README, web, favicons):
 * build/icon.svg (rounded, same corner ratio as the app icon) and build/icon-square.svg
 * (square corners, for containers that apply their own masking).
 * electron-builder picks build/icon.icns up automatically (buildResources: build).
 *
 *   node scripts/make-app-icon.mjs   →   build/icon.{png,icns,svg} + icon-square.svg
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const outDir = join(dirname(fileURLToPath(import.meta.url)), "..", "build");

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

/** Signed distance to a rounded rect centered at (c, c) with half-side `half`, radius `r`. */
function distToRoundRect(px, py, c, half, r) {
  const qx = Math.abs(px - c) - (half - r);
  const qy = Math.abs(py - c) - (half - r);
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inside = Math.min(Math.max(qx, qy), 0);

  return outside + inside - r;
}

const clamp01 = (v) => Math.max(0, Math.min(1, v));

const BG = [10, 10, 10]; // Tailwind neutral-950 #0a0a0a
const GLYPH = [31, 184, 107]; // --color-green #1fb86b

// Apple icon grid, as fractions of the canvas: 824/1024 body, ~185/1024 corner radius.
const BODY = 824 / 1024;
const RADIUS = 185.4 / 1024;

/** Compose the flat dark squircle + green stack glyph at `size`px. */
function drawIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const center = size / 2;
  const bodyHalf = (size * BODY) / 2;
  const cornerR = size * RADIUS;

  // glyph content box: 60% of the body, centered (the 24-unit viewBox is square)
  const glyphBox = size * BODY * 0.6;
  const glyphOrigin = center - glyphBox / 2;
  const toPx = (v) => glyphOrigin + (v / 24) * glyphBox;
  // stroke-width ≈ 2.2 in the 24-unit viewBox — a touch heavier than the sidebar's 2
  const strokeHalf = Math.max(0.6, (glyphBox * 1.1) / 24);

  const segs = STACK_SEGMENTS.map(([ax, ay, bx, by]) => [toPx(ax), toPx(ay), toPx(bx), toPx(by)]);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;

      const bodyAlpha = clamp01(0.5 - distToRoundRect(px, py, center, bodyHalf, cornerR));

      if (bodyAlpha === 0) {
        continue; // fully outside the squircle — leave transparent
      }

      // glyph stroke coverage = distance to the nearest segment
      let minDist = Number.POSITIVE_INFINITY;

      for (const [ax, ay, bx, by] of segs) {
        const d = distToSegment(px, py, ax, ay, bx, by);

        if (d < minDist) {
          minDist = d;
        }
      }

      const glyphAlpha = clamp01(strokeHalf - minDist + 0.5);

      const i = (y * size + x) * 4;

      buf[i] = Math.round(BG[0] + (GLYPH[0] - BG[0]) * glyphAlpha);
      buf[i + 1] = Math.round(BG[1] + (GLYPH[1] - BG[1]) * glyphAlpha);
      buf[i + 2] = Math.round(BG[2] + (GLYPH[2] - BG[2]) * glyphAlpha);
      buf[i + 3] = Math.round(bodyAlpha * 255);
    }
  }

  return buf;
}

// --- SVG variants ----------------------------------------------------------------

// Full-bleed 1024 viewBox (no macOS grid margins): the background fills the canvas and
// the glyph keeps the same 60%-of-body proportion as the PNG. `cornerRadius` scales the
// icon's 185.4/824 corner ratio for the rounded variant; 0 gives the square one.
function svgIcon(cornerRadius) {
  const glyphBox = 1024 * 0.6;
  const origin = (1024 - glyphBox) / 2;
  const scale = Number((glyphBox / 24).toFixed(4));
  const rx = cornerRadius ? ` rx="${Number(cornerRadius.toFixed(4))}"` : "";

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <rect width="1024" height="1024"${rx} fill="#0a0a0a"/>
  <g transform="translate(${origin} ${origin}) scale(${scale})" fill="none" stroke="#1fb86b" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 2 2 7l10 5 10-5-10-5Z"/>
    <path d="m2 17 10 5 10-5"/>
    <path d="m2 12 10 5 10-5"/>
  </g>
</svg>
`;
}

// --- output ----------------------------------------------------------------------

// Every size the .iconset needs; each distinct pixel size is rendered once.
const ICONSET_FILES = [
  ["icon_16x16.png", 16],
  ["icon_16x16@2x.png", 32],
  ["icon_32x32.png", 32],
  ["icon_32x32@2x.png", 64],
  ["icon_128x128.png", 128],
  ["icon_128x128@2x.png", 256],
  ["icon_256x256.png", 256],
  ["icon_256x256@2x.png", 512],
  ["icon_512x512.png", 512],
  ["icon_512x512@2x.png", 1024],
];

const rendered = new Map();

const pngFor = (size) => {
  if (!rendered.has(size)) {
    rendered.set(size, pngRGBA(size, drawIcon(size)));
  }

  return rendered.get(size);
};

const iconsetDir = join(outDir, "icon.iconset");

mkdirSync(iconsetDir, { recursive: true });

for (const [name, size] of ICONSET_FILES) {
  writeFileSync(join(iconsetDir, name), pngFor(size));
}

writeFileSync(join(outDir, "icon.png"), pngFor(1024));
writeFileSync(join(outDir, "icon.svg"), svgIcon(1024 * (185.4 / 824)));
writeFileSync(join(outDir, "icon-square.svg"), svgIcon(0));

if (process.platform === "darwin") {
  execFileSync("iconutil", ["-c", "icns", iconsetDir, "-o", join(outDir, "icon.icns")]);
  rmSync(iconsetDir, { recursive: true });
  console.log("wrote icon.png + icon.icns + icon.svg + icon-square.svg to", outDir);
} else {
  console.log("wrote icon.png + icon.iconset + icon.svg + icon-square.svg to", outDir, "(run iconutil on macOS for icon.icns)");
}

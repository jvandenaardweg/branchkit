// Makes the image that link previews show for each article, public/og/<slug>.png, from its title in
// src/blog/articles.ts. Run `pnpm article-images` after adding an article or changing a title, look at the new
// image and commit it. Needs Google Chrome. With --check, the build fails when an image is missing or has another title.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { crc32 } from "node:zlib";

import { chromium } from "playwright-core";

import { ARTICLES, AUTHOR } from "../src/blog/articles.ts";

const { resolve } = createRequire(import.meta.url);
const FOLDER = join(import.meta.dirname, "../public/og");
const base64 = (path) => readFileSync(path).toString("base64");
const font = (name, path) =>
  `@font-face { font-family: ${name}; src: url(data:font/woff2;base64,${base64(resolve(path))}); font-weight: 100 900; }`;

/** The bottom left corner stays empty: X can put the title of the page there. */
const STYLE = `
  ${font("Host", "@fontsource-variable/host-grotesk/files/host-grotesk-latin-wght-normal.woff2")}
  ${font("Geist", "@fontsource-variable/geist/files/geist-latin-wght-normal.woff2")}
  * { box-sizing: border-box; margin: 0; }
  body { position: relative; width: 1200px; height: 630px; overflow: hidden; background: #0f0f0e; color: #f1f0ea; font-family: Geist; }
  canvas { position: absolute; inset: 0; }
  .brand { position: absolute; left: 64px; top: 52px; display: flex; align-items: center; gap: 14px; font: 500 32px/1 Geist; letter-spacing: -0.02em; }
  .text { position: absolute; left: 64px; top: 118px; width: 720px; height: 424px; display: flex; flex-direction: column; justify-content: center; gap: 34px; }
  h1 { font: 500 68px/1.1 Host; letter-spacing: -0.035em; text-wrap: balance; }
  .author { display: flex; align-items: center; gap: 16px; font: 500 30px Geist; letter-spacing: -0.015em; }
  .author img { width: 56px; height: 56px; border-radius: 50%; }
`;
const PAGE = `<!doctype html><style>${STYLE}</style><canvas width="1200" height="630"></canvas>
  <div class="brand">
    <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round">
      <path d="M12 2 2 7l10 5 10-5-10-5Z" /><path d="m2 12 10 5 10-5" /><path d="m2 17 10 5 10-5" />
    </svg>
    Branchkit
  </div>
  <div class="text">
    <h1></h1>
    <div class="author"><img alt="" src="data:image/jpeg;base64,${base64(join(import.meta.dirname, "../src/blog/author.jpg"))}" />${AUTHOR.name}</div>
  </div>`;

/** Runs in the page. The same numbers come back every time, so every image has the same pixels. */
function drawPixels() {
  const context = document.querySelector("canvas").getContext("2d");
  let seed = 1_234_567;
  const random = () => {
    seed = (seed * 16_807) % 2_147_483_647;
    return seed / 2_147_483_647;
  };
  const clamp = (value) => Math.max(0, Math.min(1, value));
  const square = (x, y, size, color, alpha) => {
    context.globalAlpha = alpha;
    context.fillStyle = color;
    context.fillRect(x - size / 2, y - size / 2, size, size);
  };
  const step = 14;
  const columns = Array.from({ length: Math.ceil(1200 / step) }, (_, i) => ({ x: i * step + step / 2, density: random() }));
  const rows = Array.from({ length: Math.ceil(630 / step) }, (_, i) => ({ y: i * step + step / 2, density: random() }));

  // The faint squares behind everything, fewer to see behind the text.
  for (const row of rows) {
    for (const column of columns) {
      if (random() < 0.1 + column.density * row.density * 0.5) {
        const right = clamp((column.x - 420) / 500);
        square(column.x, row.y, 4.5, "#8b8a82", (0.25 + random() * 0.75) * 0.3 * (0.35 + 0.65 * right * right * (3 - 2 * right)));
      }
    }
  }
  // The green ones, which pile up in the corner on the right.
  const greens = ["#2fbf7d", "#17a567", "#0a8f55", "#3fd693"];
  for (const { y } of rows) {
    for (const { x } of columns) {
      const right = clamp((x - 330) / 880);
      const top = 640 - 430 * (right * right * (3 - 2 * right)) ** 1.3 - 34 * Math.sin(x / 95) - 20 * Math.sin(x / 41 + 1);
      const below = y - top;
      const depth = clamp(below / 300 + 0.12);
      if (below >= -150 && random() < (below < 0 ? Math.exp(below / 45) * 0.55 : 0.55 + depth * 0.45)) {
        const size = 3 + clamp(depth * 1.1 + random() * 0.25) * 8.5;
        const color = random() < 0.07 ? "#7ff0bb" : greens[Math.floor(random() * greens.length)];
        square(x, y, size, color, 0.35 + 0.55 * clamp(depth + 0.2));
      }
    }
  }
}

/** Runs in the page. Makes the title smaller until it fits, and says whether it did. */
async function setTitle(title) {
  const heading = document.querySelector("h1");
  // A line doesn't end on a small word.
  heading.textContent = title.replaceAll(/\b(a|an|the|for|to|of|by|in|on) /gi, "$1\u00A0");
  await document.fonts.ready;
  for (let size = 68; size >= 44; size -= 2) {
    heading.style.fontSize = `${size}px`;
    if (heading.offsetHeight <= 300 && heading.scrollWidth <= heading.clientWidth) {
      return true;
    }
  }
  return false;
}

/** The image keeps the title it was made for in a text chunk, right before its last chunk, which is 12 bytes. */
function titleChunk(title) {
  const body = Buffer.from(`iTXtTitle\0\0\0\0\0${title}`);
  const chunk = Buffer.alloc(body.length + 8);
  chunk.writeUInt32BE(body.length - 4);
  body.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(body), body.length + 4);
  return chunk;
}

const articles = Object.values(ARTICLES).map(({ slug, title }) => ({ slug, title, path: join(FOLDER, `${slug}.png`) }));

if (process.argv.includes("--check")) {
  for (const { slug, title, path } of articles) {
    let image;
    try {
      image = readFileSync(path);
    } catch {
      throw new Error(`The article ${slug} has no image for link previews. Run \`pnpm article-images\` and commit public/og/${slug}.png.`);
    }
    if (!image.includes(titleChunk(title))) {
      throw new Error(`public/og/${slug}.png has another title than the article. Run \`pnpm article-images\` and commit the new image.`);
    }
  }
  console.log("Every article has an image with its title for link previews");
} else {
  // Chrome's software renderer gives the same picture on every computer.
  const browser = await chromium.launch({ channel: "chrome", args: ["--use-angle=swiftshader"] });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
    await page.setContent(PAGE);
    await page.evaluate(drawPixels);
    mkdirSync(FOLDER, { recursive: true });
    for (const { slug, title, path } of articles) {
      if (!(await page.evaluate(setTitle, title))) {
        throw new Error(`The title of ${slug} is too long for its image: ${title}`);
      }
      const image = await page.screenshot();
      writeFileSync(path, Buffer.concat([image.subarray(0, -12), titleChunk(title), image.subarray(-12)]));
      console.log(`Made public/og/${slug}.png`);
    }
  } finally {
    await browser.close();
  }
}

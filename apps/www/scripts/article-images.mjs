// Makes the image that link previews show for each article, public/og/<slug>.png, and for the overview,
// public/og/blog.png, from their texts in src/blog/articles.ts. Then the first picture of each article as an image for
// Google, public/og/<slug>-<shape>.png, from the built page. Run `pnpm article-images` after adding an article or
// changing a title, the overview's description or that picture, look at the new images and commit them. Needs Google
// Chrome. With --check, the build fails when an image is missing or no longer matches its page.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { crc32 } from "node:zlib";

import { chromium } from "playwright-core";

import { ALL, articlePath, AUTHOR, BLOG, SHAPES } from "../src/blog/articles.ts";
import { SITE } from "../src/home/commands.ts";

const { resolve } = createRequire(import.meta.url);
const FOLDER = join(import.meta.dirname, "../public/og");
const ASSETS = join(import.meta.dirname, "../.cloudflare/output/v1/workers/default/assets");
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
  .overview .text { width: 690px; gap: 24px; }
  .overview h1 { line-height: 1; letter-spacing: -0.04em; }
  .overview p { font: 400 32px/1.36 Geist; letter-spacing: -0.015em; color: #b5b4ac; text-wrap: balance; }
  .overview .author, body:not(.overview) p { display: none; }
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
    <p></p>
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

/** Runs in the page. Makes the title smaller until it fits, and says whether it did. The overview has a description and no author. */
async function setText({ title, description = "" }) {
  document.body.classList.toggle("overview", description !== "");
  document.querySelector("p").textContent = description;
  const heading = document.querySelector("h1");
  // A line doesn't end on a small word.
  heading.textContent = title.replaceAll(/\b(a|an|the|for|to|of|by|in|on) /gi, "$1\u00A0");
  await document.fonts.ready;
  for (let size = description ? 108 : 68; size >= 44; size -= 2) {
    heading.style.fontSize = `${size}px`;
    if (heading.offsetHeight <= 300 && heading.scrollWidth <= heading.clientWidth) {
      return true;
    }
  }
  return false;
}

/** Runs in the page of an article. Leaves only its first picture, drawn for a phone or a desktop, whichever is larger in this shape. */
function showPicture([width, height]) {
  const plate = document.querySelector(".fig .plate");
  const room = [width - 120, height - 120];
  const drawings = [...plate.querySelectorAll("svg")].map((svg) => {
    const { width: w, height: h } = svg.viewBox.baseVal;
    const scale = Math.min(room[0] / w, room[1] / h);
    return { svg, width: w * scale, height: h * scale };
  });
  const [largest] = drawings.toSorted((a, b) => b.width * b.height - a.width * a.height);
  for (const { svg } of drawings) {
    svg.style.cssText = svg === largest.svg ? `display: block; width: ${largest.width}px; max-width: none; margin: 0` : "display: none";
  }
  plate.style.cssText = "position: fixed; inset: 0; z-index: 99; display: grid; place-items: center; margin: 0; border: 0";
  const figure = plate.closest(".fig");
  figure.replaceChildren(plate);
  const blog = document.querySelector(".blog");
  blog.replaceChildren(figure);
  document.body.replaceChildren(blog);
}

/** What is in the first picture of an article, to see whether its images are still the same. */
function pictureOf({ slug }) {
  const html = readFileSync(join(ASSETS, `${articlePath(slug)}.html`), "utf8");
  const [, picture] = html.match(/<div class="plate">(.*?)<\/div>/s) ?? [];
  if (!picture) {
    throw new Error(`${slug} has no picture to make an image of for Google. Put a <Figure> in it.`);
  }
  return createHash("sha256").update(picture).digest("hex");
}

/** An image keeps what it was made from in a chunk, right before its last chunk, which is 12 bytes. */
const withSource = (image, source) => Buffer.concat([image.subarray(0, -12), chunkOf(source), image.subarray(-12)]);
function chunkOf(source) {
  const body = Buffer.from(`iTXtTitle\0\0\0\0\0${source}`);
  const chunk = Buffer.alloc(body.length + 8);
  chunk.writeUInt32BE(body.length - 4);
  body.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(body), body.length + 4);
  return chunk;
}

const images = [{ name: "blog", ...BLOG }, ...ALL.map(({ slug, title }) => ({ name: slug, title }))].map((text) => ({
  ...text,
  source: text.description ? `${text.title}\n${text.description}` : text.title,
}));
const pictures = ALL.map((article) => ({ name: article.slug, address: SITE + articlePath(article.slug), source: pictureOf(article) }));
const pathOf = (name) => join(FOLDER, `${name}.png`);
const shapesOf = ({ name, source }) => Object.entries(SHAPES).map(([shape, size]) => ({ name: `${name}-${shape}`, source, size }));

if (process.argv.includes("--check")) {
  for (const { name, source } of [...images, ...pictures.flatMap(shapesOf)]) {
    let image;
    try {
      image = readFileSync(pathOf(name));
    } catch {
      throw new Error(`public/og/${name}.png is missing. Run \`pnpm article-images\` and commit it.`);
    }
    if (!image.includes(chunkOf(source))) {
      throw new Error(`public/og/${name}.png no longer matches its page. Run \`pnpm article-images\` and commit the new image.`);
    }
  }
  console.log("The overview and every article have their images");
} else {
  // Chrome's software renderer gives the same picture on every computer.
  const browser = await chromium.launch({ channel: "chrome", args: ["--use-angle=swiftshader"] });
  const save = async (page, { name, source }) => {
    writeFileSync(pathOf(name), withSource(await page.screenshot(), source));
    console.log(`Made public/og/${name}.png`);
  };
  try {
    mkdirSync(FOLDER, { recursive: true });
    const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
    await page.setContent(PAGE);
    await page.evaluate(drawPixels);
    for (const image of images) {
      if (!(await page.evaluate(setText, image))) {
        throw new Error(`The title of ${image.name} is too long for its image: ${image.title}`);
      }
      await save(page, image);
    }

    const built = await browser.newPage({ reducedMotion: "reduce" });
    // Serve the build under the site's own address, without its scripts: React would put the rest of the page back.
    await built.route("**/*", (route) => {
      const { origin, pathname } = new URL(route.request().url());
      const path = [pathname, `${pathname}.html`].map((name) => join(ASSETS, name)).find((file) => existsSync(file));
      return origin === SITE && path && !path.endsWith(".js") ? route.fulfill({ path }) : route.fulfill({ status: 404 });
    });
    for (const picture of pictures) {
      for (const image of shapesOf(picture)) {
        const [width, height] = image.size;
        await built.setViewportSize({ width, height });
        await built.goto(picture.address);
        await built.addStyleTag({ content: ".plate::after { display: none; }" }); // no marks in the corners
        await built.evaluate(showPicture, image.size);
        await built.evaluate(() => document.fonts.ready.then(() => null));
        await built.waitForTimeout(500);
        await save(built, image);
      }
    }
  } finally {
    await browser.close();
  }
}

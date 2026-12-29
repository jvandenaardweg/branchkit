// Makes the images that link previews show: public/og.png for the homepage, from its text in src/home/commands.ts, and in
// public/og one for each article, <slug>.png, for the overview, blog.png, and for the author's page, author.png, from their
// texts in src/blog/articles.ts, for the page about Branchkit, about.png, from src/about/about.ts, and for each page of the
// docs, docs-<name>.png, from the heading of its file in /docs. Run
// `pnpm article-images` after adding an article or a page, or changing one of these texts, look at the new image and commit
// it. With names, such as `pnpm article-images home`, it makes only those. Needs Google Chrome. With --check, the build fails
// when an image is missing or has another text.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { crc32 } from "node:zlib";

import { chromium } from "playwright-core";

import { ABOUT } from "../src/about/about.ts";
import { ALL, AUTHOR, BLOG } from "../src/blog/articles.ts";
import { ALL_PAGES, curly, fileOf as sourceOf, imageName } from "../src/docs/pages.ts";
import { HERO } from "../src/home/commands.ts";

const { resolve } = createRequire(import.meta.url);
const PUBLIC = join(import.meta.dirname, "../public");
const base64 = (path) => readFileSync(path).toString("base64");
const scene = (name) => `url(data:image/webp;base64,${base64(join(import.meta.dirname, `scenes/${name}.webp`))})`;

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
  .overview .author, .article p, .doc .author { display: none; }
  .doc .text { gap: 22px; }
  .doc p { order: -1; font: 500 30px Geist; letter-spacing: -0.015em; color: #b5b4ac; }
  .author img { width: 56px; height: 56px; border-radius: 50%; }
  /* The author's page has a scene and a large photo. */
  .profile { background: ${scene("road")}; }
  .profile canvas { display: none; }
  .profile .text { width: 560px; gap: 20px; }
  .profile .author { order: -1; margin-bottom: 10px; font-size: 0; }
  .profile .author img { width: 112px; height: 112px; }
  .profile h1 { line-height: 1.04; }
  .profile p { font: 400 32px/1.36 Geist; letter-spacing: -0.015em; color: #b5b4ac; }
  /* The page about Branchkit has the drawing of that page. */
  .about { background: ${scene("about")}; }
  .about :is(canvas, .author) { display: none; }
  .about .text { width: 440px; gap: 24px; }
  .about h1 { line-height: 1.04; }
  .about p { font: 400 30px/1.36 Geist; letter-spacing: -0.015em; color: #b5b4ac; }
  /* The homepage has its text in the center, above a scene. */
  .home { background: ${scene("floor")}; }
  .home :is(canvas, .author) { display: none; }
  .home .brand { left: 0; right: 0; top: 38px; justify-content: center; font-size: 28px; }
  .home .brand svg { width: 38px; height: 38px; }
  .home .text { left: 0; top: 98px; width: 100%; height: auto; gap: 16px; text-align: center; }
  .home h1 { line-height: 1.06; white-space: pre-line; }
  .home p { font: 400 27px/1.36 Geist; letter-spacing: -0.015em; color: #b5b4ac; }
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

/** Runs in the page. Makes the title smaller until it fits, and says whether it did. An article has no description. */
async function setText({ look = "article", title, description = "" }) {
  document.body.className = look;
  document.querySelector("p").textContent = description;
  const heading = document.querySelector("h1");

  // A line doesn't end on a small word.
  heading.textContent = title.replaceAll(/\b(a|an|the|for|to|of|by|in|on|van|den) /gi, "$1\u00A0");
  await document.fonts.ready;

  for (let size = { article: 68, overview: 108, profile: 64, home: 64, about: 64, doc: 76 }[look]; size >= 44; size -= 2) {
    heading.style.fontSize = `${size}px`;

    if (heading.offsetHeight <= 300 && heading.scrollWidth <= heading.clientWidth) {
      return true;
    }
  }

  return false;
}

/** The image keeps the text it was made for in a chunk, right before its last chunk, which is 12 bytes. */
function textChunk({ title, description }) {
  const text = description ? `${title}\n${description}` : title;
  const body = Buffer.from(`iTXtTitle\0\0\0\0\0${text}`);
  const chunk = Buffer.alloc(body.length + 8);

  chunk.writeUInt32BE(body.length - 4);
  body.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(body), body.length + 4);

  return chunk;
}

/** The heading of a page of the docs, with the quotes that the website has. */
const headingOf = (page) =>
  curly(
    readFileSync(join(import.meta.dirname, "../../../docs", sourceOf(page)), "utf-8")
      .split("\n", 1)[0]
      .slice("# ".length)
  );

const images = [
  { name: "home", look: "home", title: HERO.title.join("\n"), description: HERO.sentence },
  { name: "blog", look: "overview", ...BLOG },
  { name: "author", look: "profile", title: AUTHOR.name, description: AUTHOR.role },
  { name: "about", look: "about", title: ABOUT.title, description: ABOUT.what },
  ...ALL.map(({ slug, title }) => ({ name: slug, title })),
  ...ALL_PAGES.map((page) => ({ name: imageName(page), look: "doc", title: headingOf(page), description: "Docs" })),
];

const fileOf = (name) => (name === "home" ? "og.png" : `og/${name}.png`);
const pathOf = (name) => join(PUBLIC, fileOf(name));

if (process.argv.includes("--check")) {
  for (const { name, ...text } of images) {
    let image;

    try {
      image = readFileSync(pathOf(name));
    } catch {
      throw new Error(`public/${fileOf(name)}, an image for link previews, is missing. Run \`pnpm article-images\` and commit it.`);
    }

    if (!image.includes(textChunk(text))) {
      throw new Error(`public/${fileOf(name)} has another text than its page. Run \`pnpm article-images\` and commit the new image.`);
    }
  }

  console.log(
    "The homepage, the overview, the author, the page about Branchkit, every article and every page of the docs have an image with their text for link previews"
  );
} else {
  const names = process.argv.slice(2);
  const unknown = names.find((name) => !images.some((image) => image.name === name));

  if (unknown) {
    throw new Error(`There is no page ${unknown}. Choose from: ${images.map(({ name }) => name).join(", ")}`);
  }

  // Chrome's software renderer gives the same picture on every computer.
  const browser = await chromium.launch({ channel: "chrome", args: ["--use-angle=swiftshader"] });

  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });

    await page.setContent(PAGE);
    await page.evaluate(drawPixels);
    mkdirSync(join(PUBLIC, "og"), { recursive: true });

    for (const { name, ...text } of images.filter((image) => !names.length || names.includes(image.name))) {
      if (!(await page.evaluate(setText, text))) {
        throw new Error(`The title of ${name} is too long for its image: ${text.title}`);
      }

      const image = await page.screenshot();

      writeFileSync(pathOf(name), Buffer.concat([image.subarray(0, -12), textChunk(text), image.subarray(-12)]));
      console.log(`Made public/${fileOf(name)}`);
    }
  } finally {
    await browser.close();
  }
}

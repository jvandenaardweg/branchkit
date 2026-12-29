// Makes the images that link previews show: public/og.png for the homepage, from its text in src/home/commands.ts, and in
// public/og one for each article, <slug>.png, for the overview, blog.png, and for the author's page, author.png, from their
// texts in src/blog/articles.ts, for the page about Branchkit, about.png, from src/about/about.ts, and for each page of the
// docs, docs-<name>.png, from the heading of its file in /docs and its command in COMMANDS below. Run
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
import { squaresOf } from "../src/blog/squares.ts";
import { ALL_PAGES, curly, fileOf as sourceOf, imageName } from "../src/docs/pages.ts";
import { HERO } from "../src/home/commands.ts";

const { resolve } = createRequire(import.meta.url);
const PUBLIC = join(import.meta.dirname, "../public");
const base64 = (path) => readFileSync(path).toString("base64");
const scene = (name) => `url(data:image/webp;base64,${base64(join(import.meta.dirname, `scenes/${name}.webp`))})`;

/** On the image of a page of the docs, below its title: the command that the page is about. */
const COMMANDS = {
  docs: "branchkit new",
  "docs-ai-agents": "branchkit skill install",
  "docs-install": "curl -fsSL https://branchkit.dev/install.sh | sh",
  "docs-env-files": "branchkit run -- npm run dev",
  "docs-prisma-and-drizzle": "branchkit run -- npx prisma migrate dev",
  "docs-settings": "branchkit init",
  "docs-switch-branches": "branchkit new",
  "docs-find-branches": "branchkit ls",
  "docs-checkpoints": "branchkit checkpoint save before-rename",
  "docs-compare-databases": "branchkit diff",
  "docs-merge": "branchkit merge",
  "docs-promote": "branchkit promote",
  "docs-shared-ids": "branchkit config set shared-ids on",
  "docs-clean-up": "branchkit prune",
  "docs-commands": "branchkit help",
  "docs-json-output": "branchkit ls --json",
  "docs-how-it-works": "branchkit new",
};

const font = (name, path) => `@font-face { font-family: ${name}; src: url(data:font/woff2;base64,${base64(path)}); font-weight: 100 900; }`;

/** The bottom left corner stays empty: X puts the title of the page there. On a phone that is from about 505 down. */
const STYLE = `
  ${font("Host", resolve("@fontsource-variable/host-grotesk/files/host-grotesk-latin-wght-normal.woff2"))}
  ${font("Geist", resolve("@fontsource-variable/geist/files/geist-latin-wght-normal.woff2"))}
  ${font("Mono", join(import.meta.dirname, "fonts/GeistMono-Variable.woff2"))}
  * { box-sizing: border-box; margin: 0; }
  body { position: relative; width: 1200px; height: 630px; overflow: hidden; background: #0f0f0e; color: #f1f0ea; font-family: Geist; }
  canvas { position: absolute; inset: 0; }
  .brand { position: absolute; left: 64px; top: 52px; display: flex; align-items: center; gap: 14px; font: 500 32px/1 Geist; letter-spacing: -0.02em; }
  .text { position: absolute; left: 64px; top: 118px; width: 720px; height: 424px; display: flex; flex-direction: column; justify-content: center; gap: 34px; }
  h1 { font: 500 68px/1.1 Host; letter-spacing: -0.035em; text-wrap: balance; }
  .author { display: flex; align-items: center; gap: 16px; font: 500 30px Geist; letter-spacing: -0.015em; }
  .author img { width: 56px; height: 56px; border-radius: 50%; }
  :is(.article, .doc) .text { width: 800px; height: 386px; gap: 28px; }
  .article .author { font-size: 32px; }
  .article .author img { width: 60px; height: 60px; }
  .overview .text { width: 690px; gap: 24px; }
  .overview h1 { line-height: 1; letter-spacing: -0.04em; }
  .overview p { font: 400 32px/1.36 Geist; letter-spacing: -0.015em; color: #b5b4ac; text-wrap: balance; }
  .overview .author, .article p, .doc .author, code:empty { display: none; }
  .doc p { order: -1; font: 500 34px Geist; letter-spacing: -0.015em; color: #b5b4ac; }
  code { align-self: start; font: 500 34px/1.3 Mono; letter-spacing: -0.02em; white-space: nowrap; color: #b5b4ac; }
  code::before { content: "$ "; color: #6d6d67; }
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
    <code></code>
    <div class="author"><img alt="" src="data:image/jpeg;base64,${base64(join(import.meta.dirname, "../src/blog/author.jpg"))}" />${AUTHOR.name}</div>
  </div>`;

/** Runs in the page. Where every line of text is, the logo and the author, so that no square comes close to them. */
function findTexts() {
  const range = document.createRange();

  return [...document.querySelectorAll("h1, p, code, .brand, .author")]
    .flatMap((part) => {
      range.selectNodeContents(part);

      return part.matches("h1, p, code") ? [...range.getClientRects()] : [part.getBoundingClientRect()];
    })
    .filter(({ width }) => width > 0)
    .map(({ left, top, right, bottom }) => ({ left, top, right, bottom }));
}

/** Runs in the page. */
function drawSquares(squares) {
  const context = document.querySelector("canvas").getContext("2d");

  context.clearRect(0, 0, 1200, 630);

  for (const { x, y, size, color, alpha } of squares) {
    context.globalAlpha = alpha;
    context.fillStyle = color;
    context.fillRect(x - size / 2, y - size / 2, size, size);
  }
}

/** Runs in the page. Makes the title smaller until it fits, and says whether it did. An article has no description. */
async function setText({ look = "article", title, description = "", command = "" }) {
  document.body.className = look;
  document.querySelector("p").textContent = description;
  const heading = document.querySelector("h1");
  const code = document.querySelector("code");

  // A line doesn't end on a small word.
  heading.textContent = title.replaceAll(/\b(a|an|the|for|to|of|by|in|on|van|den) /gi, "$1\u00A0");
  code.textContent = command;
  await document.fonts.ready;

  // A long command gets smaller letters, to stay out of the squares.
  for (let size = 34; size > 24 && code.offsetWidth > 780; size -= 1) {
    code.style.fontSize = `${size}px`;
  }

  const largest = { article: 80, overview: 108, profile: 64, home: 64, about: 64, doc: 84 }[look];
  const sizesTo = (smallest) => Array.from({ length: (largest - smallest) / 2 + 1 }, (_, i) => largest - i * 2);

  const fits = (size, height) => {
    heading.style.fontSize = `${size}px`;

    return heading.offsetHeight <= height && heading.scrollWidth <= heading.clientWidth;
  };

  if (look === "doc") {
    // Two lines where it can, with letters that are still large.
    return sizesTo(72).some((size) => fits(size, size * 2.3)) || sizesTo(44).some((size) => fits(size, 256));
  }

  return sizesTo(44).some((size) => fits(size, 300));
}

/** The image keeps the text it was made for in a chunk, right before its last chunk, which is 12 bytes. */
function textChunk({ title, description, command }) {
  const text = [title, description, command].filter(Boolean).join("\n");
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
  ...ALL_PAGES.map((page) => {
    const name = imageName(page);

    if (!COMMANDS[name]) {
      throw new Error(`${name} has no command in COMMANDS, for its image.`);
    }

    return { name, look: "doc", title: headingOf(page), description: "Docs", command: COMMANDS[name] };
  }),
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
    mkdirSync(join(PUBLIC, "og"), { recursive: true });

    for (const { name, ...text } of images.filter((image) => !names.length || names.includes(image.name))) {
      // A new page for each: Chrome can leave a bit of the text of the last image behind.
      const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });

      await page.setContent(PAGE);

      if (!(await page.evaluate(setText, text))) {
        throw new Error(`The title of ${name} is too long for its image: ${text.title}`);
      }

      // The same corner of squares as at the top of an article. Every image has its own.
      const texts = await page.evaluate(findTexts);

      await page.evaluate(drawSquares, squaresOf({ slug: name, pile: "image", width: 1200, height: 630, texts }));

      const image = await page.screenshot();

      await page.close();

      writeFileSync(pathOf(name), Buffer.concat([image.subarray(0, -12), textChunk(text), image.subarray(-12)]));
      console.log(`Made public/${fileOf(name)}`);
    }
  } finally {
    await browser.close();
  }
}

// Fails the build when public/index.md, the homepage for agents, no longer says what the homepage says,
// when it misses an article, a page of the docs or the page about Branchkit, or when the build didn't write the sitemap, the feed or the markdown version of a page.
import { existsSync, readFileSync } from "node:fs";

import { ABOUT } from "../src/about/about.ts";
import { ALL, articlePath, AUTHOR, AUTHOR_PATH, FEED_PATH } from "../src/blog/articles.ts";
import { ALL_PAGES, fileOf } from "../src/docs/pages.ts";
import { INSTALL, SITE } from "../src/home/commands.ts";

const root = new URL("../", import.meta.url);
const built = (path) => readFileSync(new URL(`.cloudflare/output/v1/workers/default/assets/${path}`, root), "utf-8");

const page = built("index.html")
  .split("<")
  .map((part) => part.slice(part.indexOf(">") + 1))
  .join("")
  .replaceAll(/\s/g, " ");

const markdown = readFileSync(new URL("public/index.md", root), "utf-8").replaceAll("`", "");

const facts = [/Apache-[\d.]+/].map((fact) => {
  const [found] = page.match(fact) ?? [];

  if (!found) {
    throw new Error(`The homepage no longer has ${fact}. Update scripts/check-markdown.mjs.`);
  }

  return found;
});

const missing = [INSTALL, ...facts].filter((text) => !markdown.includes(text));

if (missing.length > 0) {
  throw new Error(`public/index.md differs from the homepage. It should say:\n${missing.join("\n")}`);
}

// A page that moved or is gone.
for (const [, path] of markdown.matchAll(/\(https:\/\/branchkit\.dev\/([^)]+\.md)\)/g)) {
  if (!existsSync(new URL(`.cloudflare/output/v1/workers/default/assets/${path}`, root))) {
    throw new Error(`public/index.md links to ${SITE}/${path}, which the build doesn't write`);
  }
}

const sitemap = built("sitemap.xml");
const feed = built(FEED_PATH.slice(1));
const articles = ALL.map(({ slug, title }) => ({ path: articlePath(slug), heading: `# ${title}` }));

const docs = ALL_PAGES.map((doc) => ({
  path: doc.path,
  heading: readFileSync(new URL(`../../docs/${fileOf(doc)}`, root), "utf-8").split("\n", 1)[0],
}));

const others = [
  { path: ABOUT.path, heading: `# ${ABOUT.title}` },
  { path: AUTHOR_PATH, heading: `# ${AUTHOR.name}` },
];

for (const { path, heading } of [...articles, ...docs, ...others]) {
  const url = SITE + path;

  if (!built(`${path.slice(1)}.md`).startsWith(`${heading}\n`)) {
    throw new Error(`The build should write ${path}.md. Does it have a route?`);
  }

  if (path !== AUTHOR_PATH && !markdown.includes(`(${url}.md)`)) {
    throw new Error(`public/index.md should link to ${url}.md`);
  }

  // It has the addresses of the pictures too.
  for (const [, picture] of built(`${path.slice(1)}.md`).matchAll(/!\[[^\]]*\]\((\S+)/g)) {
    if (!existsSync(new URL(`.cloudflare/output/v1/workers/default/assets${picture.replace(SITE, "")}`, root))) {
      throw new Error(`${path}.md has the picture ${picture}, which the build should write`);
    }
  }

  if (!sitemap.includes(`<loc>${url}</loc>`)) {
    throw new Error(`The build should write sitemap.xml with ${url}`);
  }
}

for (const { path } of articles) {
  if (!feed.includes(`<link>${SITE}${path}</link>`)) {
    throw new Error(`The build should write ${FEED_PATH} with ${SITE}${path}`);
  }
}

console.log(
  "public/index.md matches the homepage, and the sitemap has every article, the author, the page about Branchkit and every page of the docs, which are there in markdown too"
);

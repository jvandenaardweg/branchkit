// Fails the build when public/index.md, the homepage for agents, no longer says what the homepage says,
// when it misses an article, or when the build didn't write the sitemap, the feed or the markdown version of a page of the blog.
import { readFileSync } from "node:fs";

import { ALL, articlePath, AUTHOR, AUTHOR_PATH, FEED_PATH } from "../src/blog/articles.ts";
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

const sitemap = built("sitemap.xml");
const feed = built(FEED_PATH.slice(1));
const articles = ALL.map(({ slug, title }) => ({ path: articlePath(slug), title }));

for (const { path, title } of [...articles, { path: AUTHOR_PATH, title: AUTHOR.name }]) {
  const url = SITE + path;

  if (!built(`${path.slice(1)}.md`).startsWith(`# ${title}\n`)) {
    throw new Error(`The build should write ${path}.md. Does it have a route?`);
  }

  if (path !== AUTHOR_PATH && !markdown.includes(`${url}.md`)) {
    throw new Error(`public/index.md should link to ${url}.md`);
  }

  if (path !== AUTHOR_PATH && !feed.includes(`<link>${url}</link>`)) {
    throw new Error(`The build should write ${FEED_PATH} with ${url}`);
  }

  if (!sitemap.includes(`<loc>${url}</loc>`)) {
    throw new Error(`The build should write sitemap.xml with ${url}`);
  }
}

console.log("public/index.md matches the homepage, and the sitemap has every article and the author, which are there in markdown too");

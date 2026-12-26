// Fails the build when public/index.md, the homepage for agents, no longer says what the homepage says,
// when it or public/sitemap.xml misses an article, or when the build didn't write the markdown version of one.
import { readFileSync } from "node:fs";

import { ARTICLES } from "../src/blog/articles.ts";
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

const sitemap = readFileSync(new URL("public/sitemap.xml", root), "utf-8").replaceAll(/\s/g, "");
for (const { slug, title, updated } of Object.values(ARTICLES)) {
  const url = `${SITE}/blog/${slug}`;
  if (!built(`blog/${slug}.md`).startsWith(`# ${title}\n`)) {
    throw new Error(`The build should write blog/${slug}.md. Does it have a route?`);
  }
  if (!markdown.includes(`${url}.md`)) {
    throw new Error(`public/index.md should link to ${url}.md`);
  }
  if (!sitemap.includes(`<loc>${url}</loc><lastmod>${updated}</lastmod>`)) {
    throw new Error(`public/sitemap.xml should have ${url} with ${updated} as its lastmod`);
  }
}
console.log("public/index.md matches the homepage, and the sitemap has every article, which is there in markdown too");

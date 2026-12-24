// Fails the build when public/index.md, the homepage for agents, no longer says what the homepage says,
// or when it or public/sitemap.xml misses a guide.
import { readFileSync } from "node:fs";

import { GUIDES } from "../src/guides/guides.ts";
import { INSTALL, SITE } from "../src/home/commands.ts";

const root = new URL("../", import.meta.url);
const page = readFileSync(new URL(".cloudflare/output/v1/workers/default/assets/index.html", root), "utf-8")
  .replaceAll(/<[^>]+>/g, "")
  .replaceAll(/\s/g, " ");
const markdown = readFileSync(new URL("public/index.md", root), "utf-8").replaceAll("PostgreSQL", "Postgres").replaceAll("`", "");

const facts = [/Node \d+ or newer/, /Postgres \d+ or newer/, /Apache-[\d.]+/].map((fact) => {
  const [found] = page.replaceAll("PostgreSQL", "Postgres").match(fact) ?? [];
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
for (const { slug, updated } of Object.values(GUIDES)) {
  const url = `${SITE}/guides/${slug}`;
  if (!markdown.includes(url)) {
    throw new Error(`public/index.md should link to ${url}`);
  }
  if (!sitemap.includes(`<loc>${url}</loc><lastmod>${updated}</lastmod>`)) {
    throw new Error(`public/sitemap.xml should have ${url} with ${updated} as its lastmod`);
  }
}
console.log("public/index.md matches the homepage, and the sitemap has every guide");

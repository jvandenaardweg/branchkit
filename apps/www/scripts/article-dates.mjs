// Fails when an article changed and its `updated` in src/blog/articles.ts didn't, because the page, the sitemap and search
// engines would then show an old date. Compares the files as they are now with the last commit this branch shares with main,
// or with the commit you name: `pnpm article-dates [commit]`. A drawing in figures.tsx is not a part of the text, so set the
// date yourself when you change one.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { ALL } from "../src/blog/articles.ts";

const BLOG = join(import.meta.dirname, "../src/blog");
const git = (...args) => execFileSync("git", args, { cwd: BLOG, encoding: "utf-8" });
const base = process.argv[2] ?? git("merge-base", "origin/main", "HEAD").trim();
const before = (file) => git("show", `${base}:./${file}`);

/** The articles as they were. Node can only import them from a file. */
async function articlesBefore() {
  const folder = mkdtempSync(join(tmpdir(), "articles-"));
  try {
    const file = join(folder, "articles.mts");
    writeFileSync(file, before("articles.ts"));
    return (await import(pathToFileURL(file).href)).ALL;
  } finally {
    rmSync(folder, { recursive: true });
  }
}

/** What a reader sees of it. A comment or another line break is not a change. */
const words = ({ title, description }, text) =>
  [title, description, text.replaceAll(/\{\/\*.*?\*\/\}/gs, "")].join(" ").replaceAll(/\s+/g, " ").trim();

const old = new Map((await articlesBefore()).map((article) => [article.slug, article]));
const missed = ALL.filter((article) => {
  const was = old.get(article.slug);
  if (!was || Date.parse(article.updated) > Date.parse(was.updated)) {
    return false;
  }
  const file = `${article.slug}.mdx`;
  return words(article, readFileSync(join(BLOG, file), "utf-8")) !== words(was, before(file));
});

if (missed.length > 0) {
  const now = `${new Date().toISOString().slice(0, 19)}+00:00`;
  throw new Error(
    [
      "The text of an article changed, but its date didn't. In apps/www/src/blog/articles.ts, change `updated` of:",
      ...missed.map(({ slug, updated }) => `- ${slug}, which still has ${updated}`),
      `For example to the time it is now: updated: "${now}"`,
    ].join("\n")
  );
}
console.log("Every article that changed has a new date");

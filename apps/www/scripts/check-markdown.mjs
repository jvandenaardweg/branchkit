// Fails the build when public/index.md, the homepage for agents, no longer says what the homepage says.
import { readFileSync } from "node:fs";

import { INSTALL, SKILL_INSTALL } from "../src/home/commands.ts";

const root = new URL("../", import.meta.url);
const page = readFileSync(new URL(".cloudflare/output/v1/workers/default/assets/index.html", root), "utf-8")
  .replaceAll(/<[^>]+>/g, "")
  .replaceAll(/\s/g, " ");
const markdown = readFileSync(new URL("public/index.md", root), "utf-8").replaceAll("PostgreSQL", "Postgres").replaceAll("`", "");

const facts = [
  /Node \d+ or newer/,
  /Postgres \d+ or newer/,
  /[\d.]+ s for \d+ MB/,
  /Apple M\d+ \w+ with Postgre\w+ \d+/,
  /AGPL-[\d.]+/,
].map((fact) => {
  const [found] = page.replaceAll("PostgreSQL", "Postgres").match(fact) ?? [];
  if (!found) {
    throw new Error(`The homepage no longer has ${fact}. Update scripts/check-markdown.mjs.`);
  }
  return found;
});

const missing = [INSTALL, SKILL_INSTALL, ...facts].filter((text) => !markdown.includes(text));
if (missing.length > 0) {
  throw new Error(`public/index.md differs from the homepage. It should say:\n${missing.join("\n")}`);
}
console.log("public/index.md matches the homepage");

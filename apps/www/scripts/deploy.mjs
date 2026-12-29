// Puts the build live, and tells search engines which pages have another text than before, through IndexNow
// (https://www.indexnow.org). Cloudflare's Crawler Hints can't do that for us: it says nothing about a page that a Worker answers.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { SITE } from "../src/home/commands.ts";

// Not a secret: search engines read it from public/<key>.txt, to see that we own the site.
const KEY = "19f1cbd318ba181d7ffbc4e1d0b45e27";
const assets = new URL("../.cloudflare/output/v1/workers/default/assets/", import.meta.url);
const built = (path) => readFileSync(new URL(path, assets), "utf-8");

/** What a visitor reads, and the title and description. The rest of the HTML has file names that change with every build. */
function textOf(html) {
  const description = html.match(/<meta name="description" content="([^"]*)"/)?.[1];
  const pieces = [...html.matchAll(/<(script|style)\b.*?<\/\1>|<[^>]*>|(?<text>[^<]+)/gs)].map(({ groups }) => groups.text ?? " ");

  return `${description} ${pieces.join("").replaceAll(/\s+/g, " ").trim()}`;
}

async function live(url) {
  const response = await fetch(url, { headers: { "user-agent": "branchkit-test" }, signal: AbortSignal.timeout(10_000) });

  // A page that isn't there yet is new. Any other error says nothing about the page.
  if (!response.ok && response.status !== 404) {
    throw new Error(`${url} answered ${response.status}`);
  }

  return response.ok ? response.text() : "";
}

async function changedPages() {
  const urls = [...built("sitemap.xml").matchAll(/<loc>(.*?)<\/loc>/g)].map(([, url]) => url);
  const changed = [];

  for (const url of urls) {
    const path = new URL(url).pathname.slice(1);

    if (textOf(built(path ? `${path}.html` : "index.html")) !== textOf(await live(url))) {
      changed.push(url);
    }
  }

  return changed;
}

async function submit(urlList) {
  const response = await fetch("https://api.indexnow.org/indexnow", {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ host: new URL(SITE).host, key: KEY, urlList }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    throw new Error(`IndexNow answered ${response.status}: ${await response.text()}`);
  }

  console.log(`IndexNow answered ${response.status} for:\n${urlList.join("\n")}`);
}

/** Search engines find a change by themselves too, only later. So a problem here is no reason to fail a deploy. */
async function attempt(what) {
  try {
    return await what();
  } catch (error) {
    console.warn(`Search engines were not told about this deploy: ${error.message}`);

    return [];
  }
}

const dryRun = process.argv.includes("--dry-run");

// The key file has to be live before the first time we send something, and an old page is gone after the deploy.
const changed = await attempt(changedPages);

if (dryRun) {
  console.log(changed.length > 0 ? `Would tell IndexNow about:\n${changed.join("\n")}` : "No page has another text.");
  process.exit();
}

const { status } = spawnSync("cf", ["deploy", "--prebuilt"], { stdio: "inherit" });

if (status !== 0) {
  process.exit(status ?? 1);
}

if (changed.length > 0) {
  await attempt(() => submit(changed));
}

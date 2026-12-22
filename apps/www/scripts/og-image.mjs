// Make the image that link previews show, og.png: a picture of the built page's own header. Part of
// `pnpm build`, so the image always matches the page. Needs Google Chrome, which GitHub's runners have.
import { existsSync } from "node:fs";
import { join } from "node:path";

import { chromium } from "playwright-core";

const ASSETS = join(import.meta.dirname, "../.cloudflare/output/v1/workers/default/assets");
const SITE = "https://branchkit.dev";

/** Leaves out what only makes sense on the page, and makes the text large enough for a small preview. */
const STYLE = `
  .top .gh, .top .btn, .duo, .agent-line, .motion { display: none !important; }
  .top { height: 88px !important; padding: 0 40px !important; }
  .brand { gap: 14px !important; font-size: 26px !important; }
  .brand svg { width: 34px !important; height: 34px !important; }
  .hero { height: 542px !important; min-height: 0 !important; padding: 0 !important; border: 0 !important; }
  .hero-in { padding-top: 36px !important; }
  h1 { font-size: 66px !important; }
  .lede { max-width: 34em !important; font-size: 25px !important; }
`;

// Chrome's software renderer gives the same picture on a Mac and on a server without a graphics card.
const browser = await chromium.launch({ channel: "chrome", args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // Serve the build under the site's own address. Nothing comes from the network.
  await page.route("**/*", (route) => {
    const { origin, pathname } = new URL(route.request().url());
    const path = join(ASSETS, pathname === "/" ? "index.html" : pathname);
    return origin === SITE && existsSync(path) ? route.fulfill({ path }) : route.fulfill({ status: 404 });
  });
  await page.goto(SITE);
  await page.addStyleTag({ content: STYLE });
  await page.evaluate(() => document.fonts.ready.then(() => null));
  await page.waitForTimeout(1500);

  if (errors.length) {
    throw new Error(`The page has errors, so og.png was not made: ${errors.join(" ")}`);
  }
  await page.screenshot({ path: join(ASSETS, "og.png") });
  console.log("Made og.png from the page");
} finally {
  await browser.close();
}

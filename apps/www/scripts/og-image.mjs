// Make the image that link previews show, og.png: a picture of the top of the built page. Run
// `pnpm og-image` after changing that, and commit the new image. Needs Google Chrome.
import { existsSync } from "node:fs";
import { join } from "node:path";

import { chromium } from "playwright-core";

import { SITE } from "../src/home/commands.ts";

const ASSETS = join(import.meta.dirname, "../.cloudflare/output/v1/workers/default/assets");

/** Leaves out what only makes sense on the page, makes the text large enough for a small preview, and ends the picture under the dev database. */
const STYLE = `
  .top > :not(.brand), .duo, .agent-line, .lede > span + span { display: none !important; }
  .top { position: absolute !important; inset: 0 0 auto; height: 88px !important; padding: 0 40px !important; background: none !important; }
  .brand { gap: 14px !important; font-size: 26px !important; }
  .brand svg { width: 34px !important; height: 34px !important; }
  .hero-in { padding: 82px 0 44px !important; }
  h1 { font-size: 64px !important; }
  .lede { margin-top: 16px !important; max-width: none !important; font-size: 25px !important; }
  .body > .panel .wide { --text: 19px !important; width: 88%; margin: 0 auto; overflow: visible; clip-path: inset(0 -6.8%); }
  .wide > .dash { clip-path: inset(0 0 90px); }   /* no loose dash under the name at the bottom */
`;

// Chrome's software renderer gives the same picture on every computer.
const browser = await chromium.launch({ channel: "chrome", args: ["--use-angle=swiftshader"] });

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

  await page.screenshot({ path: join(import.meta.dirname, "../public/og.png") });
  console.log("Made public/og.png from the page");
} finally {
  await browser.close();
}

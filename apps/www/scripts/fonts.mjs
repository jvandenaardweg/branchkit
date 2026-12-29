// Makes the three fonts in src/assets/fonts from the full ones, with only the characters the website uses.
// Run `pnpm fonts` after changing CHARACTERS or a weight, and commit the new fonts. With --check, the build
// fails when a page has a character that isn't in the list: that one would show in another font.
import { globSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import subsetFont from "subset-font";

const ASCII = Array.from({ length: 95 }, (_, i) => String.fromCodePoint(32 + i)).join("");
/** None of the fonts has the last ones, from ✓. They are here because the pages use them: they always show in a font of the visitor's own. */
const CHARACTERS = `${ASCII}\u00A0·×–—‘’“”•…←↑→↓─│└├▲▼○●✓❯◆✗⚠🔒`;

const { resolve } = createRequire(import.meta.url);

const FONTS = [
  // The first two are inside the stylesheet, and so inside every page: each kilobyte counts.
  { name: "HostGrotesk", source: resolve("@fontsource-variable/host-grotesk/files/host-grotesk-latin-wght-normal.woff2") },
  // Only the weights that text, buttons and the name in the top bar are in. All of them would be half as large again.
  {
    name: "Geist",
    source: resolve("@fontsource-variable/geist/files/geist-latin-wght-normal.woff2"),
    variationAxes: { wght: { min: 400, max: 550 } },
  },
  // Only the regular weight, the one that commands and pictures are in. The license of the full font is the one in src/assets/fonts.
  { name: "GeistMono", source: join(import.meta.dirname, "fonts/GeistMono-Variable.woff2"), variationAxes: { wght: 400 } },
];

if (process.argv.includes("--check")) {
  const built = join(import.meta.dirname, "../.cloudflare/output/v1/workers/default/assets");

  for (const page of globSync("**/*.html", { cwd: built })) {
    const missing = new Set([...readFileSync(join(built, page), "utf-8")].filter((c) => c > "~" && !CHARACTERS.includes(c)));

    if (missing.size > 0) {
      throw new Error(
        `${page} has characters that the fonts don't: ${[...missing].join(" ")}. Add them to scripts/fonts.mjs and run \`pnpm fonts\`.`
      );
    }
  }

  console.log("The fonts have every character on the pages");
} else {
  for (const { name, source, variationAxes } of FONTS) {
    const font = await subsetFont(readFileSync(source), CHARACTERS, { targetFormat: "woff2", variationAxes });

    writeFileSync(join(import.meta.dirname, `../src/assets/fonts/${name}.woff2`), font);
    console.log(`Made ${name}.woff2, ${(font.length / 1000).toFixed(1)} KB`);
  }
}

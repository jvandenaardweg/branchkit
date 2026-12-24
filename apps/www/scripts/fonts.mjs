// Makes the two fonts in src/assets/fonts from the full ones, with only the characters the website uses.
// Run `pnpm fonts` after changing CHARACTERS or a weight, and commit the new fonts. With --check, the build
// fails when a page or its script has a character that isn't in the list: that one would show in another font.
import { globSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import subsetFont from "subset-font";

const ASCII = Array.from({ length: 95 }, (_, i) => String.fromCodePoint(32 + i)).join("");
/** Neither font has the last two. They are here because the pages use them: they always show in a font of the visitor's own. */
const CHARACTERS = `${ASCII}\u00A0·×–—‘’“”•…←↑→↓✓❯`;

const HOST_GROTESK = "@fontsource-variable/host-grotesk/files/host-grotesk-latin-wght-normal.woff2";
const FONTS = [
  // Every weight. This one is inside the stylesheet, and so inside every page: each kilobyte counts.
  { name: "HostGrotesk", source: createRequire(import.meta.url).resolve(HOST_GROTESK) },
  // Only the regular weight, the one that commands and pictures are in. The license of the full font is the one in src/assets/fonts.
  { name: "GeistMono", source: join(import.meta.dirname, "fonts/GeistMono-Variable.woff2"), variationAxes: { wght: 400 } },
];

if (process.argv.includes("--check")) {
  const built = join(import.meta.dirname, "../.cloudflare/output/v1/workers/default/assets");
  for (const file of globSync("**/*.{html,js}", { cwd: built })) {
    const missing = new Set([...readFileSync(join(built, file), "utf-8")].filter((c) => c > "~" && !CHARACTERS.includes(c)));
    if (missing.size > 0) {
      throw new Error(
        `${file} has characters that the fonts don't: ${[...missing].join(" ")}. Add them to scripts/fonts.mjs and run \`pnpm fonts\`.`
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

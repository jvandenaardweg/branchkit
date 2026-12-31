import { readFileSync } from "node:fs";
import { join } from "node:path";

import { ERROR_CODES } from "@branchkit/core/errors";
import { build } from "esbuild";
import { expect, it } from "vitest";

const root = join(import.meta.dirname, "..", "..", "..");

it("has every code in docs/json-output.md, and no other", () => {
  const page = readFileSync(join(root, "docs", "json-output.md"), "utf8");
  const [, section] = /\n## Error codes\n(.*)/s.exec(page) as RegExpExecArray;

  const documented = [...section.matchAll(/^\| (`[^|]+) \|/gm)].flatMap(([, codes]) =>
    [...codes.matchAll(/`([^`]+)`/g)].map(([, code]) => code)
  );

  expect(documented.toSorted()).toEqual(ERROR_CODES.toSorted());
});

it("has no code that the CLI does not use", async () => {
  // As it is built, because that leaves out the functions that only the desktop app calls. Each file in it starts with its path.
  const { outputFiles } = await build({
    absWorkingDir: root,
    bundle: true,
    entryPoints: ["apps/cli/src/index.ts"],
    external: ["pg-native"],
    logLevel: "error",
    logOverride: { "empty-import-meta": "silent" },
    platform: "node",
    write: false,
  });

  const files = outputFiles[0].text.split(/^\s*\/\/ (?=(?:apps|node_modules|packages)\/)/m);
  const own = files.filter((file) => /^(?:apps|packages)\//.test(file) && !file.startsWith("packages/core/src/errors.ts"));
  const unused = ERROR_CODES.filter((code) => !own.some((text) => text.includes(`"${code}"`)));

  expect(unused).toEqual([]);
});

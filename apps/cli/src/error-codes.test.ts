import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { ERROR_CODES } from "@branchkit/core/errors";
import { expect, it } from "vitest";

const root = join(import.meta.dirname, "..", "..", "..");
/** What the program is made of, by file. */
const sources = new Map(
  ["packages/core/src", "packages/node/src", "apps/cli/src"].flatMap((folder) =>
    readdirSync(join(root, folder), { encoding: "utf8", recursive: true })
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && !/(?:^|\/)(?:e2e|testing)\//.test(file))
      .map((file) => join(folder, file))
      .map((file) => [relative(root, join(root, file)), readFileSync(join(root, file), "utf8")] as const)
  )
);

it("has every code in the README, and no other", () => {
  const readme = readFileSync(join(import.meta.dirname, "..", "README.md"), "utf8");
  const [, section] = /\n### Error codes\n(.*?)\n## /s.exec(readme) as RegExpExecArray;
  const documented = [...section.matchAll(/^\| (`[^|]+) \|/gm)].flatMap(([, codes]) =>
    [...codes.matchAll(/`([^`]+)`/g)].map(([, code]) => code)
  );
  expect(documented.toSorted()).toEqual(ERROR_CODES.toSorted());
});

it("has no code that nothing uses", () => {
  const rest = [...sources].filter(([file]) => file !== "packages/core/src/errors.ts").map(([, text]) => text);
  const unused = ERROR_CODES.filter((code) => !rest.some((text) => text.includes(`"${code}"`)));
  // For the errors of others, which `codeOf` gives.
  expect(unused).toEqual(["failed", "postgres-error"]);
});

it("gives what the CLI throws itself a code", () => {
  const withoutCode = [...sources].filter(([, text]) => /\bnew Error\(/.test(text)).map(([file]) => file);
  expect(withoutCode.toSorted()).toEqual([
    // Only a person sees these, in the view or in the questions of `init`.
    "apps/cli/src/agents.ts",
    "apps/cli/src/commands/init/screen.ts",
    "apps/cli/src/pg-tools.ts",
    "apps/cli/src/project-tree.ts",
    "apps/cli/src/view/view.ts",
    // The desktop app's: cancelled work, and what a project of it runs or sets up.
    "packages/core/src/data-diff.ts",
    "packages/core/src/env-injection.ts",
    // A merge gives what this says a code.
    "packages/core/src/migration-runner.ts",
    "packages/node/src/integration-config.ts",
    "packages/node/src/migration-factory.ts",
    "packages/node/src/pg-tool-runner.ts",
    // Why it makes a full copy instead.
    "packages/node/src/snapshot-sync.ts",
  ]);
});

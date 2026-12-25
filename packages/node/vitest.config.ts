import { EvenShards } from "@branchkit/core/testing/even-shards";
import { configDefaults, defineConfig } from "vitest/config";

import { skipGitStarter } from "../core/src/testing/fast-git";

skipGitStarter();

export default defineConfig({
  test: {
    // More at once are no faster, and each file has a Postgres server of its own. GitHub's runners have fewer cores.
    maxWorkers: process.env.CI ? undefined : 6,
    globals: true,
    environment: "node",
    exclude: [...configDefaults.exclude],
    sequence: { sequencer: EvenShards },
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: [
        "src/**/*.test.ts",
        // Test-only infrastructure (platform-override helper), not shipped code.
        "src/testing/**",
        // Types, and a file name that only the desktop app uses.
        "src/cli-projects.ts",
      ],
      // No html report in CI — nothing uploads it; the text summary + thresholds are what CI consumes.
      reporter: process.env.CI ? ["text"] : ["text", "html"],
      // Every line and branch: code that no test can reach is better written without it.
      thresholds: { 100: true },
    },
  },
});

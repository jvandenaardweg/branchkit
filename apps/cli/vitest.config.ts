import { EvenShards } from "@branchkit/core/testing/even-shards";
import { defineConfig } from "vitest/config";

import { skipGitStarter } from "../../packages/core/src/testing/fast-git";

skipGitStarter();

export default defineConfig({
  test: {
    // More at once are no faster, and each file has a Postgres server of its own. GitHub's runners have fewer cores.
    maxWorkers: process.env.CI ? undefined : 6,
    environment: "node",
    globals: true,
    // Against a one-file build (src/testing/one-file.ts) every command is a process of its own.
    testTimeout: process.env.BRANCHKIT_BIN ? 60_000 : 5000,
    sequence: { sequencer: EvenShards },
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts", "src/testing/**"],
      reporter: process.env.CI ? ["text"] : ["text", "html"],
      // Every line and branch: code that no test can reach is better written without it.
      thresholds: { 100: true },
    },
  },
});

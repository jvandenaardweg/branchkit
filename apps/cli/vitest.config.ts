<<<<<<< HEAD
import { availableParallelism } from "node:os";

=======
import { EvenShards } from "@branchkit/core/testing/even-shards";
>>>>>>> origin/main
import { defineConfig } from "vitest/config";

import { skipGitStarter } from "../../packages/core/src/testing/fast-git";

skipGitStarter();

export default defineConfig({
  test: {
    // More at once are no faster, and each file has a Postgres server of its own. With fewer cores it is one less than those, as
    // Vitest does by itself.
    maxWorkers: Math.min(6, Math.max(1, availableParallelism() - 1)),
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

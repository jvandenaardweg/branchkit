import { EvenShards } from "@branchkit/core/testing/even-shards";
import { configDefaults, defineConfig } from "vitest/config";

import { skipGitStarter } from "../core/src/testing/fast-git";

skipGitStarter();

export default defineConfig({
  test: {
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

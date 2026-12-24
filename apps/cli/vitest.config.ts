import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    // Against a one-file build (src/testing/one-file.ts) every command is a process of its own.
    testTimeout: process.env.BRANCHKIT_BIN ? 60_000 : 5000,
  },
});

import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

// Main-process + CLI unit tests only (topology assembly, config store, action
// runner, CLI commands). The renderer is validated via a launch smoke-test, not vitest.
export default defineConfig({
  resolve: {
    alias: {
      "@shared": resolve(import.meta.dirname, "src/shared"),
    },
  },
  test: {
    globals: true,
    environment: "node",
    include: ["src/cli/**/*.test.ts", "src/main/**/*.test.ts", "src/shared/**/*.test.ts"],
  },
});

import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

// Main-process unit tests only (topology assembly, config store, action runner).
// The renderer is validated via a launch smoke-test, not vitest.
export default defineConfig({
  resolve: {
    alias: {
      "@shared": resolve(import.meta.dirname, "src/shared"),
    },
  },
  test: {
    globals: true,
    environment: "node",
    include: ["src/main/**/*.test.ts", "src/shared/**/*.test.ts"],
  },
});

import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    exclude: [...configDefaults.exclude],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: [
        "src/**/*.test.ts",
        // Test-only infrastructure (in-memory Postgres double), not shipped code.
        "src/testing/**",
        // Pure type/interface declarations — no runtime statements to cover.
        "src/pg-ports.ts",
      ],
      // No html report in CI — nothing uploads it; the text summary + thresholds are what CI consumes.
      reporter: process.env.CI ? ["text"] : ["text", "html"],
      // Every line and branch: code that no test can reach is better written without it.
      thresholds: { 100: true },
    },
  },
});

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
      // Ratcheted to just under the actuals (~99.3/97/98.9/99.3) so coverage can't
      // silently erode, while leaving ≥1pt of headroom for normal churn.
      thresholds: {
        statements: 98,
        branches: 96,
        functions: 97,
        lines: 98,
      },
    },
  },
});

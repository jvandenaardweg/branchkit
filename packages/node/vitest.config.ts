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
        // Test-only infrastructure (platform-override helper), not shipped code.
        "src/testing/**",
        // Types, and a file name that only the desktop app uses.
        "src/cli-projects.ts",
      ],
      // No html report in CI — nothing uploads it; the text summary + thresholds are what CI consumes.
      reporter: process.env.CI ? ["text"] : ["text", "html"],
      // Ratcheted to just under the actuals at extraction time (~99/98.3/96.5/98.9) so
      // coverage can't silently erode, while leaving ≥1pt of headroom for normal churn.
      thresholds: {
        statements: 97,
        branches: 96,
        functions: 95,
        lines: 97,
      },
    },
  },
});

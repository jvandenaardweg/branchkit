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
    include: ["src/cli/**/*.test.ts", "src/main/**/*.test.ts", "src/shared/**/*.test.ts", "src/renderer/src/lib/**/*.test.ts"],
    coverage: {
      provider: "v8",
      // Non-UI code only: main process, standalone CLI, and the shared IPC/domain
      // contract. The renderer is validated via the launch smoke-test, not vitest —
      // except its pure logic modules, opted into the gate file-by-file below.
      include: [
        "src/cli/**/*.ts",
        "src/main/**/*.ts",
        "src/shared/**/*.ts",
        "src/renderer/src/lib/relative-time.ts",
        "src/renderer/src/lib/setup-project-schema.ts",
      ],
      exclude: [
        "src/**/*.test.ts",
        // Docker-gated e2e infrastructure (harness + fixtures). Without Docker these
        // never execute, so counting them would sink the coverage gates; the suites
        // themselves are *.integration.test.ts and excluded via the glob above.
        "src/cli/e2e/**",
        // Electron/CLI entry points: importing them runs top-level lifecycle side
        // effects (app.whenReady, single-instance lock, process.on handlers, an
        // auto-run main() that calls process.exit). All extractable logic already
        // lives in — and is tested through — dedicated modules (app-url-policy,
        // login-item-model, args, commands, …).
        "src/main/index.ts",
        "src/cli/index.ts",
      ],
      // No html report in CI — nothing uploads it; the text summary + thresholds are what CI consumes.
      reporter: process.env.CI ? ["text"] : ["text", "html"],
      thresholds: {
        statements: 95,
        branches: 95,
        functions: 95,
        lines: 95,
      },
    },
  },
});

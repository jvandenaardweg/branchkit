import { resolve } from "node:path";

import { defineConfig } from "vitest/config";

import { skipGitStarter } from "../../packages/core/src/testing/fast-git";

skipGitStarter();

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
        "src/renderer/src/lib/hotkeys.ts",
        "src/renderer/src/lib/relative-time.ts",
        "src/renderer/src/lib/selection.ts",
        "src/renderer/src/lib/setup-project-schema.ts",
        "src/renderer/src/lib/sidebar-worktrees.ts",
        "src/renderer/src/lib/worktree-order.ts",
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
        // Import-time side effect (app.setPath before any userData-relative resolution)
        // with no extractable logic — same category as the entry points above.
        "src/main/user-data-override.ts",
      ],
      // No html report in CI — nothing uploads it; the text summary + thresholds are what CI consumes.
      reporter: process.env.CI ? ["text"] : ["text", "html"],
      // Ratcheted to just under the actuals (~99/97.5/98/99.5) so coverage can't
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

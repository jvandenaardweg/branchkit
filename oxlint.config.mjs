import { defineConfig } from "oxlint";
import core from "ultracite/oxlint/core";
import react from "ultracite/oxlint/react";

export default defineConfig({
  extends: [core, react],
  ignorePatterns: ["**/node_modules", "**/dist", "**/out", "**/.turbo", "**/coverage", "**/resources", "**/routeTree.gen.ts"],
  // The overrides below carry over the repo's Biome-era rule philosophy: correctness
  // rules stay on, opinionated style/complexity/a11y rules the codebase never followed
  // stay off (this app is a local-only Electron UI; see the old biome.json history).
  rules: {
    // ── eslint ─────────────────────────────────────────────────────────
    complexity: "off",
    "class-methods-use-this": "off",
    "func-style": "off",
    "max-classes-per-file": "off",
    "no-await-in-loop": "off",
    "no-bitwise": "off",
    // `x != null` (null-or-undefined check) is an established idiom here.
    eqeqeq: ["error", "always", { null: "ignore" }],
    "no-eq-null": "off",
    "no-empty-function": "off",
    "no-inline-comments": "off",
    "no-nested-ternary": "off",
    "no-plusplus": "off",
    "no-promise-executor-return": "off",
    "no-use-before-define": "off",
    "no-void": "off",
    "prefer-arrow-callback": "off",
    "prefer-destructuring": "off",
    "prefer-named-capture-group": "off",
    "require-await": "off",
    "require-unicode-regexp": "off",
    "sort-keys": "off",
    // ── typescript ─────────────────────────────────────────────────────
    "typescript/array-type": "off",
    "typescript/method-signature-style": "off",
    // disallowTypeAnnotations off: vitest's `importOriginal<typeof import("…")>()` needs them.
    "typescript/consistent-type-imports": ["error", { disallowTypeAnnotations: false }],
    // ── import ─────────────────────────────────────────────────────────
    "import/consistent-type-specifier-style": "off",
    "import/first": "off",
    // ── unicorn ────────────────────────────────────────────────────────
    "unicorn/catch-error-name": "off",
    "unicorn/consistent-existence-index-check": "off",
    "unicorn/consistent-function-scoping": "off",
    "unicorn/import-style": "off",
    "unicorn/no-array-for-each": "off",
    "unicorn/no-array-reduce": "off",
    "unicorn/no-array-sort": "off",
    "unicorn/no-await-expression-member": "off",
    "unicorn/no-immediate-mutation": "off",
    "unicorn/no-object-as-default-parameter": "off",
    "unicorn/no-nested-ternary": "off",
    "unicorn/no-useless-undefined": "off",
    "unicorn/prefer-at": "off",
    "unicorn/prefer-event-target": "off",
    "unicorn/prefer-export-from": "off",
    "unicorn/prefer-import-meta-properties": "off",
    "unicorn/prefer-math-trunc": "off",
    "unicorn/prefer-single-call": "off",
    "unicorn/prefer-string-replace-all": "off",
    "unicorn/prefer-structured-clone": "off",
    "unicorn/prefer-ternary": "off",
    "unicorn/prefer-type-error": "off",
    "unicorn/switch-case-braces": "off",
    "unicorn/text-encoding-identifier-case": "off",
    // ── promise / node ─────────────────────────────────────────────────
    "promise/always-return": "off",
    "promise/avoid-new": "off",
    "promise/catch-or-return": "off",
    "promise/no-callback-in-promise": "off",
    "promise/param-names": "off",
    "promise/prefer-await-to-callbacks": "off",
    "promise/prefer-await-to-then": "off",
    "promise/prefer-catch": "off",
    "node/callback-return": "off",
    // ── react (mirrors the Biome config's disabled react/a11y set) ─────
    "react/jsx-handler-names": "off",
    "react/no-set-state": "off",
    "react/no-unescaped-entities": "off",
    // The React Compiler rules: the renderer isn't compiled with it.
    "react/exhaustive-effect-dependencies": "off",
    "react/immutability": "off",
    "react/incompatible-library": "off",
    "react/memo-dependencies": "off",
    "react/set-state-in-effect": "off",
    "react/todo": "off",
    "react/state-in-constructor": "off",
    "jsx-a11y/anchor-has-content": "off",
    "jsx-a11y/click-events-have-key-events": "off",
    "jsx-a11y/control-has-associated-label": "off",
    "jsx-a11y/label-has-associated-control": "off",
    "jsx-a11y/no-noninteractive-element-interactions": "off",
    "jsx-a11y/no-noninteractive-tabindex": "off",
    "jsx-a11y/no-static-element-interactions": "off",
    "jsx-a11y/prefer-tag-over-role": "off",
  },
  overrides: [
    // The standalone CLI is bundled electron-free; shared node infra lives in
    // @branchkit/node, never reached sideways through the app's main process.
    {
      files: ["apps/desktop/src/cli/**"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              {
                group: ["**/main/*", "**/main"],
                message: "src/cli must not import src/main — electron-free infra lives in @branchkit/node",
              },
            ],
          },
        ],
      },
    },
    // These packages are bundled into the standalone CLI (and core is also imported
    // from the sandboxed renderer) — they must stay electron-free.
    {
      files: ["packages/node/**", "packages/core/**"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            paths: [
              {
                name: "electron",
                message: "this package is bundled into the standalone CLI and must stay electron-free",
              },
            ],
          },
        ],
      },
    },
  ],
});

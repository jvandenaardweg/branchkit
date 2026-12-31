import { defineConfig } from "oxlint";
import core from "ultracite/oxlint/core";
import react from "ultracite/oxlint/react";

import plugin from "./scripts/lint/plugin.mjs";

// The names that the app's window may import from core as code; from the other files it takes types only.
const RENDERER_SAFE = ["worktree-naming", "injection-settings", "promote-presentation", "project-schema"];
const NO_ELECTRON = { group: ["electron"], message: "this package is bundled into the CLI and must stay electron-free" };
/** One block per folder: a later block for the same file replaces an earlier one, it doesn't add to it. */
const noImports = (files, ...patterns) => ({ files, rules: { "typescript/no-restricted-imports": ["error", { patterns }] } });

/** Statements that get a blank line on both sides: a block, such as an `if`, and what takes more than one line. */
const SPACED = ["block-like", "multiline-const", "multiline-let", "multiline-expression"];
const ONE_LINERS = ["singleline-const", "singleline-let"];

/** scripts/lint/plugin.mjs says what each is for. */
const OWN_RULES = Object.fromEntries(Object.keys(plugin.rules).map((name) => [`branchkit/${name}`, "error"]));
const SOURCE = ["apps/*/src/**/*.{ts,tsx}", "packages/*/src/**/*.{ts,tsx}"];
const TESTS = ["**/*.test.{ts,tsx}", "**/testing/**", "**/e2e/**"];

export default defineConfig({
  options: { typeAware: true, reportUnusedDisableDirectives: "error" },
  extends: [core, react],
  jsPlugins: [
    // For blank lines between statements: the formatter keeps them, but adds none.
    { name: "stylistic", specifier: "@stylistic/eslint-plugin" },
    // For what oxlint's own `unicorn` rules don't have. That name is taken, so this one has another.
    { name: "unicorn-js", specifier: "eslint-plugin-unicorn" },
    { name: "branchkit", specifier: "./scripts/lint/plugin.mjs" },
  ],
  ignorePatterns: ["**/node_modules", "**/dist", "**/out", "**/.turbo", "**/coverage", "**/resources", "**/routeTree.gen.ts"],
  // The overrides below carry over the repo's Biome-era rule philosophy: correctness
  // rules stay on, opinionated style/complexity/a11y rules the codebase never followed
  // stay off (this app is a local-only Electron UI; see the old biome.json history).
  rules: {
    // ── stylistic ──────────────────────────────────────────────────────
    // The last entry that matches two statements counts.
    "stylistic/padding-line-between-statements": [
      "error",
      { blankLine: "always", prev: "*", next: ["return", "throw", ...SPACED] },
      { blankLine: "always", prev: [...SPACED, "const", "let"], next: "*" },
      { blankLine: "any", prev: ONE_LINERS, next: ONE_LINERS },
      { blankLine: "any", prev: ["case", "default"], next: "*" },
      { blankLine: "any", prev: "*", next: ["case", "default"] },
    ],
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
    // Off for the desktop app and the website below: in JSX it is the usual way to write three states.
    "no-nested-ternary": "error",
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
    // ── typescript, with types ─────────────────────────────────────────
    // On for promises that nobody waits for. What is off is mostly about style, and `--fix` can do harm with some:
    // no-unnecessary-boolean-literal-compare removes checks of what the app's window sends to main.
    "typescript/no-misused-promises": ["error", { checksVoidReturn: { attributes: false } }],
    "typescript/return-await": ["error", "error-handling-correctness-only"],
    "typescript/await-thenable": "off",
    "typescript/consistent-return": "off",
    "typescript/no-base-to-string": "off",
    "typescript/no-confusing-void-expression": "off",
    "typescript/no-deprecated": "off",
    "typescript/no-meaningless-void-operator": "off",
    "typescript/no-misused-spread": "off",
    "typescript/no-unnecessary-boolean-literal-compare": "off",
    "typescript/no-unnecessary-template-expression": "off",
    "typescript/no-unnecessary-type-assertion": "off",
    "typescript/no-unnecessary-type-conversion": "off",
    "typescript/no-unnecessary-type-parameters": "off",
    "typescript/no-unsafe-argument": "off",
    "typescript/no-unsafe-assignment": "off",
    "typescript/no-unsafe-call": "off",
    "typescript/no-unsafe-class-instance-assignment": "off",
    "typescript/no-unsafe-member-access": "off",
    "typescript/no-unsafe-return": "off",
    "typescript/no-unsafe-type-assertion": "off",
    "typescript/non-nullable-type-assertion-style": "off",
    "typescript/only-throw-error": "off",
    "typescript/prefer-includes": "off",
    "typescript/prefer-nullish-coalescing": "off",
    "typescript/prefer-readonly": "off",
    "typescript/prefer-regexp-exec": "off",
    "typescript/prefer-string-starts-ends-with": "off",
    "typescript/promise-function-async": "off",
    "typescript/require-array-sort-compare": "off",
    "typescript/restrict-template-expressions": "off",
    "typescript/strict-boolean-expressions": "off",
    "typescript/strict-void-return": "off",
    "typescript/switch-exhaustiveness-check": ["error", { considerDefaultExhaustiveForUnions: true }],
    "typescript/unbound-method": "off",
    "typescript/use-unknown-in-catch-callback-variable": "off",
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
    "unicorn-js/prefer-early-return": "error",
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
    // What scrolls, or can be dragged with the arrow keys, is reached with the keyboard too.
    "jsx-a11y/no-noninteractive-tabindex": [
      "error",
      { allowExpressionValues: true, roles: ["group", "separator", "tabpanel"], tags: ["pre"] },
    ],
    // It asks for an <output> in the place of role="status", and for a <fieldset> in the place of role="group".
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
    { files: SOURCE, rules: OWN_RULES },
    {
      files: [
        ...RENDERER_SAFE.map((name) => `packages/core/src/${name}.ts`),
        "packages/core/src/errors.ts",
        "apps/desktop/src/renderer/**",
      ],
      rules: {
        "no-restricted-globals": [
          "error",
          ...["process", "Buffer", "__dirname"].map((name) => ({ message: "the window has no Node", name })),
        ],
      },
    },
    // Labels that get their field from outside, and those that the website connects with `for` in another file.
    { files: ["packages/ui/**", "apps/www/**"], rules: { "jsx-a11y/label-has-associated-control": "off" } },
    { files: ["**/*.test.mjs"], rules: { "no-template-curly-in-string": "off" } },
    { files: TESTS, rules: Object.fromEntries(Object.keys(OWN_RULES).map((name) => [name, "off"])) },
    // Where these are made for all the others.
    { files: ["packages/core/src/on-abort.ts", "apps/www/**"], rules: { "branchkit/abort-only-in-helper": "off" } },
    { files: ["packages/node/src/pg-client.ts"], rules: { "branchkit/pg-client-only-in-helper": "off" } },
    { files: ["packages/core/src/worktree-ops.ts"], rules: { "branchkit/database-change-only-in-core": "off" } },
    { files: ["apps/cli/src/{index,program,run-command}.ts"], rules: { "branchkit/stdout-only-in-io": "off" } },
    // An app with windows: what a script reads is made in the CLI and in the packages.
    { files: ["apps/desktop/**", "apps/www/**"], rules: { "branchkit/no-plain-error": "off", "branchkit/stdout-only-in-io": "off" } },
    { files: ["**/*.test.{ts,tsx}"], rules: { "typescript/no-misused-promises": "off" } },
    { files: ["apps/desktop/**", "apps/www/**"], rules: { "no-nested-ternary": "off" } },
    noImports(["packages/core/**"], NO_ELECTRON, {
      group: ["pg", "@branchkit/node/*"],
      allowTypeImports: true,
      message: "what needs pg goes in packages/node",
    }),
    noImports(["packages/core/src/testing/**", "packages/core/**/*.test.ts"], NO_ELECTRON),
    noImports(["packages/node/**"], NO_ELECTRON),
    noImports(["packages/node/src/worktree-ops-factory.ts"], NO_ELECTRON, {
      group: ["**/snapshot-sync", "**/shared-counters", "**/merge/**"],
      allowTypeImports: true,
      message: "only for apps/cli: the desktop app would bundle it for nothing",
    }),
    noImports(["apps/cli/src/output/**", "apps/cli/src/actions/**"], {
      group: ["**/commands/**", "**/view/**"],
      message: "output and actions don't import from commands or view",
    }),
    noImports(["apps/cli/src/view/**"], { group: ["**/commands/**"], message: "view and commands don't import from each other" }),
    noImports(["apps/cli/src/commands/**"], { group: ["**/view/**"], message: "view and commands don't import from each other" }),
    noImports(
      ["apps/desktop/src/renderer/**"],
      {
        group: ["@branchkit/core/*", ...RENDERER_SAFE.map((name) => `!@branchkit/core/${name}`)],
        allowTypeImports: true,
        message: "the window has no Node: types only",
      },
      { group: ["node:*", "electron", "@branchkit/node/*"], allowTypeImports: true, message: "the window has no Node" }
    ),
  ],
});

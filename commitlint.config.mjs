/**
 * Conventional Commits enforcement (run by the lefthook `commit-msg` hook). The allowed
 * types mirror release-please's changelog sections so every accepted commit maps to a
 * known section — `feat`/`fix`/`perf`/`revert`/`deps` are released + shown, the rest are
 * housekeeping (no release, hidden from the changelog).
 *
 * @type {import("@commitlint/types").UserConfig}
 */
export default {
  extends: ["@commitlint/config-conventional"],
  rules: {
    "type-enum": [2, "always", ["feat", "fix", "perf", "revert", "deps", "docs", "style", "refactor", "test", "build", "ci", "chore"]],
  },
};

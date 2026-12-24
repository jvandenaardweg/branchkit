/** What git sets for a hook, a `!` alias or `rebase --exec` it runs in a worktree, to say which one that is. */
const WORKTREE_VARIABLES = new Set(["GIT_COMMON_DIR", "GIT_DIR", "GIT_INDEX_FILE", "GIT_PREFIX", "GIT_WORK_TREE"]);

/**
 * The environment for a git command of our own: `base` without what names a repository there. That goes before the `-C <folder>`
 * we give, so every question about another worktree would get the answer of the one the hook runs in.
 */
export const gitEnv = (base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(base).filter(([name]) => !WORKTREE_VARIABLES.has(name)));

/**
 * What people and agents type that is no command here, with what they can have meant: words of git and of other tools.
 */

/** The verb closest to a mistyped one, when it is close enough to be what was meant. */
export function nearestVerb(typed: string, verbs: string[]): string | null {
  const distance = (a: string, b: string): number => {
    let row = [...Array.from({ length: b.length + 1 }).keys()];
    for (let i = 1; i <= a.length; i += 1) {
      const next = [i];
      for (let j = 1; j <= b.length; j += 1) {
        next.push(Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)));
      }
      row = next;
    }
    return row[b.length];
  };
  const [best] = verbs.map((verb) => ({ away: distance(typed, verb), verb })).sort((a, b) => a.away - b.away);
  // Up to a third of the word wrong: `tre` and `chekpoint` are typos, `stash` is another word.
  return best && best.away <= Math.max(1, Math.floor(best.verb.length / 3)) ? best.verb : null;
}

/** How a branch gets there. `branch`: its name, as a shell takes it. */
export const newBranch = (branch = "<branch>"): string =>
  `Git makes the branch: \`git switch -c ${branch}\`, or \`git worktree add <path> -b ${branch}\` for a folder of its own. Then \`branchkit new\` on it`;

const KEEP = "`branchkit checkpoint save <name>` keeps the database as it is now, to go back to";
const GO_BACK = "`branchkit checkpoint restore <name>` goes back to a checkpoint";
const STAY_SHARED = "`branchkit use-base` keeps this worktree on the shared dev database, `branchkit new` gives it one of its own";
const LOOK = "`branchkit status` shows which database is used here, `branchkit check` which one your running app really has open";

/** Words that are no verb here, with what does that to a database. */
const OTHER_WORDS: Array<[words: string[], instead: string]> = [
  [["add", "branch", "checkout", "clone", "create", "switch"], newBranch()],
  [["fork"], "`branchkit new --from <branch>` copies another branch's database"],
  [["branches", "list", "log"], "`branchkit ls` lists the branch databases, `branchkit tree` shows which was copied from which"],
  [["commit", "save", "snapshot", "stash"], KEEP],
  [["checkpoints", "snapshots"], "`branchkit checkpoint ls` lists the saved states of this branch's database"],
  [["restore", "revert", "undo"], `${GO_BACK}, \`branchkit merge --undo\` takes the last merge back`],
  [["fetch", "pull", "rebase", "sync"], "`branchkit merge main`, on a branch, brings what the base changed into its database"],
  [["push"], "`branchkit merge <branch>`, on the main branch, brings what a branch changed into the base"],
  [
    ["delete", "drop", "remove"],
    "`branchkit rm` drops this branch's database, `branchkit prune` those of worktrees and branches that are gone",
  ],
  [["lock", "pin"], "`branchkit protect` keeps a branch's database from being dropped or replaced"],
  [["clean", "cleanup", "gc"], "`branchkit prune` drops the databases of worktrees and branches that are gone"],
  [["base", "disable", "ignore", "share", "shared", "skip", "use", "use-shared"], STAY_SHARED],
  [["connection", "connections", "doctor", "info", "verify", "which", "whoami"], LOOK],
  [["dev", "exec", "start"], "`branchkit run -- <command>` starts a command on this branch's database"],
  [["hooks"], "`branchkit hook install` has git point the env file to the right database when you switch branches"],
  [["self-update", "upgrade"], "`branchkit update` installs the newest version"],
  [["settings"], "`branchkit config` shows the settings"],
];

/** What people put before a command, as other tools have them in groups. */
const GROUPS = new Set(["database", "databases", "db"]);

/** What to do instead of `words`, which start with no verb; null when nothing here is like it. */
export function insteadOf([typed, next, ...rest]: string[], verbs: string[]): string | null {
  if (GROUPS.has(typed)) {
    if (next === undefined || next.startsWith("-")) {
      return "`branchkit ls` lists the databases";
    }
    return verbs.includes(next) ? `Leave \`${typed}\` out: \`branchkit ${next}\`` : insteadOf([next, ...rest], verbs);
  }
  return OTHER_WORDS.find(([words]) => words.includes(typed))?.[1] ?? null;
}

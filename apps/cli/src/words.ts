/**
 * What people and agents type that is no command here: words that mean the same as one, which run it, and words of git and of
 * other tools that can mean several things, with what they can have meant.
 */
import { quoted } from "./output/text";

/** Words that can only mean one verb. They are not in the help: that has one name for each. */
const SAME = new Map([
  ["create", "new"],
  ["delete", "rm"],
  ["drop", "rm"],
  ["hooks", "hook"],
  ["list", "ls"],
  ["pull", "sync"],
  ["remove", "rm"],
  ["upgrade", "update"],
]);

/** The same, for what comes after `checkpoint`. */
const SAME_FOR_CHECKPOINT = new Map([
  ["create", "save"],
  ["delete", "rm"],
  ["drop", "rm"],
  ["list", "ls"],
  ["remove", "rm"],
]);

/** The verb that `typed` is, or means. */
export const sameVerb = (typed: string): string => SAME.get(typed) ?? typed;

/** Where the first word is in `argv`, from `start` and before a `--`: not an option, and not the value of one that every command has. */
function wordAt(argv: string[], start = 0): number {
  const dashes = argv.indexOf("--");
  return argv.findIndex(
    (arg, at) =>
      at >= start && (dashes === -1 || at < dashes) && !arg.startsWith("-") && !["--url", "--worktree"].includes(argv[at - 1] ?? "")
  );
}

/**
 * `typed` with the verbs that its words mean, and what to say of that. What `run` starts gets its `--` here: without it, commander
 * would take the options of that command for ours (`run npx -y …`), and swallow a `--` of its own (`run npm test -- --watch`).
 */
export function understood(typed: string[]): { argv: string[]; note: string | null } {
  const same = { argv: typed, note: null };
  const at = wordAt(typed);
  const verb = typed[at];
  if (verb === undefined) {
    return same;
  }
  const next = wordAt(typed, at + 1);
  if (verb === "run") {
    return next === -1 ? same : { argv: typed.toSpliced(next, 0, "--"), note: null };
  }
  const [place, group, meant] =
    verb === "checkpoint" ? [next, `${verb} `, SAME_FOR_CHECKPOINT.get(typed[next])] : ([at, "", SAME.get(verb)] as const);
  return meant === undefined
    ? same
    : { argv: typed.with(place, meant), note: `\`${group}${typed[place]}\` is the same as \`${group}${meant}\`` };
}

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
const PROTECT = "`branchkit protect` keeps a branch's database from being dropped or replaced";
const LOOK = "`branchkit status` shows which database is used here, `branchkit check` which one your running app really has open";

/** Words that are no verb here, with what does that to a database. */
const OTHER_WORDS: Array<[words: string[], instead: string]> = [
  [["add", "branch", "checkout", "clone", "switch"], newBranch()],
  [["fork"], "`branchkit new --from <branch>` copies another branch's database"],
  [["branches", "log"], "`branchkit ls` lists the branch databases, `branchkit tree` shows which was copied from which"],
  [["commit", "save", "stash"], KEEP],
  [["checkpoints"], "`branchkit checkpoint ls` lists the saved states of this branch's database"],
  [
    ["restore", "revert", "undo"],
    `${GO_BACK}. \`branchkit merge --undo\` takes the last merge back, and \`branchkit promote --undo\` the last promote`,
  ],
  [["fetch", "rebase"], "`branchkit sync` brings what changed in the base into this branch's database"],
  [["push"], "`branchkit merge` brings what this branch changed into the base"],
  [["lock"], PROTECT],
  [["pin"], `${PROTECT}. ${STAY_SHARED}`],
  [["clean", "cleanup", "gc"], "`branchkit prune` drops the databases of worktrees and branches that are gone"],
  [["base", "disable", "ignore", "share", "shared", "skip", "use", "use-shared"], STAY_SHARED],
  [["connection", "connections", "doctor", "info", "verify", "which", "whoami"], LOOK],
  [["dev", "exec", "start"], "`branchkit run <command>` starts a command on this branch's database"],
  [["self-update"], "`branchkit update` installs the newest version"],
  [["settings"], "`branchkit config` shows the settings"],
];

/** What people put before a command, as other tools have them in groups. */
const GROUPS = new Set(["database", "databases", "db"]);

/** For what others call a snapshot, which here is the idle copy that new databases come from. */
function insteadOfSnapshot([typed, name]: string[]): string {
  const meant = SAME_FOR_CHECKPOINT.get(typed) ?? typed;
  const [verb, named] = ["ls", "restore", "rm", "save"].includes(meant) ? [meant, name] : ["save", typed];
  const what = verb === "ls" ? "" : ` ${named === undefined || named.startsWith("-") ? "<name>" : quoted(named)}`;
  return `What you save of a branch's database is a checkpoint here: \`branchkit checkpoint ${verb}${what}\``;
}

/** What `checkpoint <name>` can have meant. */
export const insteadOfCheckpoint = (name: string): string =>
  `\`branchkit checkpoint save ${quoted(name)}\` saves the database under that name, \`branchkit checkpoint restore ${quoted(name)}\` goes back to it`;

/** For an option of a verb that was typed as a word, which then is taken for the name of a branch; null when it is none. */
export function meantOption([verb, name]: string[]): string | null {
  const options = { merge: ["list", "undo"], promote: ["undo"], sync: ["list", "undo"] }[verb ?? ""];
  return options?.includes(name ?? "") ? `As an option it is \`branchkit ${verb} --${name}\`` : null;
}

/** What to do instead of `words`, which start with no verb; null when nothing here is like it. */
export function insteadOf([typed, next, ...rest]: string[], verbs: string[]): string | null {
  if (GROUPS.has(typed)) {
    if (next === undefined || next.startsWith("-")) {
      return "`branchkit ls` lists the databases";
    }
    const verb = sameVerb(next);
    return verbs.includes(verb) ? `Leave \`${typed}\` out: \`branchkit ${verb}\`` : insteadOf([next, ...rest], verbs);
  }
  if (typed === "snapshot" || typed === "snapshots") {
    return insteadOfSnapshot(typed === "snapshots" && next === undefined ? ["ls"] : next === undefined ? [] : [next, ...rest]);
  }
  return OTHER_WORDS.find(([words]) => words.includes(typed))?.[1] ?? null;
}

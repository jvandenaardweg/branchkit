/**
 * The command tree (commander): argv → verb routing, help, and the exit-code
 * contract the desktop-bundled CLI also uses — 0 success, 1 operation failed,
 * 2 usage error or guard refusal.
 */
import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";

import { codeOf, type ErrorCode, isRefusalError, messageOf, RefusalError } from "@branchkit/core/errors";
import { Command, CommanderError, InvalidArgumentError, Option } from "commander";

import type { InitOptions } from "./commands/init/init";
import type { MergeOptions } from "./commands/merge";
import { folderOf, type Globals, type Io, print } from "./io";
import { movingLine } from "./output/loading";
import { systemName, VERSION } from "./version";

/** Ends a command with a code of its own, when there is nothing more to print. */
class ExitWithError extends Error {
  override readonly name = "ExitWithError";
  readonly code: number;

  constructor(code: number) {
    super(`exited with code ${code}`);
    this.code = code;
  }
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

const NEW_BRANCH =
  "Git makes the branch: `git switch -c <branch>`, or `git worktree add <path> -b <branch>` for a folder of its own. Then `branchkit new` on it";

/** Words of git, and like them, that are no verb here, with what does that to a database. */
const OTHER_WORDS: Array<[words: string[], instead: string]> = [
  [["add", "branch", "checkout", "clone", "create", "switch"], NEW_BRANCH],
  [["fork"], "`branchkit new --from <branch>` copies another branch's database"],
  [["branches", "list", "log"], "`branchkit ls` lists the branch databases, `branchkit tree` shows which was copied from which"],
  [["commit", "save", "snapshot", "stash"], "`branchkit checkpoint save <name>` keeps the database as it is now, to go back to"],
  [
    ["restore", "revert", "undo"],
    "`branchkit checkpoint restore <name>` goes back to a checkpoint, `branchkit merge --undo` takes the last merge back",
  ],
  [["fetch", "pull", "rebase", "sync"], "`branchkit merge main`, on a branch, brings what the base changed into its database"],
  [["push"], "`branchkit merge <branch>`, on the main branch, brings what a branch changed into the base"],
  [
    ["delete", "drop", "remove"],
    "`branchkit rm` drops this branch's database, `branchkit prune` those of worktrees and branches that are gone",
  ],
  [["lock", "pin"], "`branchkit protect` keeps a branch's database from being dropped or replaced"],
  [["clean", "cleanup", "gc"], "`branchkit prune` drops the databases of worktrees and branches that are gone"],
];

function unknownVerbText(program: Command, typed: string): string {
  const instead = OTHER_WORDS.find(([words]) => words.includes(typed))?.[1];
  const verbs = program.commands.map((command) => command.name());
  const meant = instead === undefined ? nearestVerb(typed, verbs) : null;
  const guess = meant === null ? "" : ` — did you mean \`${meant}\`?`;
  const error = `error: unknown command '${typed}'${guess} (\`branchkit help\` lists the commands)`;
  return instead === undefined ? error : `${error}\n${instead}`;
}

/** The verbs that act on the worktree they run in, and take no name. */
const ACTS_HERE = new Set(["new", "use-base", "env", "status", "check", "reset", "promote", "rm"]);

/** Commander's `error`, with what to do instead for a word that is no verb here, and for a branch after a verb that takes none. */
function withAdvice(program: Command, error: string): string {
  const [typed] = program.args;
  if (typed === undefined || typed.startsWith("-")) {
    return error;
  }
  // Of `checkout -b x` commander only says that there is no `-b`.
  if (error.startsWith("error: unknown option") && !program.commands.some((command) => command.name() === typed)) {
    return unknownVerbText(program, typed);
  }
  if (!error.startsWith("error: too many arguments") || !ACTS_HERE.has(typed)) {
    return error;
  }
  if (typed === "new") {
    return `${error}${NEW_BRANCH}`;
  }
  const gone = typed === "rm" ? ". When that worktree is gone, `branchkit prune` drops its database" : "";
  return `${error}It acts on the worktree it runs in: run it in the one of that branch, or pass --worktree <path>${gone}`;
}

/** The answer of a command that has to ask first, where nobody can: what it would do is then in the message. */
const refuseToAsk = (prompt: string, _question?: string, flags?: string): Promise<never> =>
  Promise.reject(
    new RefusalError(`nothing is done yet. ${prompt} Pass ${flags ?? "--yes"} once the user has agreed to this`, { code: "NEEDS_YES" })
  );

const EXAMPLES = `
Examples:
  branchkit                      browse this project's databases and act on them
  branchkit new                  give the worktree you are in its own database
  branchkit run -- npm run dev   start your app on the database this worktree uses`;

export function defaultIo(): Io {
  const color = process.stdout.isTTY && !process.env.NO_COLOR;
  const moving = movingLine(process.stderr, color);
  return {
    async choose(title, notes, choices, initial) {
      return (await import("./commands/init/screen")).chooseInline(this, title, notes, choices, initial);
    },
    color,
    columns: process.stdout.isTTY ? process.stdout.columns : undefined,
    async confirm(prompt, question, flags, enterIsYes = false) {
      if (!process.stdin.isTTY) {
        return refuseToAsk(prompt, question, flags);
      }
      const rl = createInterface({ input: process.stdin, output: process.stderr });
      try {
        const answer = (await rl.question(`${prompt} ${question ?? "Continue?"} ${enterIsYes ? "[Y/n]" : "[y/N]"} `)).trim();
        return /^y(es)?$/i.test(answer) || (enterIsYes && answer === "");
      } catch (error) {
        if ((error as Error).name !== "AbortError") {
          throw error;
        }
        // Left with ctrl+c or ctrl+d. The code is what a shell gives for the first.
        process.stderr.write("\n");
        throw new ExitWithError(130);
      } finally {
        rl.close();
      }
    },
    err: (line) => moving.print(() => process.stderr.write(`${line}\n`)),
    interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    // Both: a pager or a file gets the result, and the line would run through the pager's screen.
    loading: process.stdout.isTTY && process.stderr.isTTY ? moving.show : undefined,
    out: (line) => moving.print(() => process.stdout.write(`${line}\n`)),
  };
}

/** What the view says when it opens right after a first setup. Its modules load only then: they add to every launch. */
async function savedNote(globals: Globals): Promise<string> {
  const [{ tilde }, { shownSettingsPath }, { locateRepo }] = await Promise.all([
    import("./output/text"),
    import("./settings"),
    import("./context"),
  ]);
  const { inPrimary, mainWorktreeRoot, settingsFile } = await locateRepo(folderOf(globals));
  return `✓ setup saved in ${tilde(shownSettingsPath(settingsFile, mainWorktreeRoot, inPrimary), homedir())}`;
}

export function buildProgram(io: Io): Command {
  const program = new Command();
  // Every action imports its command when it runs: `--help` must not pay for the pg driver and core's ops.
  // Commander calls an action with (...positionals, options, command). One that resolves to a number exits with that.
  const run =
    <A extends unknown[]>(body: (globals: Globals, ...args: A) => Promise<unknown>) =>
    async (...args: unknown[]): Promise<void> => {
      const command = args.at(-1) as Command;
      const code = await body(command.optsWithGlobals<Globals>(), ...(args.slice(0, -1) as A));
      if (typeof code === "number" && code !== 0) {
        throw new ExitWithError(code);
      }
    };

  program
    .name("branchkit")
    .option("-v, --version", "print the version")
    .description(
      "Database branching for local Postgres: any git worktree or branch can get its own database, cloned from your dev database."
    )
    .option("--worktree <path>", "the worktree to act on (default: the current directory)")
    .option(
      "--url <connection-string>",
      "base database URL (default: what `init` saved, then $DATABASE_URL, then DATABASE_URL in the primary checkout's .env)"
    )
    .option("--allow-remote", "accept a connection string whose host is not this machine", false)
    .option("--json", "print the result as one JSON object on stdout", false)
    .option("-y, --yes", "skip the confirmation of destructive commands", false)
    .exitOverride()
    .configureOutput({
      outputError: (text, write) => write(withAdvice(program, text)),
      writeErr: (text) => io.err(text.trimEnd()),
      writeOut: (text) => io.out(text.trimEnd()),
    })
    .addHelpText("after", EXAMPLES)
    // Not commander's own `version`, which would need the text at every launch.
    .on("option:version", () => {
      // Only the number for a script. `update` of every release compares that too, before it installs the next one.
      io.out(io.columns === undefined ? VERSION : `${VERSION} (${systemName()})`);
      throw new ExitWithError(0);
    });

  program
    .commandsGroup("Setup:")
    .command("init")
    .description("set this repo up: base database, env file and first snapshot — guided on a terminal, from flags otherwise")
    // Not --env-file: node takes that flag for itself, even after the script name.
    .option("--env-path <path>", "the env file to write in each worktree, e.g. .env.local (default: detected per worktree)")
    .option("--env-key <name>", "the variable to set in it (default: DATABASE_URL)")
    .option("--no-snapshot", "don't build the first snapshot now; the first `new` does")
    .action(
      run<[InitOptions]>(async (globals, opts) => {
        await (await import("./commands/init/init")).runInit(globals, io, opts);
      })
    );

  program
    .commandsGroup("Everyday:")
    .command("new")
    .description("create this worktree's database (if missing) and write its URL into the worktree's env file")
    .option("--from <branch>", "fork another branch's database instead of cloning the snapshot (briefly disconnects that one's clients)")
    .option("--fresh", "rebuild the snapshot from base in full first, instead of copying only what changed")
    .action(run<[{ fresh?: boolean; from?: string }]>(async (globals, opts) => (await import("./commands/new")).runNew(globals, io, opts)));

  program
    .command("use-base")
    .description("keep this worktree on the shared base database, and remember that; `new` changes it later")
    .action(run(async (globals) => (await import("./commands/use-base")).runUseBase(globals, io)));

  program
    .command("run")
    .description(
      "run a command on the database this worktree uses, asking first when that is undecided, e.g. `branchkit run -- npm run dev`"
    )
    .argument("<command...>", "the command and its arguments, after --")
    .action(run<[string[]]>(async (globals, command) => (await import("./commands/run")).runRun(globals, io, command)));

  program
    .command("env")
    .description('print this worktree\'s database variables for a shell: eval "$(branchkit env)"')
    .action(run(async (globals) => (await import("./commands/run")).runEnv(globals, io)));

  program
    .commandsGroup("Inspect:")
    .command("status")
    .description("show which database this worktree uses, what it was copied from, its migrations, app and checkpoints")
    .action(
      run(async (globals) => {
        await (await import("./commands/status")).runStatus(globals, io);
      })
    );

  program
    .command("check")
    .description(
      "ask Postgres which database the apps running in this worktree really use; fails unless it is the one chosen for this worktree"
    )
    .option("--wait <seconds>", "wait this long for an app to connect", (value) => {
      const seconds = Number(value);
      if (!(seconds > 0)) {
        throw new InvalidArgumentError("give a number of seconds, e.g. 30");
      }
      return seconds;
    })
    .action(run<[{ wait?: number }]>(async (globals, opts) => (await import("./commands/check")).runCheck(globals, io, opts)));

  program
    .command("diff [branch] [table] [id...]")
    .description(
      "compare a branch's database with the base: which tables differ, what differs in one table, or in one row; in a worktree leave out [branch]. Both as they are now: `merge <branch> --dry-run` shows what the branch itself changed"
    )
    .action(
      run<[string | undefined, string | undefined, string[]]>(async (globals, first, second, rest) =>
        (await import("./commands/diff")).runDiff(
          globals,
          io,
          [first, second, ...rest].filter((name) => name !== undefined)
        )
      )
    );

  const collect = (value: string, all: string[] = []): string[] => [...all, value];
  program
    .command("config")
    .description("show the setup every command uses, and where each value comes from; `init` changes it")
    .option("--forget <name>", "a table that `merge` remembers from --skip, e.g. audit", collect)
    .addOption(
      new Option(
        "--shared-ids <on|off>",
        "whether new branch databases take the ids of new rows from the base's counters (experimental)"
      ).choices(["on", "off"])
    )
    .addOption(
      new Option(
        "--auto-prune <on|off>",
        "whether `new` drops branch databases by itself, once their worktree or branch has been gone for 7 days"
      ).choices(["on", "off"])
    )
    .option(
      "--share",
      "put the variable, the env file and what `merge` remembers in branchkit.json, for you to commit: your team then has the same"
    )
    .action(
      run<[{ autoPrune?: "off" | "on"; forget?: string[]; share?: boolean; sharedIds?: "off" | "on" }]>(async (globals, opts) => {
        await (await import("./commands/config")).runConfig(globals, io, opts);
      })
    );

  program
    .command("ls")
    .description("list this project's branch databases")
    .action(run(async (globals) => (await import("./commands/ls")).runLs(globals, io)));

  program
    .command("tree")
    .description("show every database of this project under the one it came from, with its worktree, size and migration state")
    .action(run(async (globals) => (await import("./commands/tree")).runTree(globals, io)));

  program
    .command("merge [name]")
    .description(
      "bring what a branch changed into the base, or, in a worktree, what the base changed into its database; keeps the rest (experimental)"
    )
    .helpGroup("Everyday:")
    .option("--take <side>", "who wins a conflict, base or branch: for everything, or as products=base or products:1=branch", collect)
    .option("--dry-run", "only show what it would do")
    .option("--plan <code>", "merge only what was shown with this code, and stop when that changed since")
    .option("--undo", "take the last merge into this checkout's database back, or in the primary checkout that of the branch you name")
    .option("--list", "only show which merges can be undone")
    .option("--skip <tables>", "leave these tables alone, e.g. audit,sessions", collect)
    .action(
      run<[string | undefined, MergeOptions]>(async (globals, name, opts) =>
        (await import("./commands/merge")).runMerge(globals, io, name, opts)
      )
    );

  program
    .commandsGroup("Destructive:")
    .command("reset")
    .description("replace this worktree's database with a fresh clone (destructive)")
    .option("--fresh", "rebuild the snapshot from base in full first, instead of copying only what changed")
    .action(run<[{ fresh?: boolean }]>(async (globals, opts) => (await import("./commands/reset")).runReset(globals, io, opts)));

  program
    .command("promote")
    .description(
      "replace the base with a copy of this worktree's database, after a backup of the base (destructive; needs pg_dump/pg_restore)"
    )
    .action(run(async (globals) => (await import("./commands/promote")).runPromote(globals, io)));

  program
    .command("rm")
    .description("drop this worktree's database and its checkpoints (destructive)")
    .action(run(async (globals) => (await import("./commands/rm")).runRm(globals, io)));

  program
    .command("prune")
    .argument("[database...]", "only these, by the names it lists")
    .description(
      "list the branch databases whose worktree or branch is gone, and drop them with their checkpoints after a yes (destructive)"
    )
    .option("--dry-run", "only list them")
    .action(
      run<[string[], { dryRun?: boolean }]>(async (globals, databases, opts) =>
        (await import("./commands/prune")).runPrune(globals, io, databases, opts)
      )
    );

  const checkpoint = program
    .command("checkpoint")
    .description("save points of this worktree's database: save, roll back in place")
    .helpGroup("Everyday:");
  checkpoint
    .command("save <name>")
    .description("save a checkpoint (briefly disconnects the database's clients)")
    .action(run<[string]>(async (globals, name) => (await import("./commands/checkpoint")).runCheckpointSave(globals, io, name)));
  checkpoint
    .command("restore <name>")
    .description("roll the database back to a checkpoint, in place (destructive)")
    .action(run<[string]>(async (globals, name) => (await import("./commands/checkpoint")).runCheckpointRestore(globals, io, name)));
  checkpoint
    .command("ls")
    .description("list this database's checkpoints")
    .action(run(async (globals) => (await import("./commands/checkpoint")).runCheckpointLs(globals, io)));
  checkpoint
    .command("rm <name>")
    .description("drop a checkpoint (destructive)")
    .action(run<[string]>(async (globals, name) => (await import("./commands/checkpoint")).runCheckpointRm(globals, io, name)));

  for (const [verb, description] of [
    ["protect", "keep a branch's database from being dropped or replaced: this checkout's, or that of the branch you name"],
    ["unprotect", "allow that again"],
  ] as const) {
    program
      .command(`${verb} [branch]`)
      .description(description)
      .helpGroup("Everyday:")
      .action(
        run<[string | undefined]>(async (globals, name) =>
          (await import("./commands/protect")).runProtect(globals, io, name, verb === "protect")
        )
      );
  }

  const hook = program
    .command("hook")
    .description("have git point the env file to the right database when you switch branches in the primary checkout")
    .helpGroup("Setup:");
  const changeHook = (change: "installHook" | "removeHook") =>
    run(async (globals) => {
      const said = await (await import("./git-hook"))[change](folderOf(globals));
      print(globals, io, { message: said }, said);
    });
  hook.command("install").description("add the git hook to this repository").action(changeHook("installHook"));
  hook.command("remove").description("take it out again").action(changeHook("removeHook"));
  hook
    .command("post-checkout <previous> <next> <is-branch-switch>", { hidden: true })
    .description("what the git hook runs")
    .action(async (_previous: string, _next: string, isBranchSwitch: string, _opts: unknown, command: Command) => {
      const dir = folderOf(command.optsWithGlobals<Globals>());
      // The switch itself is done: that the env file can't follow is no reason for git to fail.
      await (await import("./commands/follow")).followSwitch(io, dir, isBranchSwitch === "1").catch((error: unknown) => {
        io.err(`branchkit: could not point the env file to this branch's database: ${messageOf(error)}`);
      });
    });

  const skill = program
    .command("skill")
    .description("print the agent skill (SKILL.md) that teaches a coding agent this CLI")
    .helpGroup("Setup:")
    .action(async () => io.out((await import("./skill")).skillMarkdown().trimEnd()));
  skill
    .command("install")
    .description("install the skill for Claude Code, Codex, OpenCode, Grok Build, Antigravity and GitHub Copilot")
    .action(async (_opts: unknown, command: Command) => {
      const result = (await import("./skill")).installSkill();
      const lines = [
        `installed ${result.path}`,
        ...result.linked.map((l) => `linked ${l}`),
        ...result.skipped.map((l) => `skipped ${l} (not a link)`),
      ];
      io.out(command.optsWithGlobals<Globals>().json ? JSON.stringify(result) : lines.join("\n"));
    });

  program
    .command("update")
    .description("install the newest Branchkit, and show what changed; asks first when something no longer works as it did")
    .option("--check", "only look for a newer version and show what changed, without installing it")
    .helpGroup("Setup:")
    .action(run<[{ check?: boolean }]>(async (globals, opts) => (await import("./commands/update")).runUpdate(globals, io, opts)));

  program
    .command("changelog")
    .description("show what the last update of Branchkit brought, or what changed in every version after the one you name")
    .argument("[version]", "a version you had before, e.g. 0.1.1", (value) => {
      const [, version] = /^v?(\d+\.\d+\.\d+)$/.exec(value) ?? [];
      if (version === undefined) {
        throw new InvalidArgumentError("give a version, e.g. 0.1.1");
      }
      return version;
    })
    .helpGroup("Setup:")
    .action(
      run<[string | undefined]>(async (globals, version) => (await import("./commands/changelog")).runChangelog(globals, io, version))
    );

  program
    .command("feedback")
    .description("write a GitHub issue about Branchkit and open it in your browser; you submit it there")
    // One argument: of an unquoted text, `--yes` or `--json` would be taken as branchkit's own.
    .argument("[message]", 'what you want to say, in quotes, e.g. "diff is slow"')
    .helpGroup("Setup:")
    .action(
      run<[string | undefined]>(async (globals, message) => {
        await (await import("./commands/feedback")).runFeedback(globals, io, message);
      })
    );

  const unknownVerb = (typed: string): never =>
    program.error(unknownVerbText(program, typed), { code: "commander.unknownCommand", exitCode: 2 });

  // Its own command: the root's action leaves commander's implicit one out, and that one answers a mistyped verb with the whole help.
  program
    .command("help [command]")
    .description("show help, for one command when it is named")
    .helpGroup("Inspect:")
    .action((name?: string) => {
      const verb = name === undefined ? program : program.commands.find((command) => command.name() === name);
      return verb ? verb.help() : unknownVerb(name as string);
    });

  // Bare `branchkit`: the tree to move through and act on — or, off a terminal or with --json, plain `tree`.
  // Set after the verbs so they do not inherit allowExcessArguments: excess arguments reach this
  // action only as a mistyped verb, which keeps commander's own message.
  program.allowExcessArguments(true).action(
    run(async (globals) => {
      if (program.args.length > 0) {
        unknownVerb(program.args[0]);
      }
      if (io.interactive) {
        // The first time in a repo, offer the setup; skipping it goes on with what can be detected.
        const init = await import("./commands/init/init");
        const outcome = (await init.needsInit(globals)) ? await init.runInit(globals, io, { firstRun: true }) : null;
        if (outcome !== "interrupted") {
          const { runInteractive } = await import("./view/view");
          await runInteractive(globals, io, undefined, outcome === "saved" ? await savedNote(globals) : undefined);
        }
      } else {
        await (await import("./commands/tree")).runTree(globals, io);
      }
    })
  );

  return program;
}

/** Whether `argv[index]` is the verb, and not an argument of one or the value of a global option before it. */
const isVerb = (argv: string[], index: number): boolean =>
  argv.slice(0, index).every((arg, at) => arg.startsWith("-") || ["--url", "--worktree"].includes(argv[at - 1] ?? "")) &&
  !["--url", "--worktree"].includes(argv[index - 1] ?? "");

/**
 * Whether `run`'s command starts before a `--`: options of it would then be taken as branchkit's own
 * (`run npx -y …`, `run node -v`), and a `--` of its own (`run npm test -- --watch`) would be swallowed.
 */
function runsWithoutDashes(argv: string[]): boolean {
  const verb = argv.findIndex((arg, at) => arg === "run" && isVerb(argv, at));
  const dashes = argv.indexOf("--", verb + 1);
  const own = argv.slice(verb + 1, dashes === -1 ? undefined : dashes);
  return verb !== -1 && own.some((arg, at) => !(arg.startsWith("-") || ["--url", "--worktree"].includes(own[at - 1] ?? "")));
}

/**
 * Verbs that neither look for an update nor end with a line about one: the view and `update` do that themselves, what `run`
 * started had the last word, `hook` speaks in the middle of a git command, and `feedback` sends nothing.
 */
const WITHOUT_NOTICE = new Set([undefined, "changelog", "feedback", "hook", "run", "update"]);

/** Has `program` look for an update while a command runs. Returns what is to be called at the end of it. */
function noticeUpdates(program: Command, io: Io): (failed: boolean) => Promise<void> {
  const interactive = io.interactive === true;
  // `color` is about stdout, and the notice goes to stderr: something moves there only when both are a terminal.
  const color = io.color && io.loading !== undefined;
  let looking = Promise.resolve();
  program.hook("preAction", async () => {
    const { startOfCommand } = await import("./update-notice");
    const [verb] = program.args;
    // `help` ends before there is an answer. Nothing about an update may change how the command itself ends, here and below.
    looking = startOfCommand({ interactive, quiet: verb === "help" || WITHOUT_NOTICE.has(verb) }).catch(() => undefined);
  });
  return async (failed) => {
    if (WITHOUT_NOTICE.has(program.args[0])) {
      return;
    }
    try {
      const notice = await (await import("./update-notice")).endOfCommand({ color, failed, interactive, looking });
      if (notice !== null) {
        io.err(`\n${notice}`);
      }
    } catch {
      // See above.
    }
  };
}

/** Whether `argv` asks for JSON, also when the rest of it makes no sense. What comes after `--` is for the command that `run` starts. */
function wantsJson(argv: string[]): boolean {
  const dashes = argv.indexOf("--");
  return argv.slice(0, dashes === -1 ? undefined : dashes).includes("--json");
}

/**
 * Run one invocation; never rejects — every outcome is an exit code. With --json, stdout gets one object whatever happens:
 * the result, or `{error, code, refused}` when there is none.
 */
export async function runCli(argv: string[], given: Io = defaultIo()): Promise<number> {
  let hasResult = false;
  const io: Io = {
    ...given,
    // The reader of JSON is a program, also when that runs in a terminal: nothing moves there, and nobody is asked.
    ...(wantsJson(argv) && { choose: undefined, confirm: refuseToAsk, interactive: false, loading: undefined }),
    out(line) {
      hasResult = true;
      given.out(line);
    },
  };
  /** Says why there is no result, and gives the code to exit with. */
  const fail = (message: string, code: ErrorCode, refused: boolean): number => {
    if (wantsJson(argv) && !hasResult) {
      io.out(JSON.stringify({ error: message, code, refused }));
    }
    return refused ? 2 : 1;
  };
  /** Prints what went wrong, and gives the code to exit with. */
  const explain = async (error: unknown): Promise<number> => {
    if (error instanceof CommanderError) {
      // Help and --version exit through here too (exitCode 0); usage errors are 2, and commander has printed them.
      if (error.exitCode === 0) {
        return 0;
      }
      const message = error.code === "commander.help" ? "that command is not complete: see its --help" : `${error.message}\n`;
      return fail(
        withAdvice(program, message)
          .trim()
          .replace(/^error: /, ""),
        "USAGE",
        true
      );
    }
    if (error instanceof ExitWithError) {
      return error.code;
    }
    // It can quote what is in a database, which must not steer the terminal.
    const { escaped } = await import("./output/text");
    const message = messageOf(error).split("\n").map(escaped).join("\n");
    io.err(`error: ${message}`);
    return fail(message, codeOf(error), isRefusalError(error));
  };
  const program = buildProgram(io);
  const noticeAtTheEnd = noticeUpdates(program, io);
  try {
    if (runsWithoutDashes(argv)) {
      throw new RefusalError("put -- before the command: branchkit run -- npm run dev", { code: "USAGE" });
    }
    await program.parseAsync(argv, { from: "user" });
    await noticeAtTheEnd(false);
    return 0;
  } catch (error) {
    // The step that failed never says that it is done.
    io.loading?.(null);
    const code = await explain(error);
    if (code !== 0) {
      await noticeAtTheEnd(true);
    }
    return code;
  }
}

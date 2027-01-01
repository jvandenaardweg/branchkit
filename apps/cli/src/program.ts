/**
 * The command tree (commander): argv → verb routing, help, and the exit-code
 * contract the desktop-bundled CLI also uses — 0 success, 1 operation failed,
 * 2 usage error or guard refusal.
 */
import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";

import { codeOf, type ErrorCode, isRefusalError, messageOf, RefusalError } from "@branchkit/core/errors";
import { Command, CommanderError, InvalidArgumentError, Option } from "commander";

import type { ConfigChanges } from "./commands/config";
import type { InitOptions } from "./commands/init/init";
import type { MergeOptions } from "./commands/merge";
import type { UninstallOptions } from "./commands/uninstall";
import { commandPage, helpList } from "./help";
import { folderOf, type Globals, type Io, print } from "./io";
import { busy, movingLine, waitingLines } from "./output/loading";
import { isYes, yesNoText } from "./output/question";
import { messageText } from "./output/result-text";
import { painter } from "./output/text-width";
import { sayWhenStopped } from "./stopped";
import { systemName, VERSION } from "./version";
import { insteadOf, insteadOfCheckpoint, nearestVerb, understood } from "./words";

/** Ends a command with a code of its own, when there is nothing more to print. */
class ExitWithError extends Error {
  override readonly name = "ExitWithError";
  readonly code: number;

  constructor(code: number) {
    super(`exited with code ${code}`);
    this.code = code;
  }
}

const namesOf = (command: Command): string[] => [command.name(), ...command.aliases()];

/** The command that `verb` runs. */
const commandOf = (program: Command, verb: string): Command | undefined =>
  program.commands.find((command) => namesOf(command).includes(verb));

/** The same for `words`, as far as they name commands: `checkpoint save x` is `checkpoint save`. */
function commandAt(program: Command, words: string[]): Command | undefined {
  const verb = commandOf(program, words[0]);

  return verb && (commandOf(verb, words[1]) ?? verb);
}

/** For an option of a verb that was typed as a word, which then is taken for the name of a branch; null when it is none. */
function meantOption(program: Command): string | null {
  const [verb, word] = program.args;

  if (["merge", "promote", "sync"].includes(verb) && ["list", "undo"].includes(word)) {
    return word === "undo"
      ? "`branchkit undo` takes the last merge, sync or promote back"
      : "`branchkit undo --list` shows which merges and syncs can be undone";
  }

  const option = commandOf(program, verb)?.options.find(
    ({ hidden, long, optional, required }) => long === `--${word}` && !(hidden || optional || required)
  );

  return option === undefined ? null : `As an option it is \`branchkit ${verb} ${option.long}\``;
}

function unknownVerbText(program: Command, typed: string[]): string {
  const verbs = program.commands.flatMap(namesOf);
  const instead = insteadOf(typed, verbs);
  const meant = instead === null ? nearestVerb(typed[0], verbs) : null;
  const guess = meant === null ? "" : ` — did you mean \`${meant}\`?`;
  const error = `error: unknown command '${typed[0]}'${guess} (\`branchkit help\` lists the commands)`;

  return instead === null ? error : `${error}\n${instead}`;
}

/** Commander's `error`, with what to do instead for a word that is no verb here, and for a branch after a verb that takes none. */
function withAdvice(program: Command, error: string): string {
  const [typed] = program.args;

  if (typed === undefined || typed.startsWith("-")) {
    return error;
  }

  // Of `checkout -b x` commander only says that there is no `-b`.
  if (error.startsWith("error: unknown option") && commandOf(program, typed) === undefined) {
    return unknownVerbText(program, program.args);
  }

  if (typed === "config" && /^error: (?:too many arguments|missing required argument)/.test(error)) {
    return `${error}\`branchkit config set auto-prune on\` changes a setting, and the other one is shared-ids. \`branchkit config\` shows them all`;
  }

  if (typed === "checkpoint" && error.startsWith("error: unknown command")) {
    return `${error}${insteadOfCheckpoint(program.args[1])}`;
  }

  // After `save`, `restore` and `rm` comes the name of the checkpoint, so the branch is an option there.
  if (typed === "checkpoint" && error.startsWith("error: too many arguments") && program.args[1] !== "ls") {
    return `${error}For the database of another branch: \`branchkit checkpoint ${program.args[1]} <name> --worktree <branch>\``;
  }

  return error;
}

/** The answer of a command that has to ask first, where nobody can: what it would do is then in the message. */
const refuseToAsk = (prompt: string, _question?: string, flags?: string): Promise<never> =>
  Promise.reject(new RefusalError(`nothing is done yet. ${prompt} Ask first, then pass ${flags ?? "--yes"}`, { code: "NEEDS_YES" }));

/** `plain`: without a color, also on a terminal. */
export function defaultIo({ plain = false } = {}): Io {
  const wantsColor = !(plain || process.env.NO_COLOR);
  const color = process.stdout.isTTY && wantsColor;
  // On its own: the result can go to a file while what went wrong is still on the terminal, and the other way around.
  const paintMessage = painter(process.stderr.isTTY && wantsColor);
  const moving = movingLine(process.stderr, color);
  // An empty line sets questions apart from what is above and below them; there is none between two of them.
  let isAfterAnswer = false;
  let isAfterEmpty = false;

  const printOn = (stream: NodeJS.WriteStream, line: string): void =>
    moving.print(() => {
      if (isAfterAnswer) {
        process.stderr.write("\n");
        isAfterAnswer = false;
      }

      stream.write(`${line}\n`);
      isAfterEmpty = line === "" || line.endsWith("\n");
    });

  return {
    async choose(title, notes, choices, initial) {
      try {
        return await (await import("./commands/init/screen")).chooseInline(this, title, notes, choices, initial);
      } finally {
        isAfterAnswer = true;
      }
    },
    color,
    // 0 where nobody gave the terminal a size, as in `docker run -t` from a script.
    columns: process.stdout.isTTY ? process.stdout.columns || 80 : undefined,
    async confirm(prompt, question, flags, enterIsYes = false) {
      if (!process.stdin.isTTY) {
        return refuseToAsk(prompt, question, flags);
      }

      const rl = createInterface({ input: process.stdin, output: process.stderr });

      try {
        if (!(isAfterAnswer || isAfterEmpty)) {
          process.stderr.write("\n");
        }

        const whole = [prompt, question ?? "Continue?"].filter(Boolean).join(" ");
        const answer = await rl.question(`${yesNoText(whole, painter(color), enterIsYes)} `);

        isAfterAnswer = true;

        return isYes(answer, enterIsYes);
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
    err: (line) => printOn(process.stderr, messageText(line, paintMessage)),
    interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    // Both: a pager or a file gets the result, and the line would run through the pager's screen.
    loading: process.stdout.isTTY && process.stderr.isTTY ? moving.show : undefined,
    out: (line) => printOn(process.stdout, line),
    waiting: waitingLines((line) => printOn(process.stderr, line)),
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
      const typed = (args.at(-1) as Command).optsWithGlobals<Globals>();
      const globals = typed.worktree === undefined ? typed : await (await import("./named-branch")).withFolder(typed, typed.worktree);
      const code = await body(globals, ...(args.slice(0, -1) as A));

      if (typeof code === "number" && code !== 0) {
        throw new ExitWithError(code);
      }
    };

  program
    .name("branchkit")
    .option("-v, --version", "print the version")
    .option("--worktree <branch>", "work on another branch, by name or folder")
    .option("--json", "print one JSON object")
    .option("-y, --yes", "don't ask before data is dropped or replaced")
    .option("--url <url>", "use this database as the base")
    .option("--allow-remote", "accept a base on another computer")
    .exitOverride()
    .configureOutput({
      getOutHasColors: () => io.color,
      // Not commander's own, which takes a terminal without a size for one of 0 columns.
      getOutHelpWidth: () => io.columns ?? 80,
      outputError: (text, write) => write(withAdvice(program, text)),
      writeErr: (text) => io.err(text.trimEnd()),
      writeOut: (text) => io.out(text.trimEnd()),
    })
    .configureHelp({
      formatHelp: (command, helper) => (command === program ? helpList() : commandPage(command, helper)),
      showGlobalOptions: true,
    })
    // Not commander's own `version`, which would need the text at every launch.
    .on("option:version", () => {
      // Only the number for a script. `update` of every release compares that too, before it installs the next one.
      io.out(io.columns === undefined ? VERSION : `${VERSION} (${systemName()})`);

      throw new ExitWithError(0);
    });

  program
    .command("init")
    .description(
      "set up this project, once: the base (your dev database), the env file and the first copy. Asks on a terminal, and takes options elsewhere"
    )
    // Not --env-file: node takes that flag for itself, even after the script name.
    .option("--env-path <path>", "the env file to write in each worktree, e.g. .env.local (default: the one it finds)")
    .option("--env-key <name>", "the variable in it (default: DATABASE_URL)")
    .option("--no-snapshot", "leave the first copy to the first `new`")
    .action(
      run<[InitOptions]>(async (globals, opts) => {
        await (await import("./commands/init/init")).runInit(globals, io, opts);
      })
    );

  program
    .command("new [branch]")
    .description("give a branch its own database, and point the env file of its folder to it. Git makes the branch itself")
    .option("--about <text>", "what the branch is for, in quotes; `ls` shows it")
    .option("--from <branch>", "copy another branch's database; briefly disconnects its apps")
    .option("--fresh", "copy all of the base again first, not only what changed")
    .action(
      run<[string | undefined, { about?: string; fresh?: boolean; from?: string }]>(async (globals, branch, opts) =>
        (await import("./commands/new")).runNew(globals, io, branch, opts)
      )
    );

  program
    .command("use-base [branch]")
    .description("stay on the base, without a copy, and remember that. `new` changes it later")
    .action(run<[string | undefined]>(async (globals, branch) => (await import("./commands/use-base")).runUseBase(globals, io, branch)));

  program
    .command("run")
    .description(
      "start your app on the branch's database, e.g. `branchkit run npm run dev`. A worktree without one asks first. In the folder you cloned it uses the base, with a warning"
    )
    .argument("<command...>")
    .action(run<[string[]]>(async (globals, command) => (await import("./commands/run")).runRun(globals, io, command)));

  program
    .command("env [branch]")
    .description('print the database variables of a branch for a shell, as in `eval "$(branchkit env)"`')
    .action(run<[string | undefined]>(async (globals, branch) => (await import("./commands/run")).runEnv(globals, io, branch)));

  const toSeconds = (value: string): number => {
    const seconds = Number(value);

    if (!(seconds > 0)) {
      throw new InvalidArgumentError("give a number of seconds, e.g. 30");
    }

    return seconds;
  };

  program
    .command("status [branch]")
    .description(
      "show which database a branch uses, what it was copied from, its migrations, the database its app really has open and its checkpoints"
    )
    .option("--wait <seconds>", "wait this long for an app to connect, and fail unless it uses the branch's database", toSeconds)
    .action(
      run<[string | undefined, { wait?: number }]>(async (globals, branch, opts) =>
        (await import("./commands/status")).runStatus(globals, io, branch, opts)
      )
    );

  // Of versions before `status --wait`: scripts and notes for agents have this.
  program
    .command("check [branch]", { hidden: true })
    .description("ask Postgres which database the apps running on a branch really use; fails unless it is the one chosen for that branch")
    .option("--wait <seconds>", "wait this long for an app to connect", toSeconds)
    .action(
      run<[string | undefined, { wait?: number }]>(async (globals, branch, opts) =>
        (await import("./commands/check")).runCheck(globals, io, branch, opts)
      )
    );

  program
    .command("diff [branch] [table] [id...]")
    .description(
      "show what differs from the base: which tables, what in one table, or what in one row. `merge <branch> --dry-run` shows only what the branch itself changed"
    )
    .option("--table <name>", "the table, when a branch has the same name")
    .action(
      run<[string | undefined, string | undefined, string[], { table?: string }]>(async (globals, first, second, rest, opts) =>
        (await import("./commands/diff")).runDiff(
          globals,
          io,
          [first, second, ...rest].filter((name) => name !== undefined),
          opts
        )
      )
    );

  const collect = (value: string, all: string[] = []): string[] => [...all, value];
  const onOff = (flags: string): Option => new Option(flags).choices(["on", "off"]).hideHelp();
  const showConfig = run<[ConfigChanges]>(async (globals, opts) => (await import("./commands/config")).runConfig(globals, io, opts));

  const config = program
    .command("config")
    .description("show the settings, and where each one comes from")
    // How versions up to 0.7.0 had what is `set` and `share` below: scripts and notes for agents have these.
    .addOption(onOff("--auto-prune <on|off>"))
    .addOption(onOff("--shared-ids <on|off>"))
    .addOption(new Option("--share").hideHelp())
    .action(showConfig);

  // Commander takes those also after `set` and `share`, which know nothing of them.
  config.hook("preSubcommand", () => {
    const old = config.options.find((option) => config.getOptionValue(option.attributeName()) !== undefined);

    if (old !== undefined) {
      program.error(`error: \`config\` takes one change at a time: leave ${old.long} out`, { exitCode: 2 });
    }
  });

  config.command("show").description("the same as `branchkit config`").action(showConfig);

  config
    .command("set <setting> <value>")
    .summary("turn `auto-prune` or `shared-ids` on or off")
    .description(
      "turn a setting on or off. With `auto-prune`, `new` drops the databases of branches and worktrees that have been gone for 7 days. With `shared-ids`, which is experimental, new branch databases take the ids of new rows from the base. `init` changes the rest"
    )
    .action(
      run<[string, string]>(async (globals, setting, value) => {
        const { changeOf, runConfig } = await import("./commands/config");

        await runConfig(globals, io, changeOf(setting, value));
      })
    );

  config
    .command("share")
    .description("put the variable, the env file and the tables that `merge` skips in branchkit.json, for you to commit")
    .action(run(async (globals) => (await import("./commands/config")).runConfig(globals, io, { share: true })));

  program
    .command("ls")
    .alias("tree")
    .argument("[word...]", "only branches with all of these words in their name, description, pull request, migrations or commits")
    .description("show every branch and its database, with what it is about, its size and its migrations")
    .action(run<[string[]]>(async (globals, words) => (await import("./commands/ls")).runLs(globals, io, words)));

  program
    .command("describe")
    .usage('[branch] "<text>"')
    .argument("<words...>", "another branch if you want, then the text in quotes; an empty text takes it away")
    .description("say what a branch is for. `ls` shows it instead of the title of the pull request or the first commit")
    .action(run<[string[]]>(async (globals, words) => (await import("./commands/describe")).runDescribe(globals, io, words)));

  // How versions before `undo` took back what they did: scripts and notes for agents have these.
  const oldUndo = (): Option => new Option("--undo").hideHelp();

  for (const [verb, description] of [
    [
      "sync",
      "bring the base's changes into a branch, and keep what the branch changed. Experimental. Asks first, and `undo` takes it back",
    ],
    ["merge", "bring a branch's changes into the base, and keep the rest of it. Experimental. Asks first, and `undo` takes it back"],
  ] as const) {
    program
      .command(`${verb} [branch]`)
      .description(description)
      .option("--take <side>", "who wins a conflict: base or branch, products=base for one table, products:1=branch for one row", collect)
      .option("--dry-run", "only show what it would do")
      .option("--plan <code>", "do only what was shown with this code, and stop when that changed since")
      .addOption(oldUndo())
      .addOption(new Option("--list").hideHelp())
      .option("--skip <tables>", "leave these alone, e.g. audit,sessions", collect)
      .action(
        run<[string | undefined, MergeOptions]>(async (globals, name, opts) => {
          const { runMerge, runSync } = await import("./commands/merge");

          return (verb === "sync" ? runSync : runMerge)(globals, io, name, opts);
        })
      );
  }

  program
    .command("reset [branch]")
    .description("start again with a fresh copy of the base. Drops what the branch's database has now, and asks first")
    .option("--fresh", "copy all of the base again first, not only what changed")
    .option("--even-if-used", "with --yes, also when another clone of the repo still uses it")
    .action(
      run<[string | undefined, { evenIfUsed?: boolean; fresh?: boolean }]>(async (globals, branch, opts) =>
        (await import("./commands/reset")).runReset(globals, io, branch, opts)
      )
    );

  program
    .command("promote [branch]")
    .description("replace the whole base with a copy of a branch's database, after a backup. Asks first, and `undo` takes it back")
    .addOption(oldUndo())
    .action(
      run<[string | undefined, { undo?: boolean }]>(async (globals, branch, opts) =>
        (await import("./commands/promote")).runPromote(globals, io, branch, opts)
      )
    );

  program
    .command("undo [branch]")
    .description(
      "take back the last merge, sync or promote of a branch, or on the main branch the last merge or promote of any. Says which one it is, and asks first"
    )
    .option("--list", "only show what can be undone")
    .action(
      run<[string | undefined, { list?: boolean }]>(async (globals, branch, opts) =>
        (await import("./commands/undo")).runUndo(globals, io, branch, opts)
      )
    );

  program
    .command("rm [branch]")
    .description("drop a branch's database and its checkpoints. Asks first. The branch itself stays")
    .option("--even-if-used", "with --yes, also when another clone of the repo still uses it")
    .action(
      run<[string | undefined, { evenIfUsed?: boolean }]>(async (globals, branch, opts) =>
        (await import("./commands/rm")).runRm(globals, io, branch, opts)
      )
    );

  program
    .command("prune")
    .argument("[database...]", "only these, by the names it shows")
    .description(
      "drop the databases of branches and worktrees that are gone, with their checkpoints, and what a stopped command left. Shows them, and asks first"
    )
    .option("--dry-run", "only show them")
    .action(
      run<[string[], { dryRun?: boolean }]>(async (globals, databases, opts) =>
        (await import("./commands/prune")).runPrune(globals, io, databases, opts)
      )
    );

  const checkpoint = program.command("checkpoint").description("save a branch's database, and go back to a save");

  checkpoint
    .command("save <name>")
    .description("save the database; briefly disconnects your app")
    .action(run<[string]>(async (globals, name) => (await import("./commands/checkpoint")).runCheckpointSave(globals, io, name)));

  checkpoint
    .command("restore <name>")
    .description("go back to a save, and lose what came after. Asks first")
    .action(run<[string]>(async (globals, name) => (await import("./commands/checkpoint")).runCheckpointRestore(globals, io, name)));

  checkpoint
    .command("ls [branch]")
    .description("show the saves")
    .action(
      run<[string | undefined]>(async (globals, branch) => (await import("./commands/checkpoint")).runCheckpointLs(globals, io, branch))
    );

  checkpoint
    .command("rm <name>")
    .description("drop a save")
    .action(run<[string]>(async (globals, name) => (await import("./commands/checkpoint")).runCheckpointRm(globals, io, name)));

  for (const [verb, description] of [
    ["protect", "keep a branch's database from being dropped or replaced"],
    ["unprotect", "let a branch's database be dropped or replaced again"],
  ] as const) {
    program
      .command(`${verb} [branch]`)
      .description(description)
      .action(
        run<[string | undefined]>(async (globals, name) =>
          (await import("./commands/protect")).runProtect(globals, io, name, verb === "protect")
        )
      );
  }

  const hook = program.command("hook").description("let the env file follow when you switch branches in the folder you cloned");

  const changeHook = (change: "installHook" | "removeHook") =>
    run(async (globals) => {
      const said = await (await import("./git-hook"))[change](folderOf(globals));

      print(globals, io, { message: said }, said);
    });

  hook.command("install").description("add the git hook to this repository").action(changeHook("installHook"));
  hook.command("remove").description("take the git hook out again").action(changeHook("removeHook"));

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
    .description("print the guide for AI agents")
    .action(async () => io.out((await import("./skill")).skillMarkdown().trimEnd()));

  skill
    .command("install")
    .description("install the guide for Claude Code, Codex, OpenCode, Grok Build, Antigravity and GitHub Copilot")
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
    .description("get the newest version, and show what changed. Asks first when something no longer works as it did")
    .option("--check", "only show what a newer version changes, or else what the last update brought")
    .action(run<[{ check?: boolean }]>(async (globals, opts) => (await import("./commands/update")).runUpdate(globals, io, opts)));

  program
    .command("uninstall")
    .description(
      "drop every database that Branchkit made for this project, and take out its setup. Shows them and asks first, then asks whether to remove Branchkit itself. The base and your env files stay"
    )
    .option("--everything", "remove Branchkit itself too; on a terminal it asks about that")
    .option("--keep-databases", "only remove the setup, without connecting to Postgres")
    .option("--dry-run", "only show what it would remove")
    .action(run<[UninstallOptions]>(async (globals, opts) => (await import("./commands/uninstall")).runUninstall(globals, io, opts)));

  // `update --check` shows this too. With a version it is what the notice about breaking changes names.
  program
    .command("changelog", { hidden: true })
    .description("show what the last update of Branchkit brought, or what changed in every version after the one you name")
    .argument("[version]", "a version you had before, e.g. 0.1.1", (value) => {
      const [, version] = /^v?(\d+\.\d+\.\d+)$/.exec(value) ?? [];

      if (version === undefined) {
        throw new InvalidArgumentError("give a version, e.g. 0.1.1");
      }

      return version;
    })
    .action(
      run<[string | undefined]>(async (globals, version) => (await import("./commands/changelog")).runChangelog(globals, io, version))
    );

  program
    .command("feedback")
    .description("write a GitHub issue and open it in your browser. You submit it there")
    // One argument: of an unquoted text, `--yes` or `--json` would be taken as branchkit's own.
    .argument("[message]", 'what you want to say, in quotes, e.g. "diff is slow"')
    .action(
      run<[string | undefined]>(async (globals, message) => {
        await (await import("./commands/feedback")).runFeedback(globals, io, message);
      })
    );

  const unknownVerb = (...typed: string[]): never =>
    program.error(unknownVerbText(program, typed), { code: "commander.unknownCommand", exitCode: 2 });

  // Its own command: the root's action leaves commander's implicit one out, and that one answers a mistyped verb with the whole help.
  program
    .command("help [command...]")
    .description("show help, for one command when it is named")
    .action((words: string[]) => {
      const verb = words.length === 0 ? program : commandAt(program, understood(words).argv);

      return verb ? verb.help() : unknownVerb(...words);
    });

  // Bare `branchkit`: the list to move through and act on — or, off a terminal or with --json, plain `ls`.
  // Set after the verbs so they do not inherit allowExcessArguments: excess arguments reach this
  // action only as a mistyped verb, which keeps commander's own message.
  program.allowExcessArguments(true).action(
    run(async (globals) => {
      if (program.args.length > 0) {
        unknownVerb(...program.args);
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
        await (await import("./commands/ls")).runLs(globals, io);
      }
    })
  );

  return program;
}

/**
 * Verbs that neither look for an update nor end with a line about one: the view and `update` do that themselves, what `run`
 * started had the last word, `hook` speaks in the middle of a git command, `feedback` sends nothing, and after `uninstall` there
 * is nothing to update.
 */
const WITHOUT_NOTICE = new Set([undefined, "changelog", "feedback", "hook", "run", "uninstall", "update"]);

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
export async function runCli(typed: string[], given: Io = defaultIo({ plain: wantsJson(typed) })): Promise<number> {
  const { argv, note } = understood(typed);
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
    const { escapedLines } = await import("./output/text");
    const option = isRefusalError(error) && ["NO_DATABASE", "NOT_FOUND"].includes(codeOf(error)) ? meantOption(program) : null;
    const message = escapedLines([messageOf(error), ...(option === null ? [] : [option])].join("\n"));

    io.err(`error: ${message}`);

    return fail(message, codeOf(error), isRefusalError(error));
  };

  const program = buildProgram(io);
  const noticeAtTheEnd = noticeUpdates(program, io);
  const stopListening = sayWhenStopped(io);

  try {
    if (note !== null) {
      io.err(note);
    }

    await program.parseAsync(argv, { from: "user" });
    await noticeAtTheEnd(false);

    return 0;
  } catch (error) {
    // The step that failed never says that it is done.
    busy(io, null);
    const code = await explain(error);

    if (code !== 0) {
      await noticeAtTheEnd(true);
    }

    return code;
  } finally {
    stopListening();
  }
}

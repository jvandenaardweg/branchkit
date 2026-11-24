/**
 * The branchkit command tree (commander). This module owns argv → command
 * routing, help text, and the exit-code contract; the commands themselves live
 * in ./commands (worktree-targeted) and ./commands-server (project-targeted).
 *
 * Exit codes: 0 success, 1 operation failed, 2 usage error or guard refusal
 * (missing --yes off a TTY, absent pg tools, core "refusing to …" guards).
 */
import { Command, CommanderError } from "commander";

// Command modules are loaded lazily inside each .action(): they pull in the pg
// driver, core's ops/data-diff engines, and the integration templates — tens of
// ms of module evaluation that `--version` and help must not pay on every
// git-hook invocation. Type-only imports are erased at compile time.
import type { CommandDeps } from "./commands-base";
import { HOOK_TOOLS_LABEL } from "./hook-tools";
import { type CliIo, createEventRenderer, defaultIo, type EventRenderer, exitCodeForError } from "./output";

type Commands = typeof import("./commands");
type ServerCommands = typeof import("./commands-server");
type HookCommands = typeof import("./commands-hooks");

// Injected by build-cli.mjs (esbuild define) in the shipped bundle; dev runs show
// "dev". Only one arm can ever execute per build, so the ternary is uncoverable.
declare const __BRANCHKIT_VERSION__: string | undefined;
/* v8 ignore next */
const VERSION = typeof __BRANCHKIT_VERSION__ === "string" ? __BRANCHKIT_VERSION__ : "dev";

/**
 * Wrap a command body with the event renderer's lifecycle so a spinner can
 * never outlive the run and a failed step line settles as ✗ before the error
 * prints. The body receives the renderer's onEvent to thread into the context.
 */
function act(io: CliIo, body: (renderer: EventRenderer) => Promise<void>): () => Promise<void> {
  return async () => {
    const renderer = createEventRenderer(io);
    let ok = false;
    try {
      await body(renderer);
      ok = true;
    } finally {
      renderer.finish(ok);
    }
  };
}

export function buildProgram(deps?: CommandDeps, io: CliIo = defaultIo()): Command {
  const program = new Command();
  const print = (line: string): void => io.writeOut(line);
  // Injected deps (tests) win; otherwise DEFAULT_DEPS comes from the lazily
  // loaded base module so building/routing the program never evaluates it.
  const resolveDeps = async (): Promise<CommandDeps> => deps ?? (await import("./commands-base")).DEFAULT_DEPS;
  const commands = async (): Promise<{ cmds: Commands; deps: CommandDeps }> => {
    const [cmds, d] = await Promise.all([import("./commands"), resolveDeps()]);
    return { cmds, deps: d };
  };
  const serverCommands = async (): Promise<{ cmds: ServerCommands; deps: CommandDeps }> => {
    const [cmds, d] = await Promise.all([import("./commands-server"), resolveDeps()]);
    return { cmds, deps: d };
  };
  const hookCommands = async (): Promise<{ cmds: HookCommands; deps: CommandDeps }> => {
    const [cmds, d] = await Promise.all([import("./commands-hooks"), resolveDeps()]);
    return { cmds, deps: d };
  };

  program
    .name("branchkit")
    .description(
      "Database branches for git worktrees — every branch gets its own Postgres database, cloned instantly from a snapshot of your dev data. Docker-free, app-bundled."
    )
    .version(VERSION, "-V, --version", "print the CLI version")
    .exitOverride()
    .showSuggestionAfterError(true)
    // An option belongs to the command it follows. Without this, the `backup`
    // parent (whose default action shares --repo/--url/--json with its
    // subcommands) greedily consumes those flags out of `backup list --repo …`,
    // and the subcommand's action sees only defaults — silently ignoring them.
    .enablePositionalOptions()
    .configureOutput({
      writeErr: (text) => io.writeErr(text),
      writeOut: (text) => io.writeOut(text.replace(/\n$/, "")),
    });

  const worktreeArgs = (cmd: Command, destructive: boolean): Command => {
    cmd
      .argument("[branch]", "branch to derive the database name from (default: the worktree's checked-out branch)")
      .option("--worktree <path>", "target worktree directory (default: the current directory)")
      .option("--url <postgres-url>", "connection string (default: $DATABASE_URL, then the primary checkout's .env)")
      .option("--json", "emit machine-readable JSON on stdout", false);
    if (destructive) {
      cmd.option("--yes", "skip the confirmation prompt (required off a TTY)", false);
    }
    return cmd;
  };

  const serverArgs = (cmd: Command, destructive: boolean): Command => {
    cmd
      .option("--repo <dir>", "managed repository (default: the current directory)")
      .option("--url <postgres-url>", "connection string (default: $DATABASE_URL, then the primary checkout's .env)")
      .option("--json", "emit machine-readable JSON on stdout", false);
    if (destructive) {
      cmd.option("--yes", "skip the confirmation prompt (required off a TTY)", false);
    }
    return cmd;
  };

  program
    .command("ensure")
    .description("provision this worktree's database (idempotent) and write its connection into the env file")
    .requiredOption("--worktree <path>", "target worktree directory")
    .option("--url <postgres-url>", "connection string (default: $DATABASE_URL, then the primary checkout's .env)")
    .option("--json", "emit machine-readable JSON on stdout", false)
    .action((opts) =>
      act(io, async (renderer) => {
        const { cmds, deps: d } = await commands();
        await cmds.runEnsure({ json: opts.json, onEvent: renderer.onEvent, url: opts.url, worktree: opts.worktree }, d, print);
      })()
    );

  worktreeArgs(program.command("create"), true)
    .description("drop + re-clone this worktree's database from the snapshot (destructive)")
    .action((branch, opts) =>
      act(io, async (renderer) => {
        const { cmds, deps: d } = await commands();
        await cmds.runCreate(
          { branch, json: opts.json, onEvent: renderer.onEvent, url: opts.url, worktree: opts.worktree, yes: opts.yes },
          d,
          print
        );
      })()
    );

  worktreeArgs(program.command("drop"), true)
    .description("drop this worktree's database (refused while pinned)")
    .action((branch, opts) =>
      act(io, async (renderer) => {
        const { cmds, deps: d } = await commands();
        await cmds.runDrop(
          { branch, json: opts.json, onEvent: renderer.onEvent, url: opts.url, worktree: opts.worktree, yes: opts.yes },
          d,
          print
        );
      })()
    );

  worktreeArgs(program.command("promote"), true)
    .description("replace base + snapshot with this branch's database (base is backed up first)")
    .option(
      "--fetch",
      "run `git fetch origin` first so origin state is current (may prompt for credentials on a TTY; never prompts and is time-bounded off one)",
      false
    )
    .action((branch, opts) =>
      act(io, async (renderer) => {
        const { cmds, deps: d } = await commands();
        await cmds.runPromote(
          { branch, fetch: opts.fetch, json: opts.json, onEvent: renderer.onEvent, url: opts.url, worktree: opts.worktree, yes: opts.yes },
          d,
          print
        );
      })()
    );

  worktreeArgs(program.command("status"), false)
    .description("this worktree's database + migration drift (same verdict the app shows)")
    .option("--data", "also compare table data against base (scans both databases)", false)
    .option(
      "--fetch",
      "run `git fetch origin` first so origin state is current (may prompt for credentials on a TTY; never prompts and is time-bounded off one)",
      false
    )
    .action((branch, opts) =>
      act(io, async (renderer) => {
        const { cmds, deps: d } = await commands();
        await cmds.runStatus(
          {
            branch,
            data: opts.data,
            fetch: opts.fetch,
            json: opts.json,
            onEvent: renderer.onEvent,
            url: opts.url,
            worktree: opts.worktree,
          },
          d,
          print
        );
      })()
    );

  program
    .command("removed")
    .description("handle a removed worktree: drop its database (if the project opted into auto-drop) or mark it for sweeping")
    .requiredOption("--worktree <path>", "the removed worktree's directory")
    .option("--repo <dir>", "managed repository (needed when the directory is already gone)")
    .option("--url <postgres-url>", "connection string (default: $DATABASE_URL, then the primary checkout's .env)")
    .option("--json", "emit machine-readable JSON on stdout", false)
    .action((opts) =>
      act(io, async (renderer) => {
        const { cmds, deps: d } = await commands();
        await cmds.runRemoved(
          { json: opts.json, onEvent: renderer.onEvent, repo: opts.repo, url: opts.url, worktree: opts.worktree },
          d,
          print
        );
      })()
    );

  program
    .command("list")
    .description("list this project's worktree databases with provenance tags")
    .option("--repo <dir>", "managed repository (default: the current directory)")
    .option("--worktree <path>", "resolve the project from a worktree directory instead")
    .option("--url <postgres-url>", "connection string (default: $DATABASE_URL, then the primary checkout's .env)")
    .option("--json", "emit machine-readable JSON on stdout", false)
    .action((opts) =>
      act(io, async (renderer) => {
        const { cmds, deps: d } = await commands();
        await cmds.runList(
          { json: opts.json, onEvent: renderer.onEvent, repo: opts.repo, url: opts.url, worktree: opts.worktree },
          d,
          print
        );
      })()
    );

  serverArgs(program.command("refresh"), false)
    .description("rebuild the snapshot from base (needs the app-bundled pg tools)")
    .action((opts) =>
      act(io, async (renderer) => {
        const { cmds, deps: d } = await serverCommands();
        await cmds.runRefresh({ json: opts.json, onEvent: renderer.onEvent, repo: opts.repo, url: opts.url }, d, print);
      })()
    );

  const backup = program.command("backup").description("back up base, and list/drop/restore backups");
  serverArgs(backup, false).action((opts) =>
    act(io, async (renderer) => {
      const { cmds, deps: d } = await serverCommands();
      await cmds.runBackup({ json: opts.json, onEvent: renderer.onEvent, repo: opts.repo, url: opts.url }, d, print);
    })()
  );
  serverArgs(backup.command("list"), false)
    .description("list backup databases, newest first")
    .action((opts) =>
      act(io, async (renderer) => {
        const { cmds, deps: d } = await serverCommands();
        await cmds.runBackupList({ json: opts.json, onEvent: renderer.onEvent, repo: opts.repo, url: opts.url }, d, print);
      })()
    );
  serverArgs(backup.command("drop"), true)
    .description("drop a backup database (refuses non-backup names)")
    .argument("<name>", "backup database name")
    .action((name, opts) =>
      act(io, async (renderer) => {
        const { cmds, deps: d } = await serverCommands();
        await cmds.runBackupDrop(
          { json: opts.json, name, onEvent: renderer.onEvent, repo: opts.repo, url: opts.url, yes: opts.yes },
          d,
          print
        );
      })()
    );
  serverArgs(backup.command("restore"), true)
    .description("restore a backup over base + snapshot (current base is preserved as a new backup first)")
    .argument("<name>", "backup database name")
    .action((name, opts) =>
      act(io, async (renderer) => {
        const { cmds, deps: d } = await serverCommands();
        await cmds.runBackupRestore(
          { json: opts.json, name, onEvent: renderer.onEvent, repo: opts.repo, url: opts.url, yes: opts.yes },
          d,
          print
        );
      })()
    );

  serverArgs(program.command("orphans"), false)
    .description("list worktree databases whose worktree/branch is gone")
    .action((opts) =>
      act(io, async (renderer) => {
        const { cmds, deps: d } = await serverCommands();
        await cmds.runOrphans({ json: opts.json, onEvent: renderer.onEvent, repo: opts.repo, url: opts.url }, d, print);
      })()
    );

  serverArgs(program.command("sweep"), true)
    .description("drop all orphaned worktree databases (protected ones are skipped)")
    .action((opts) =>
      act(io, async (renderer) => {
        const { cmds, deps: d } = await serverCommands();
        await cmds.runSweep({ json: opts.json, onEvent: renderer.onEvent, repo: opts.repo, url: opts.url, yes: opts.yes }, d, print);
      })()
    );

  program
    .command("hook")
    .description("print the hook config snippet for a tool")
    .argument("<tool>", HOOK_TOOLS_LABEL)
    .action(async (tool) => {
      const { cmds } = await hookCommands();
      print(cmds.hookSnippet(tool));
    });

  program
    .command("claude-create")
    .description("Claude Code WorktreeCreate hook body (JSON on stdin; echoes the new worktree path)")
    .action(async () => {
      const { cmds, deps: d } = await hookCommands();
      await cmds.runClaudeCreate(await d.readStdin(), d, print);
    });

  program
    .command("claude-remove")
    .description("Claude Code WorktreeRemove hook body (JSON on stdin; never fails)")
    .action(async () => {
      const { cmds, deps: d } = await hookCommands();
      await cmds.runClaudeRemove(await d.readStdin(), d);
    });

  program
    .command("codex-setup")
    .description("Codex SessionStart hook body (JSON on stdin; provisions this worktree's database, never blocks a session)")
    .action(async () => {
      const { cmds, deps: d } = await hookCommands();
      await cmds.runCodexSetup(await d.readStdin(), d);
    });

  return program;
}

/** Parse + run one invocation; returns the process exit code (never throws). */
export async function runCli(argv: string[], deps?: CommandDeps, io: CliIo = defaultIo()): Promise<number> {
  const program = buildProgram(deps, io);
  try {
    if (argv.length === 0) {
      // A bare `branchkit` is a discovery gesture, not a mistake: full help, exit 0.
      program.outputHelp();
      return 0;
    }
    await program.parseAsync(argv, { from: "user" });
    return 0;
  } catch (error) {
    if (error instanceof CommanderError) {
      // Help/version "errors" are successful exits; genuine usage errors are 2.
      // Commander has already printed its message through configureOutput.
      return error.exitCode === 0 ? 0 : 2;
    }
    io.writeErr(`branchkit: ${error instanceof Error ? error.message : String(error)}\n`);
    return exitCodeForError(error);
  }
}

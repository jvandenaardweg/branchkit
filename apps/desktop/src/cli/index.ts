/**
 * pg-worktrees — Docker-free CLI over the same core operations the desktop app
 * runs, against the app-bundled pg binaries. Installed onto PATH as a shim by the
 * app ("Install command-line tool"); invoked by editor/agent worktree hooks.
 */
import { parseCliArgs } from "./args";
import { hookSnippet, runClaudeCreate, runClaudeRemove, runEnsure, runList, runRemoved } from "./commands";

const HELP = `pg-worktrees — database branches for git worktrees (Docker-free, app-bundled)

Usage:
  pg-worktrees ensure --worktree <path> [--url <postgres://…>] [--json]
      Provision the worktree's database branch (idempotent) and write its
      connection into the worktree's env file.
  pg-worktrees removed --worktree <path> [--repo <dir>]
      Handle a removed worktree: drop its database (if the project opted into
      auto-drop) or mark it for the app's orphan sweep.
  pg-worktrees list [--repo <dir>] [--json]
      List this project's worktree databases with provenance tags.
  pg-worktrees claude-create | claude-remove
      Claude Code WorktreeCreate/WorktreeRemove hook bodies (JSON on stdin).
  pg-worktrees hook <claude|cursor|conductor>
      Print the hook config snippet for a tool.

Connection resolution: --url, then $DATABASE_URL, then the DATABASE_URL line in
the primary checkout's .env. Project settings (naming, env target, policies) come
from the app's cli-projects.json export when present, else safe defaults.`;

async function readStdin(): Promise<string> {
  let data = "";
  for await (const chunk of process.stdin) {
    data += chunk;
  }
  return data;
}

function requireWorktree(worktree: string | undefined, command: string): string {
  if (!worktree) {
    throw new Error(`${command} requires --worktree <path>`);
  }
  return worktree;
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  switch (args.command) {
    case "ensure":
      await runEnsure({ worktree: requireWorktree(args.worktree, "ensure"), url: args.url, json: args.json });
      return;
    case "removed":
      await runRemoved({ worktree: requireWorktree(args.worktree, "removed"), repo: args.repo, url: args.url });
      return;
    case "list":
      await runList({ repo: args.repo, worktree: args.worktree, url: args.url, json: args.json });
      return;
    case "claude-create":
      await runClaudeCreate(await readStdin());
      return;
    case "claude-remove":
      await runClaudeRemove(await readStdin());
      return;
    case "hook": {
      if (!args.positional) {
        throw new Error("hook requires a tool: claude, cursor, or conductor");
      }
      console.log(hookSnippet(args.positional));
      return;
    }
    case null:
    case "help":
      console.log(HELP);
      return;
    default:
      throw new Error(`unknown command "${args.command}" — run \`pg-worktrees help\``);
  }
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(`pg-worktrees: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
);

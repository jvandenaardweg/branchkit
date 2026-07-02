/** Pure argv parsing for the bundled CLI (pattern: worktree-db.ts parseArgs). */

export interface CliArgs {
  command: string | null;
  json: boolean;
  /** Positional after the command (e.g. `hook <tool>`). */
  positional?: string;
  repo?: string;
  url?: string;
  worktree?: string;
}

export function parseCliArgs(argv: string[]): CliArgs {
  const args: CliArgs = { command: null, json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--worktree" || arg === "--repo" || arg === "--url") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) {
        throw new Error(`${arg} requires a value`);
      }
      i++;
      if (arg === "--worktree") {
        args.worktree = value;
      } else if (arg === "--repo") {
        args.repo = value;
      } else {
        args.url = value;
      }
    } else if (arg === "--json") {
      args.json = true;
    } else if (arg.startsWith("--")) {
      throw new Error(`unknown flag: ${arg}`);
    } else if (args.command === null) {
      args.command = arg;
    } else if (args.positional === undefined) {
      args.positional = arg;
    } else {
      throw new Error(`unexpected argument: ${arg}`);
    }
  }
  return args;
}

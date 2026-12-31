/**
 * What `init` can set up for coding agents beyond the skill: the commands they may run
 * without asking, and a note in the project's agent instructions. Both are offered,
 * never written without a yes.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";

import { CodedError } from "@branchkit/core/errors";

/**
 * The commands that change nothing or only add: an agent may run them without asking.
 * `run` is left out (it starts any command), and so is everything that drops or replaces data.
 */
const SAFE_COMMANDS = [
  "new",
  "use-base",
  "env",
  "status",
  "check",
  "diff",
  "ls",
  "tree",
  "skill",
  "checkpoint ls",
  "changelog",
  "update --check",
];

/**
 * Claude Code permission rules: each command exactly, bare and with `--json`. No wildcard: any
 * verb accepts the global options anywhere, so `new *` would also allow `new --url <another server>`.
 */
export const ALLOWED_RULES = SAFE_COMMANDS.flatMap((command) => [`Bash(branchkit ${command})`, `Bash(branchkit ${command} --json)`]);

const claudeSettingsPath = (home: string): string => join(home, ".claude", "settings.json");

function readSettings(path: string): Record<string, unknown> {
  if (!existsSync(path)) {
    return {};
  }

  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new CodedError(`${path} is not a JSON object`, { code: "BAD_SETUP" });
  }

  return parsed as Record<string, unknown>;
}

function allowList(settings: Record<string, unknown>): string[] {
  const permissions = settings.permissions as { allow?: unknown } | undefined;

  return Array.isArray(permissions?.allow) ? permissions.allow.filter((rule): rule is string => typeof rule === "string") : [];
}

/** Whether Claude Code may already run every safe command. False too when its settings can't be read. */
export function commandsAllowed(home: string = homedir()): boolean {
  try {
    const allowed = new Set(allowList(readSettings(claudeSettingsPath(home))));

    return ALLOWED_RULES.every((rule) => allowed.has(rule));
  } catch {
    return false;
  }
}

/** Add the missing rules to Claude Code's user settings, keeping everything else. Returns the file. */
export function allowCommands(home: string = homedir()): string {
  const path = claudeSettingsPath(home);
  const settings = readSettings(path);
  const allow = allowList(settings);
  const permissions = typeof settings.permissions === "object" && settings.permissions !== null ? settings.permissions : {};

  settings.permissions = { ...permissions, allow: [...allow, ...ALLOWED_RULES.filter((rule) => !allow.includes(rule))] };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`);

  return path;
}

/** A rule for our own command, whichever version or person added it. */
const isOwnRule = (rule: unknown): boolean => typeof rule === "string" && /^Bash\(branchkit[ :)]/.test(rule);

/** Claude Code's user settings and how many rules for our commands those allow. Throws when they can't be read. */
export function allowedCommands(home: string): { count: number; path: string } {
  const path = claudeSettingsPath(home);

  return { count: allowList(readSettings(path)).filter(isOwnRule).length, path };
}

/** Take those rules out again, keeping everything else. */
export function disallowCommands(home: string): void {
  const path = claudeSettingsPath(home);
  const settings = readSettings(path);
  const permissions = settings.permissions as { allow: unknown[] };

  settings.permissions = { ...permissions, allow: permissions.allow.filter((rule) => !isOwnRule(rule)) };
  writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`);
}

const BEGIN = "<!-- branchkit -->";
const END = "<!-- /branchkit -->";

/** The note in the project's agent instructions. Short: it is read in every session, and sends the agent to `branchkit skill` for the rest. */
export const AGENT_NOTE = `${BEGIN}
## Database

Every checkout of this repo shares one local Postgres database. Before work that touches
it, run \`branchkit skill\` and follow what it prints. Before the first migration, schema
change, seed or data write, ask the user whether to use a branched database for this
worktree or the shared one, unless \`branchkit status\` shows that the choice is already
made. When nobody can answer, take a branched one and say so. In Claude Code, having no
AskUserQuestion tool, nor one you can load, means that nobody can. In other agents it
doesn't. If the \`branchkit\` command is missing, ask the user to install it from
https://branchkit.dev.
${END}`;

/**
 * The instruction files to write in `root`: those that exist (a CLAUDE.md that imports
 * AGENTS.md gets it from there), else a new AGENTS.md with a CLAUDE.md importing it.
 * Empty when the note is already in.
 */
export function noteTargets(root: string): Array<{ create: boolean; file: string }> {
  const real = realpathSync(root);

  const resolved = (file: string): string | null => {
    try {
      return realpathSync(join(root, file));
    } catch {
      return null;
    }
  };

  // A link to a file outside the checkout is not this repo's to change; AGENTS.md linked to CLAUDE.md is one file.
  const inside = (path: string): boolean => !relative(real, path).startsWith("..");

  const read = (file: string): string | null => {
    const path = resolved(file);

    return path !== null && inside(path) ? readFileSync(path, "utf8") : null;
  };

  const agents = read("AGENTS.md");
  const claude = read("CLAUDE.md");
  // Fresh only when neither name exists at all: a link that leads elsewhere is skipped, never replaced.
  const absent = (file: string): boolean => lstatSync(join(root, file), { throwIfNoEntry: false }) === undefined;

  if (absent("AGENTS.md") && absent("CLAUDE.md")) {
    return [
      { create: true, file: "AGENTS.md" },
      { create: true, file: "CLAUDE.md" },
    ];
  }

  const targets = [];

  if (agents !== null && !agents.includes(BEGIN)) {
    targets.push({ create: false, file: "AGENTS.md" });
  }

  const sameFile = agents !== null && resolved("AGENTS.md") === resolved("CLAUDE.md");

  if (claude !== null && !sameFile && !claude.includes(BEGIN) && !/^@AGENTS\.md\s*$/m.test(claude)) {
    targets.push({ create: false, file: "CLAUDE.md" });
  }

  return targets;
}

/** Append the note to each target; a new CLAUDE.md beside a new AGENTS.md only imports it. Returns the files written. */
export function writeNote(root: string): string[] {
  const targets = noteTargets(root);
  const fresh = targets.some((target) => target.create);

  for (const { file } of targets) {
    const path = fresh ? join(root, file) : realpathSync(join(root, file));

    if (fresh) {
      // `wx`: never through something that appeared since.
      writeFileSync(path, file === "CLAUDE.md" ? "@AGENTS.md\n" : `${AGENT_NOTE}\n`, { flag: "wx" });
    } else {
      const text = readFileSync(path, "utf8");

      writeFileSync(path, `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}\n${AGENT_NOTE}\n`);
    }
  }

  return targets.map((target) => target.file);
}

/** The instruction files in `root` that have the note. */
export const notedIn = (root: string): string[] =>
  ["AGENTS.md", "CLAUDE.md"].filter((file) => existsSync(join(root, file)) && readFileSync(join(root, file), "utf8").includes(BEGIN));

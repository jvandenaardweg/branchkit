/**
 * Last-mile env wiring: write a worktree database's connection string into an
 * `.env`-style file inside the worktree, so whatever runs there connects to its
 * own database branch without manual copying.
 *
 * Lives in core (not the app) for the same reason as naming: the desktop app and
 * the CLI both inject, and they must write the exact same thing. Node-only (uses
 * fs) — unlike worktree-naming this must not be imported from the renderer.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

import { CodedError, RefusalError } from "./errors";
import { gitEnv } from "./git-env";
import { gitProgram } from "./git-program";
import type { InjectionFormat, InjectionSettings } from "./injection-settings";
import { killProcessGroup } from "./process-tree";

// The settings contract lives in the dependency-free injection-settings module
// (renderer-safe); its type is re-exported here so injector callers keep one import.
export type { InjectionSettings } from "./injection-settings";

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** `value` as a shell reads it back: quoted when it holds a character the shell acts on (`&` between URL parameters). */
function shellValue(value: string): string {
  return /^[\w@%+=:,./-]*$/.test(value) ? value : `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

/**
 * Set `key=value` in a `.env`-style file, updating the line in place if the key
 * exists (preserving a CRLF ending) or appending it otherwise. Of several lines that
 * set the key the last one is updated: it is the one that counts, in loaders and shells.
 *
 * `format` "shell" writes `export KEY=value` (for a direnv `.envrc`, whose lines
 * must `export` to reach the environment) and matches an existing `export KEY=`
 * line; "dotenv" (default) writes the flat `KEY=value` most loaders read.
 */
export function setEnvKey(filePath: string, key: string, value: string, format: InjectionFormat = "dotenv"): void {
  const assignment = format === "shell" ? `export ${key}=${shellValue(value)}` : `${key}=${value}`;
  const original = existsSync(filePath) ? readFileSync(filePath, "utf8") : "";
  // Drop a single trailing newline so appending doesn't leave a blank line; it's
  // re-added on write. Existing lines keep their content (incl. CRLF).
  const hadTrailingCrlf = original.endsWith("\r\n");
  const body = original.replace(/\r?\n$/, "");
  const lines = body.length ? body.split("\n") : [];

  // The trailing newline stripped above took the final line's \r with it; restore
  // it so a CRLF file whose target key is the last line keeps its CRLF (the
  // per-line hasCarriageReturn check below then handles it uniformly).
  if (hadTrailingCrlf && lines.length > 0) {
    lines[lines.length - 1] += "\r";
  }

  // Match either an existing `KEY=` or `export KEY=` line regardless of the chosen
  // format, so switching a file's format rewrites its line in place instead of
  // leaving a stale duplicate.
  const index = lines.findLastIndex((line) => new RegExp(`^\\s*(?:export\\s+)?${escapeRegExp(key)}\\s*=`).test(line));

  if (index >= 0) {
    const hasCarriageReturn = lines[index].endsWith("\r");

    lines[index] = assignment + (hasCarriageReturn ? "\r" : "");
  } else {
    lines.push(assignment);
  }

  const next = `${lines.join("\n")}\n`;

  // Skip byte-identical rewrites: ensure runs on every worktree hook, and an
  // unnecessary mtime bump makes env-file watchers restart dev servers.
  if (next === original) {
    return;
  }

  // A new file is only for its owner: it holds the password. One that is there keeps its mode.
  writeFileSync(filePath, next, { mode: 0o600 });
}

/**
 * The env files we auto-detect, in write-precedence order: the first one that
 * exists in the worktree wins (per the "precedence, pick one" decision). `.envrc`
 * is a direnv shell script, so it writes with `export`; the rest are flat dotenv.
 * A direnv `.envrc` that `dotenv`s a sibling `.env` is an accepted edge we don't
 * special-case — precedence still picks the `.envrc` alone.
 *
 * Only the `.local` variants (and `.envrc`) are detection targets: they are
 * gitignored by convention, so writing the branch's password-bearing connection
 * string into them is safe. The plain `.env`/`.env.development` are deliberately
 * NOT detected — projects often commit those, and we must never plant a secret in
 * a git-tracked file. A project whose only env file is `.env` therefore gets a new
 * `.env.local` (the fallback), which conventionally overrides `.env` in loaders.
 */
const DETECTION_ORDER: ReadonlyArray<{ targetFile: string; format: InjectionFormat }> = [
  { targetFile: ".env.development.local", format: "dotenv" },
  { targetFile: ".env.local", format: "dotenv" },
  { targetFile: ".envrc", format: "shell" },
];

/** The file+format `autoDetect` falls back to when the worktree has no known env file. */
const DETECTION_FALLBACK: { targetFile: string; format: InjectionFormat } = { targetFile: ".env.local", format: "dotenv" };

/**
 * The repos that the file at `path` is in, the innermost first: a submodule has its own files, which the repo around it doesn't
 * know. A folder without a `.git` is not one, even when it is made to look like a repo that has git run something.
 */
function reposOf(worktreePath: string, path: string): string[] {
  const repos: string[] = [];
  let dir = dirname(path);

  for (; dir !== worktreePath && dir !== dirname(dir); dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) {
      repos.push(dir);
    }
  }

  return [...repos, dir];
}

/**
 * The exit code of git, asked about the file at `path`: 0 for yes, 1 for no, and another one, or null without git, when it can't say.
 * One that was ended, as after the timeout, is refused: it could have been a yes.
 */
function askGit(repo: string, path: string, ...args: string[]): number | null {
  // With `./`: a name such as `:/.env` is a pattern to git otherwise, for another file.
  const file = `./${relative(repo, path)}`;

  const { signal, status } = spawnSync(gitProgram(), ["-c", "core.fsmonitor=false", "-C", repo, ...args, "--", file], {
    env: gitEnv(),
    stdio: "ignore",
    timeout: 30_000,
  });

  if (signal !== null) {
    throw new RefusalError(`git was ended before it could say whether ${path} is tracked or ignored`, { code: "BAD_ENV_FILE" });
  }

  return status;
}

/** Whether git tracks `targetFile`, in any of its repos. */
function isGitTracked(worktreePath: string, targetFile: string): boolean {
  const path = resolve(worktreePath, targetFile);

  // Literal, for a folder with a name such as `[id]`.
  return reposOf(worktreePath, path).some((repo) => askGit(repo, path, "--literal-pathspecs", "ls-files", "--error-unmatch") === 0);
}

/**
 * The repos that would pick up what a write to `targetFile` changes, with that file's path in each: through a link, that is the
 * file it leads to. A repo around the innermost one can do that too, when it tracks others in that folder. Around a submodule it
 * can't say.
 */
export function reposNotIgnoring(worktreePath: string, targetFile: string): Array<{ file: string; repo: string }> {
  const base = realpathSync(worktreePath);
  const path = resolve(base, writtenFile(base, targetFile));

  return reposOf(base, path)
    .filter((repo, index) => {
      const status = askGit(repo, path, "check-ignore", "-q");

      return index === 0 ? status !== 0 : status === 1;
    })
    .map((repo) => ({ file: relative(repo, path), repo }));
}

/** Whether git ignores what a write to `targetFile` changes, in every repo that could pick it up. */
export const isIgnored = (worktreePath: string, targetFile: string): boolean => reposNotIgnoring(worktreePath, targetFile).length === 0;

/**
 * True when writing `targetFile` would change a file outside the worktree: projects link
 * a worktree's env file to the primary checkout's, and writing through that link would
 * point the base checkout at a branch database.
 */
export function leavesWorktree(worktreePath: string, targetFile: string): boolean {
  const base = realpathSync(worktreePath);
  const filePath = resolve(base, targetFile);

  try {
    // A dangling link is not followed by existsSync, yet a write creates what it points at.
    const real = existsSync(filePath) || !lstatSync(filePath).isSymbolicLink() ? realpathSync(filePath) : null;

    return real === null || !real.startsWith(base + sep);
  } catch {
    // The file does not exist yet; its directory may still be a link.
    const dir = dirname(filePath);

    return existsSync(dir) && relative(base, realpathSync(dir)).startsWith("..");
  }
}

/** The file that a write to `targetFile` changes, relative to the worktree: a link, also one to its folder, leads elsewhere. */
export function writtenFile(worktreePath: string, targetFile: string): string {
  const base = realpathSync(worktreePath);
  const filePath = resolve(base, targetFile);
  const dir = dirname(filePath);

  if (existsSync(filePath)) {
    return relative(base, realpathSync(filePath));
  }

  return relative(base, existsSync(dir) ? join(realpathSync(dir), basename(filePath)) : filePath);
}

/** Whether that is one of git's own files, such as `.git/config`. In a linked worktree `.git` is itself a file. */
const isGitsOwn = (worktreePath: string, targetFile: string): boolean =>
  writtenFile(worktreePath, targetFile)
    .split(sep)
    .some((name) => name.toLowerCase() === ".git");

/** Why a connection string (password included) must not, or can't, be written into `targetFile`, or null when it may. */
export function envFileProblem(worktreePath: string, targetFile: string): string | null {
  if (leavesWorktree(worktreePath, targetFile)) {
    return `${targetFile} is a link to a file outside this worktree, which another checkout may use`;
  }

  if (isGitsOwn(worktreePath, targetFile)) {
    return `${targetFile} is a file of git itself, which would break the repository`;
  }

  // What is written through a link ends up in the file it leads to.
  const base = realpathSync(worktreePath);
  const filePath = resolve(base, targetFile);

  if (existsSync(filePath) && !statSync(filePath).isFile()) {
    return `${targetFile} is not a regular file`;
  }

  const written = writtenFile(worktreePath, targetFile);

  if (!isGitTracked(base, written)) {
    return null;
  }

  const what = resolve(base, written) === filePath ? targetFile : `${targetFile} is a link to ${written}, which`;

  return `${what} is tracked by git, so the database password would be committed`;
}

/**
 * Resolve which env file to write (and in which format) for a worktree by scanning
 * for a known env file in precedence order, falling back to creating `.env.local`.
 * A file that must not be written ({@link envFileProblem}) is passed over.
 * fs-reading, so main/CLI only — never the renderer.
 */
export function detectInjectionTarget(worktreePath: string): { targetFile: string; format: InjectionFormat } {
  const base = resolve(worktreePath);

  const found = DETECTION_ORDER.find(
    ({ targetFile }) => existsSync(resolve(base, targetFile)) && envFileProblem(base, targetFile) === null
  );

  return found ?? DETECTION_FALLBACK;
}

/** Env key for the branch's Prisma shadow database (e.g. SHADOW_DATABASE_URL). */
export function shadowKeyFor(key: string): string {
  return `SHADOW_${key}`;
}

export interface InjectionOutcome {
  connectionString: string;
  /** In command mode: the command that was run. */
  ranCommand?: string;
  shadowConnectionString?: string;
  wroteFile?: string;
}

/**
 * Surface a worktree DB's connection string after provisioning. In "file" mode
 * also write it into the resolved file/key inside the worktree — and, when a
 * shadow connection is provided, its SHADOW_<key> sibling. In "command" mode run
 * the configured command with the connection string in its environment (the
 * escape hatch for secret managers / custom writers). "display" mode writes
 * nothing.
 */
export async function injectConnection(
  injection: InjectionSettings,
  worktreePath: string,
  connectionString: string,
  shadowConnectionString?: string
): Promise<InjectionOutcome> {
  const { command } = injection;

  if (injection.mode === "command" && command?.trim()) {
    await runInjectionCommand(command, injection.key, worktreePath, connectionString, shadowConnectionString);

    return { connectionString, shadowConnectionString, ranCommand: command };
  }

  if (injection.mode === "file" && injection.key) {
    // When auto-detecting, the file+format come from the worktree's actual env
    // files; otherwise the project's explicit settings win.
    const { targetFile, format } = injection.autoDetect
      ? detectInjectionTarget(worktreePath)
      : { targetFile: injection.targetFile, format: injection.format ?? "dotenv" };

    if (!targetFile) {
      return { connectionString, shadowConnectionString };
    }

    const base = resolve(worktreePath);
    const filePath = resolve(base, targetFile);

    // Containment guard: the target must stay inside the worktree. A configured
    // "../" or absolute targetFile would otherwise write the connection secret
    // (which carries the password) to an arbitrary location on disk.
    if (filePath !== base && !filePath.startsWith(base + sep)) {
      throw new RefusalError(`refusing to write injection target "${targetFile}": it resolves outside the worktree`, {
        code: "BAD_ENV_FILE",
      });
    }

    // Detection already passes these over, so only its fallback can still be one. A file
    // chosen explicitly may be tracked (the project's own call), but never lead elsewhere or be git's own.
    const isChecked = injection.autoDetect || leavesWorktree(base, targetFile) || isGitsOwn(base, targetFile);
    const problem = isChecked ? envFileProblem(base, targetFile) : null;

    if (problem !== null) {
      throw new RefusalError(`refusing to write the connection string: ${problem}`, { code: "BAD_ENV_FILE" });
    }

    setEnvKey(filePath, injection.key, connectionString, format);

    if (shadowConnectionString) {
      setEnvKey(filePath, shadowKeyFor(injection.key), shadowConnectionString, format);
    }

    return { connectionString, shadowConnectionString, wroteFile: filePath };
  }

  return { connectionString, shadowConnectionString };
}

/** Kill an injection command that never exits, so a hung command can't block forever. */
const INJECTION_COMMAND_TIMEOUT_MS = 60_000;

/**
 * Run a command-mode injection: the configured shell string runs in the worktree
 * with the connection string(s) exposed as BRANCHKIT_* env vars, so a project can push
 * the secret wherever it lives (a secret manager, a config-file writer, etc.)
 * without us integrating each one.
 *
 * Spawned async (not execFileSync) so the desktop app's main process isn't blocked
 * while the command runs — injectConnection's only caller (provisionWorktreeDb) is
 * already async. stdin is ignored so a command that reads it gets EOF instead of
 * hanging, and a timeout kills a command that otherwise never exits. A non-zero
 * exit, a spawn error, or the timeout rejects.
 *
 * SECURITY-SENSITIVE: `command` is executed as a shell command (`sh -c`),
 * so its source config (the project settings / cli-projects.json) is trusted input —
 * not a channel for untrusted branch or hook data. Branch/DB/worktree values reach
 * the command only as BRANCHKIT_* env vars, never interpolated into the command string.
 */
function runInjectionCommand(
  command: string,
  key: string | undefined,
  worktreePath: string,
  connectionString: string,
  shadowConnectionString?: string
): Promise<void> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    BRANCHKIT_DATABASE_URL: connectionString,
    BRANCHKIT_ENV_KEY: key ?? "DATABASE_URL",
    BRANCHKIT_WORKTREE_PATH: resolve(worktreePath),
  };

  if (shadowConnectionString) {
    env.BRANCHKIT_SHADOW_DATABASE_URL = shadowConnectionString;
  }

  return new Promise<void>((resolvePromise, reject) => {
    // The child's stdout goes to OUR stderr (fd 2): CLI stdout is data-only (--json,
    // and claude-create's single worktree-path line), so a chatty command must not
    // write into it. `detached` makes the command lead its own process group so the
    // timeout kills everything it started, not just `sh` (see killProcessGroup).
    const child = spawn("sh", ["-c", command], { cwd: resolve(worktreePath), env, stdio: ["ignore", 2, "inherit"], detached: true });
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessGroup(child);
    }, INJECTION_COMMAND_TIMEOUT_MS);

    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });

    child.on("close", (code) => {
      clearTimeout(timer);

      if (timedOut) {
        reject(new CodedError(`injection command timed out after ${INJECTION_COMMAND_TIMEOUT_MS}ms: ${command}`, { code: "BAD_ENV_FILE" }));
      } else if (code === 0) {
        resolvePromise();
      } else {
        reject(new CodedError(`injection command exited with code ${code}: ${command}`, { code: "BAD_ENV_FILE" }));
      }
    });
  });
}

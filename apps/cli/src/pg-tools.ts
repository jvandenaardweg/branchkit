/**
 * Locate pg_dump/pg_restore for the standalone CLI: `$BRANCHKIT_PG_DIR` (a directory
 * of `<major>/bin` bundles) wins, else those inside Branchkit itself where it has them
 * (own-tools.ts), else every client-tools install it can find — the pg_dump/pg_restore on
 * PATH plus versioned installs (Homebrew `postgresql@N`, Postgres.app, Debian/RHEL layouts).
 *
 * Collecting every major matters: the shared runner picks the smallest tools major
 * >= the server's, because pg_dump refuses servers newer than itself. A `pg_dump` 16 on
 * PATH next to a keg-only `postgresql@18` must therefore still copy a v18 server.
 *
 * The runner (in the node package) addresses tools as `<root>/<major>/bin/<tool>`, so the
 * found tools are bridged with symlinks in a per-user cache directory (never a shared
 * tmp dir: the links are executed).
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

import { RefusalError } from "@branchkit/core/errors";
import type { OnEvent } from "@branchkit/core/pg-ports";
import { pickPgMajor } from "@branchkit/node/pg-major";
import { availablePgMajorsAt } from "@branchkit/node/pg-tool-runner";

import { hasOwnTools, ownToolsDir, withoutOwnTools } from "./own-tools";

function onPath(tool: string): string | null {
  try {
    return execFileSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
}

/** Major from `pg_dump --version` (e.g. "pg_dump (PostgreSQL) 18.4 (Homebrew)" → 18). */
export function parsePgMajor(versionOutput: string): number | null {
  const match = versionOutput.match(/\)\s*(\d+)/);
  return match ? Number(match[1]) : null;
}

/** `<parent>/<entry><suffix>` for every entry of parent whose name matches, or none when parent is missing. */
function entriesOf(parent: string, pattern: RegExp, suffix: string): string[] {
  try {
    return readdirSync(parent)
      .filter((entry) => pattern.test(entry))
      .map((entry) => join(parent, entry, suffix));
  } catch {
    return [];
  }
}

/** Well-known directories that hold versioned client tools, besides PATH. */
export function versionedBinDirs(): string[] {
  return [
    ...["/opt/homebrew/opt", "/usr/local/opt"].flatMap((opt) => [...entriesOf(opt, /^postgresql@\d+$/, "bin"), join(opt, "libpq", "bin")]),
    ...entriesOf("/Applications/Postgres.app/Contents/Versions", /^\d+$/, "bin"),
    ...entriesOf("/usr/lib/postgresql", /^\d+$/, "bin"),
    ...entriesOf("/usr", /^pgsql-\d+$/, "bin"),
  ];
}

/** Bin directories holding both tools, keyed by major; earlier candidates win a major. */
export function toolDirsByMajor(candidates: string[], majorOf: (pgDump: string) => number | null): Map<number, string> {
  const byMajor = new Map<number, string>();
  for (const dir of candidates) {
    const pgDump = join(dir, "pg_dump");
    if (!(existsSync(pgDump) && existsSync(join(dir, "pg_restore")))) {
      continue;
    }
    const major = majorOf(pgDump);
    if (major !== null && !byMajor.has(major)) {
      byMajor.set(major, dir);
    }
  }
  return byMajor;
}

export function majorOfTool(pgDump: string): number | null {
  try {
    return parsePgMajor(execFileSync(pgDump, ["--version"], { encoding: "utf8" }));
  } catch {
    return null;
  }
}

/** The directory of each major's tools: `extraDir` first, then our own, then PATH, then the usual versioned installs. */
function installedToolDirs(extraDir?: string): Map<number, string> {
  const own = ownToolsDir();
  const byMajor = toolDirsByMajor(
    [extraDir, own].filter((dir) => dir != null),
    majorOfTool
  );
  // Ours copy every server up to their own version: of the machine's, only newer ones add something.
  const covered = own === null ? 0 : Math.max(0, ...byMajor.keys());
  const found = onPath("pg_dump");
  // Debian's wrapper says the version of the default cluster but runs the newest tools: its versioned folders are found anyway.
  const pathDump = found !== null && basename(realpathSync(found)) !== "pg_wrapper" ? found : null;
  for (const [major, dir] of toolDirsByMajor([...(pathDump ? [dirname(pathDump)] : []), ...versionedBinDirs()], majorOfTool)) {
    if (major > covered && !byMajor.has(major)) {
      byMajor.set(major, dir);
    }
  }
  return byMajor;
}

/** The majors of the client tools the commands would find, without preparing them for use. */
export function installedToolMajors(extraDir?: string, env: Record<string, string | undefined> = process.env): number[] {
  const majors = env.BRANCHKIT_PG_DIR ? availablePgMajorsAt(env.BRANCHKIT_PG_DIR) : [...installedToolDirs(extraDir).keys()];
  return majors.toSorted((a, b) => a - b);
}

/** `extraDir`: a tools directory saved by `branchkit init`, preferred over the ones found. */
export function pgToolsRoot(extraDir?: string, env: Record<string, string | undefined> = process.env): string {
  if (env.BRANCHKIT_PG_DIR) {
    return env.BRANCHKIT_PG_DIR;
  }
  const byMajor = installedToolDirs(extraDir);
  if (byMajor.size === 0) {
    throw new RefusalError("pg_dump/pg_restore not found — install the Postgres client tools or set BRANCHKIT_PG_DIR");
  }
  // Links to our own are kept apart: another process may need tools that can encrypt, at the same time.
  const links = hasOwnTools() ? "pg-tools-own" : "pg-tools";
  const root = join(env.XDG_CACHE_HOME || join(homedir(), ".cache"), "branchkit", links);
  // Re-link every run so an upgraded, removed or relocated install is picked up. Links
  // are replaced one by one (never the whole root) so another branchkit process that is
  // mid-restore keeps its tools.
  for (const stale of entriesOf(root, /^\d+$/, "").filter((dir) => !byMajor.has(Number(basename(dir))))) {
    rmSync(stale, { force: true, recursive: true });
  }
  for (const [major, dir] of byMajor) {
    const binDir = join(root, String(major), "bin");
    mkdirSync(binDir, { recursive: true });
    for (const name of ["pg_dump", "pg_restore"]) {
      // Swapped in: another branchkit process never finds the tool missing, or trips over a link made meanwhile.
      const staging = join(binDir, `${name}.${process.pid}.tmp`);
      rmSync(staging, { force: true });
      symlinkSync(join(dir, name), staging);
      renameSync(staging, join(binDir, name));
    }
  }
  return root;
}

/** Installed client tools that can't serve the server, and how to fix it. */
export interface ToolsIssue {
  /** The shell command that installs matching tools (Homebrew), or null when there is no known one. */
  install: string | null;
  installed: number[];
  message: string;
  serverMajor: number;
}

/**
 * Whether the installed tools majors can dump and restore a server of `serverMajor`:
 * pg_dump refuses servers newer than itself.
 * Null when they can, or when the server's major is unknown.
 */
export function toolsIssue(installed: number[], serverMajor: number | null, hasBrew: boolean): ToolsIssue | null {
  if (serverMajor === null) {
    return null;
  }
  const picked = pickPgMajor(installed, serverMajor);
  if (picked !== null && picked >= serverMajor) {
    return null;
  }
  const install = hasBrew ? `brew install postgresql@${serverMajor}` : null;
  const found = installed.length > 0 ? `only ${installed.join(", ")} found` : "none found";
  return {
    install,
    installed,
    message: `Postgres ${serverMajor} client tools (pg_dump/pg_restore) missing${withoutOwnTools()} — ${found}, and a copy needs that version or a newer one. Install them ${install ? `with \`${install}\`` : `(on Debian and Ubuntu: \`postgresql-client-${serverMajor}\`)`}, or set BRANCHKIT_PG_DIR`,
    serverMajor,
  };
}

/** The tools issue on this machine for a server of `serverMajor` (see {@link toolsIssue}). */
export function localToolsIssue(serverMajor: number | null, extraDir?: string): ToolsIssue | null {
  if (serverMajor === null || process.env.BRANCHKIT_PG_DIR) {
    // A hand-picked tools directory is the user's call; the runner still matches majors in it.
    return null;
  }
  let installed: number[] = [];
  try {
    installed = availablePgMajorsAt(pgToolsRoot(extraDir));
  } catch {
    // No tools at all: reported as an issue with nothing installed.
  }
  return toolsIssue(installed, serverMajor, onPath("brew") !== null);
}

/** Run `command` (a Homebrew install) through the shell, its latest output line as progress. */
export function runInstall(command: string, onEvent: OnEvent): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("sh", ["-c", command], { stdio: ["ignore", "pipe", "pipe"] });
    const onData = (chunk: Buffer): void => {
      const line = chunk
        .toString("utf8")
        .split(/\r?\n/)
        .findLast((text) => text.trim() !== "");
      if (line) {
        onEvent({ data: line.trim().slice(0, 80), type: "progress" });
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} exited with code ${code}`));
      }
    });
  });
}

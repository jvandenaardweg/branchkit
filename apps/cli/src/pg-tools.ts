/**
 * Locate pg_dump/pg_restore for the standalone CLI: `$BRANCHKIT_PG_DIR` (a directory
 * of `<major>/bin` bundles) wins, else the folder saved by `init` and those inside Branchkit
 * itself where it has them (own-tools.ts). Without those, or for a server that is newer than
 * them, also every client-tools install it can find — the pg_dump/pg_restore on PATH plus
 * versioned installs (Homebrew `postgresql@N`, Postgres.app, Debian/RHEL layouts).
 *
 * Collecting every major matters: the shared runner picks the smallest tools major
 * >= the server's, because pg_dump refuses servers newer than itself. A `pg_dump` 16 on
 * PATH next to a keg-only `postgresql@18` must therefore still copy a v18 server.
 *
 * The runner (in the node package) addresses tools as `<root>/<major>/bin/<tool>`, so the
 * found tools are bridged with symlinks in a per-user cache directory, or in a new temporary
 * one where that can't be written (never a shared tmp dir: the links are executed).
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, realpathSync, symlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { CodedError, RefusalError } from "@branchkit/core/errors";
import type { OnEvent } from "@branchkit/core/pg-ports";
import { availablePgMajorsAt } from "@branchkit/node/pg-tool-runner";

import { ownToolsDir, ownToolsLackTls } from "./own-tools";
import { inToolsCache, putInPlace } from "./tools-cache";

function onPath(tool: string): string | null {
  try {
    return execFileSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8", timeout: 10_000 }).trim();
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
    // oxlint-disable-next-line branchkit/no-error-as-empty -- a folder that can not be read has no tools for us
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
    return parsePgMajor(execFileSync(pgDump, ["--version"], { encoding: "utf8", timeout: 10_000 }));
  } catch {
    return null;
  }
}

export interface ToolsFor {
  /** The folder saved by `branchkit init`. */
  dir?: string;
  /** Null when it is not known. */
  serverMajor: number | null;
  /** The connection string, null when it is not known. */
  url: string | null;
}

/** The directory of each major's tools: `dir` first, then our own, then PATH, then the usual versioned installs. */
function installedToolDirs({ dir, serverMajor, url }: ToolsFor): Map<number, string> {
  const own = ownToolsDir(url);
  const first = [dir, own].filter((candidate) => candidate != null);

  if (own !== null) {
    const byMajor = toolDirsByMajor(first, majorOfTool);

    // Ours copy every server up to their own version: the machine's are only for a newer one.
    if (Math.max(...byMajor.keys()) >= (serverMajor ?? 0)) {
      return byMajor;
    }
  }

  const found = onPath("pg_dump");
  // Debian's wrapper says the version of the default cluster but runs the newest tools: its versioned folders are found anyway.
  const pathDump = found !== null && basename(realpathSync(found)) !== "pg_wrapper" ? found : null;

  return toolDirsByMajor([...first, ...(pathDump ? [dirname(pathDump)] : []), ...versionedBinDirs()], majorOfTool);
}

/** The majors of the client tools the commands would find, without preparing them for use. */
export function installedToolMajors(tools: ToolsFor, env: Record<string, string | undefined> = process.env): number[] {
  const majors = env.BRANCHKIT_PG_DIR ? availablePgMajorsAt(env.BRANCHKIT_PG_DIR) : [...installedToolDirs(tools).keys()];

  return majors.toSorted((a, b) => a - b);
}

/**
 * The folder the runner gets the tools from. Those that can't serve the server are refused, with the fix in the
 * message, before anything is copied: instead of a bare "pg_restore exited with code 1" at the end.
 */
export function pgToolsRoot(tools: ToolsFor, env: Record<string, string | undefined> = process.env): string {
  if (env.BRANCHKIT_PG_DIR) {
    return env.BRANCHKIT_PG_DIR;
  }

  const byMajor = installedToolDirs(tools);
  const issue = issueWith(byMajor, tools);

  if (issue) {
    throw new RefusalError(issue.message, { code: "NO_PG_TOOLS" });
  }

  if (byMajor.size === 0) {
    throw new RefusalError("pg_dump/pg_restore not found — install the Postgres client tools or set BRANCHKIT_PG_DIR", {
      code: "NO_PG_TOOLS",
    });
  }

  // A folder for each set of tools: another branchkit process can need others at the same time.
  const id = createHash("sha256")
    .update(JSON.stringify([...byMajor]))
    .digest("hex")
    .slice(0, 12);

  return inToolsCache((cache) => {
    const root = join(cache, `pg-tools-${id}`);

    for (const [major, dir] of byMajor) {
      const binDir = join(root, String(major), "bin");

      mkdirSync(binDir, { recursive: true });

      for (const name of ["pg_dump", "pg_restore"]) {
        if (!existsSync(join(binDir, name))) {
          putInPlace(join(binDir, name), (staging) => symlinkSync(join(dir, name), staging));
        }
      }
    }

    return root;
  }, env);
}

/** Installed client tools that can't serve the server, and how to fix it. */
export interface ToolsIssue {
  /** The shell command that installs matching tools (Homebrew), or null when there is no known one. */
  install: string | null;
  /** What there is instead, as in "only 14, 16 found". */
  found: string;
  message: string;
  serverMajor: number;
}

/**
 * Whether the installed tools majors can dump and restore a server of `serverMajor`:
 * pg_dump refuses servers newer than itself.
 * Null when they can, or when the server's major is unknown.
 */
export function toolsIssue(installed: number[], serverMajor: number | null, hasBrew: boolean, lacksTls = false): ToolsIssue | null {
  if (serverMajor === null || installed.some((major) => major >= serverMajor)) {
    return null;
  }

  const install = hasBrew ? `brew install postgresql@${serverMajor}` : null;

  const found = [
    installed.length > 0 ? `only ${installed.join(", ")} found` : "none found",
    ...(lacksTls ? ["and the ones inside Branchkit can't encrypt, so here they need sslmode=disable in the connection string"] : []),
  ].join(", ");

  return {
    found,
    install,
    message: `Postgres ${serverMajor} client tools (pg_dump/pg_restore) missing — ${found}. A copy needs that version or a newer one. Install them ${install ? `with \`${install}\`` : `(on Debian and Ubuntu: \`postgresql-client-${serverMajor}\`)`}, or set BRANCHKIT_PG_DIR`,
    serverMajor,
  };
}

function issueWith(byMajor: Map<number, string>, { serverMajor, url }: ToolsFor): ToolsIssue | null {
  const majors = [...byMajor.keys()].toSorted((a, b) => a - b);

  return toolsIssue(majors, serverMajor, onPath("brew") !== null, ownToolsLackTls(url));
}

/** The tools issue on this machine (see {@link toolsIssue}). */
export function localToolsIssue(tools: ToolsFor): ToolsIssue | null {
  if (tools.serverMajor === null || process.env.BRANCHKIT_PG_DIR) {
    // A hand-picked tools directory is the user's call; the runner still matches majors in it.
    return null;
  }

  return issueWith(installedToolDirs(tools), tools);
}

/** Run `command` (a Homebrew install) through the shell, its latest output line as progress. */
export function runInstall(command: string, onEvent: OnEvent): Promise<void> {
  return new Promise((resolve, reject) => {
    // oxlint-disable-next-line branchkit/program-needs-limit -- ctrl+c in the terminal ends all of it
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
        reject(new CodedError(`${command} exited with code ${code}`, { code: "NO_PG_TOOLS" }));
      }
    });
  });
}

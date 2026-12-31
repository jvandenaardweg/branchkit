/**
 * Electron-free pg_dump|pg_restore runner over the bundled per-platform binaries.
 *
 * All path resolution is parameterized by `pgRootDir` (the directory holding
 * `<major>/bin` bundles for one platform+arch) so this module is shared by the
 * Electron main process (pg-tools.ts resolves the root via the `app` API) and the
 * standalone CLI (which resolves it relative to its own bundled location).
 */
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { CodedError, RefusalError } from "@branchkit/core/errors";
import { onAbort } from "@branchkit/core/on-abort";
import type { OnEvent, PgToolRunner } from "@branchkit/core/pg-ports";

import { pgConnectionParams } from "./pg-connection-url";
import { pickPgMajor } from "./pg-major";
import { tlsEnv } from "./pg-tls";

type PgTool = "pg_dump" | "pg_restore";

/** `resources/pg/<platform>-<arch>` — the per-platform bundle subdirectory name. */
export function pgPlatformArchDir(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string {
  if (platform !== "darwin" && platform !== "linux") {
    // Mirror the vendor script's guard: a silent linux fallback would surface as a
    // misleading "pg binaries are missing for linux-x64" on e.g. win32.
    throw new CodedError(`unsupported platform ${platform} — bundled pg tools ship for darwin and linux only`, { code: "NO_PG_TOOLS" });
  }

  const a = arch === "arm64" ? "arm64" : "x64";

  return `${platform}-${a}`;
}

/**
 * Dynamic-loader fallback env for the bundled libs (the binaries also carry
 * `@loader_path` / `$ORIGIN` rpaths, so this is belt-and-suspenders). An existing
 * loader path in the caller's env is preserved after the bundle dir.
 */
export function loaderEnv(
  libDir: string | null,
  platform: NodeJS.Platform = process.platform,
  base: Record<string, string | undefined> = process.env
): Record<string, string> {
  if (!libDir) {
    return {};
  }

  const key = platform === "darwin" ? "DYLD_LIBRARY_PATH" : "LD_LIBRARY_PATH";

  return { [key]: [libDir, base[key]].filter(Boolean).join(":") };
}

/** Bundled pg tool majors present on disk (`<pgRootDir>/<major>`), ascending. */
export function availablePgMajorsAt(pgRootDir: string): number[] {
  if (!existsSync(pgRootDir)) {
    return [];
  }

  return readdirSync(pgRootDir)
    .filter((name) => /^\d+$/.test(name))
    .map(Number)
    .sort((a, b) => a - b);
}

/** Directory holding the bundled pg binaries for one major. */
export function pgBinDirAt(pgRootDir: string, major: number): string {
  return join(pgRootDir, String(major), "bin");
}

function toolPath(pgRootDir: string, tool: PgTool, major: number): string {
  const candidate = join(pgBinDirAt(pgRootDir, major), tool);

  if (!existsSync(candidate)) {
    throw new CodedError(
      `bundled ${tool} not found at ${candidate} — pg binaries are missing for ${pgPlatformArchDir()}. Run \`pnpm vendor:pg\` on a matching host.`,
      { code: "NO_PG_TOOLS" }
    );
  }

  return candidate;
}

function streamStderr(onEvent: OnEvent, chunk: Buffer): void {
  for (const line of chunk.toString().split("\n")) {
    if (line.trim()) {
      // pg_dump/pg_restore log informational output to stderr; surface as log, not error.
      onEvent({ type: "log", data: line });
    }
  }
}

/**
 * Whether a pg_restore that exited with 1 refused nothing but its own `SET transaction_timeout = 0`. Versions from 17 on
 * send that, servers before 17 don't know it, and the copy is complete without it. Both lines are recognised by what is the
 * same in every language: the statement, and the number of errors that the last line ends with.
 */
function onlyTimeoutRefused(stderr: string): boolean {
  return /: SET transaction_timeout = 0;$/m.test(stderr) && /^pg_restore: .*\D1$/.test(stderr.trimEnd().replace(/^.*\n/s, ""));
}

/** Human-readable byte count (1 decimal, binary-ish 1000 steps to match pg_size_pretty's ballpark). */
export function formatBytes(bytes: number): string {
  if (bytes < 1000) {
    return `${bytes} B`;
  }

  const units = ["kB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = "";

  for (const next of units) {
    value /= 1000;
    unit = next;

    if (value < 1000) {
      break;
    }
  }

  return `${value.toFixed(1)} ${unit}`;
}

/**
 * One preformatted progress line: bytes streamed so far vs the estimated source
 * size (pg_database_size — an estimate: an uncompressed dump excludes indexes but
 * repeats row data, so the percentage is capped rather than trusted past 99%).
 */
export function formatProgress(bytes: number, totalBytes: number | null): string {
  if (!totalBytes || totalBytes <= 0) {
    return `${formatBytes(bytes)} copied`;
  }

  const percent = Math.min(99, Math.round((bytes / totalBytes) * 100));

  return `${formatBytes(bytes)} / ~${formatBytes(totalBytes)} (${percent}%)`;
}

export interface PgToolRunnerOptions {
  /** The server's major version, matched to a bundled tools major (null/absent = newest bundled). */
  serverMajor?: number | null;
  /** Aborting kills both pg_dump and pg_restore. */
  signal?: AbortSignal;
  /** Emit at most one progress event per this many ms (default 500). */
  progressIntervalMs?: number;
  /**
   * Estimated size in bytes of a source database (pg_database_size), queried once
   * per dumpRestore for progress totals. Absent or failing = progress still flows,
   * with an unknown total.
   */
  sourceSizeBytes?: (dbName: string) => Promise<number | null>;
}

/** {@link PgToolRunner} plus what only this package needs of pg_dump. */
export interface NodePgToolRunner extends PgToolRunner {
  /** The SQL that recreates `db` without its data, owners and grants. Gives up when a table stays locked for a second. */
  dumpSchema(db: string): Promise<string>;
}

/**
 * A {@link PgToolRunner} that streams `pg_dump | pg_restore` between two databases
 * using the bundled binaries under `pgRootDir`. The tools major is matched to
 * `options.serverMajor` (see {@link pickPgMajor} for why). Aborting `options.signal` kills both processes.
 */
export function createPgToolRunnerAt(pgRootDir: string, connectionString: string, options: PgToolRunnerOptions = {}): NodePgToolRunner {
  const { serverMajor = null, signal } = options;
  const major = pickPgMajor(availablePgMajorsAt(pgRootDir), serverMajor);

  if (major === null) {
    throw new RefusalError(`no bundled pg tools found under ${pgRootDir} — run \`pnpm vendor:pg\` on a ${pgPlatformArchDir()} host.`, {
      code: "NO_PG_TOOLS",
    });
  }

  const params = pgConnectionParams(connectionString);
  // A password that is missing is an error: nobody sees the question for it.
  const server = ["-h", params.host, "-p", String(params.port), "-U", params.user, "--no-password"];
  const libDir = join(pgRootDir, String(major), "lib");

  const env = {
    ...process.env,
    // That is the name of an app, when `branchkit run` started this. The tools have their own.
    PGAPPNAME: undefined,
    // Without one, the tools look where the driver does: in $PGPASSWORD and the password file.
    ...(params.password && { PGPASSWORD: params.password }),
    ...tlsEnv(connectionString),
    ...loaderEnv(existsSync(libDir) ? libDir : null),
  };

  const progressIntervalMs = options.progressIntervalMs ?? 500;

  return {
    dumpSchema(db: string): Promise<string> {
      const args = [...server, "--schema-only", "--no-owner", "--no-privileges", "--lock-wait-timeout=1000", db];

      return new Promise((resolve, reject) => {
        execFile(toolPath(pgRootDir, "pg_dump", major), args, { env, maxBuffer: 1 << 28, signal }, (error, stdout, stderr) => {
          if (error) {
            // Not error.message: it repeats the whole command line.
            reject(new CodedError(stderr.trim() || error.message, { code: "PG_TOOLS_FAILED" }));
          } else {
            resolve(stdout);
          }
        });
      });
    },

    dumpRestore(fromDb: string, toDb: string, onEvent: OnEvent): Promise<void> {
      onEvent({ type: "log", data: `using bundled pg tools v${major}${serverMajor === null ? "" : ` for server v${serverMajor}`}` });
      // Resolved lazily off the hot path; a failed size probe must never fail the copy.
      let totalBytes: number | null = null;

      const sizeProbe = options.sourceSizeBytes?.(fromDb).then(
        (size) => {
          totalBytes = size;
        },
        () => {}
      );

      void sizeProbe;

      return new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
          reject(new CodedError("action cancelled", { code: "PG_TOOLS_FAILED" }));

          return;
        }

        // --compress=0: gzip-6 dominates dump CPU and buys nothing on a local loopback pipe.
        const dumpArgs = [...server, "-Fc", "--compress=0", fromDb];
        const restoreArgs = [...server, "--no-owner", "--no-privileges", "-d", toDb];
        const dump = spawn(toolPath(pgRootDir, "pg_dump", major), dumpArgs, { env, stdio: ["ignore", "pipe", "pipe"] });
        const restore = spawn(toolPath(pgRootDir, "pg_restore", major), restoreArgs, { env, stdio: ["pipe", "pipe", "pipe"] });

        let settled = false;

        const settle = (fn: () => void) => {
          if (settled) {
            return;
          }

          settled = true;
          stopListening();
          fn();
        };

        const fail = (error: Error) => settle(() => reject(error));

        const stopListening = onAbort(signal, () => {
          dump.kill("SIGTERM");
          restore.kill("SIGTERM");
          fail(new CodedError("action cancelled", { code: "PG_TOOLS_FAILED" }));
        });

        dump.on("error", fail);
        restore.on("error", fail);
        // The stdio streams need their own error handlers. When pg_restore exits
        // early, pg_dump keeps writing to a now-closed restore.stdin; an unhandled
        // 'error' (EPIPE) on the stream would take down the whole main process.
        // Route to fail — the settle guard makes it a no-op once a close handler
        // has already resolved/rejected with the real exit code.
        dump.stdout.on("error", fail);
        restore.stdin.on("error", fail);
        dump.stderr.on("data", (chunk: Buffer) => streamStderr(onEvent, chunk));
        let restoreErrors = "";

        restore.stderr.on("data", (chunk: Buffer) => {
          restoreErrors += chunk.toString();
          streamStderr(onEvent, chunk);
        });

        // Byte-based progress: this process owns the dump→restore pipe, so bytes
        // through it against the source's pg_database_size give a fair estimate.
        // Throttled so a fast local copy doesn't flood the event stream.
        let bytes = 0;
        let lastEmit = 0;

        dump.stdout.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          const now = Date.now();

          if (now - lastEmit < progressIntervalMs) {
            return;
          }

          lastEmit = now;
          onEvent({ type: "progress", step: "dump-restore", bytes, totalBytes, data: formatProgress(bytes, totalBytes) });
        });

        dump.stdout.pipe(restore.stdin);

        // A failed dump must not read as success because pg_restore exits 0 on truncated
        // input, whichever of the two ends first: it takes a 0 of both.
        const running = new Set<PgTool>(["pg_dump", "pg_restore"]);

        const ended = (tool: PgTool, other: ChildProcess) => (code: number | null) => {
          const isComplete = code === 0 || (tool === "pg_restore" && code === 1 && onlyTimeoutRefused(restoreErrors));

          if (!isComplete) {
            other.kill();
            fail(new CodedError(`${tool} exited with code ${code}`, { code: "PG_TOOLS_FAILED" }));

            return;
          }

          running.delete(tool);

          if (running.size === 0) {
            settle(resolve);
          }
        };

        dump.on("close", ended("pg_dump", restore));
        restore.on("close", ended("pg_restore", dump));
      });
    },
  };
}

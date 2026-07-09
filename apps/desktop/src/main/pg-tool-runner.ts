/**
 * Electron-free pg_dump|pg_restore runner over the bundled per-arch binaries.
 *
 * All path resolution is parameterized by `pgRootDir` (the directory holding
 * `<major>/bin` bundles for one arch) so this module is shared by the Electron
 * main process (pg-tools.ts resolves the root via the `app` API) and the
 * standalone CLI (which resolves it relative to its own bundled location).
 */
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import type { OnEvent, PgToolRunner } from "@pg-worktrees/core/pg-ports";

import { pickPgMajor } from "./pg-major";

type PgTool = "pg_dump" | "pg_restore";

/** `resources/pg/<arch>` — the per-arch subdirectory name for this process. */
export function pgArchDir(): string {
  return process.arch === "arm64" ? "arm64" : "x64";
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
    throw new Error(
      `bundled ${tool} not found at ${candidate} — pg binaries are missing for ${process.arch}. Run \`pnpm vendor:pg\` on a ${process.arch} macOS host.`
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
 * A {@link PgToolRunner} that streams `pg_dump | pg_restore` between two databases
 * using the bundled binaries under `pgRootDir`. The tools major is matched to
 * `serverMajor` (see {@link pickPgMajor} for why). Aborting `signal` kills both processes.
 */
export function createPgToolRunnerAt(
  pgRootDir: string,
  connectionString: string,
  signal?: AbortSignal,
  serverMajor: number | null = null
): PgToolRunner {
  const major = pickPgMajor(availablePgMajorsAt(pgRootDir), serverMajor);
  if (major === null) {
    throw new Error(`no bundled pg tools found under ${pgRootDir} — run \`pnpm vendor:pg\` on a ${process.arch} macOS host.`);
  }
  const url = new URL(connectionString);
  const host = url.hostname || "localhost";
  const port = url.port || "5432";
  const user = decodeURIComponent(url.username) || "postgres";
  const libDir = join(pgRootDir, String(major), "lib");
  const env = {
    ...process.env,
    PGPASSWORD: decodeURIComponent(url.password),
    // Fallback lookup path for the bundled dylibs (binaries also carry @loader_path rpaths).
    DYLD_LIBRARY_PATH: existsSync(libDir) ? libDir : undefined,
  };

  return {
    dumpRestore(fromDb: string, toDb: string, onEvent: OnEvent): Promise<void> {
      onEvent({ type: "log", data: `using bundled pg tools v${major}${serverMajor === null ? "" : ` for server v${serverMajor}`}` });
      return new Promise<void>((resolve, reject) => {
        // --compress=0: gzip-6 dominates dump CPU and buys nothing on a local loopback pipe.
        const dumpArgs = ["-h", host, "-p", port, "-U", user, "-Fc", "--compress=0", fromDb];
        const restoreArgs = ["-h", host, "-p", port, "-U", user, "--no-owner", "--no-privileges", "-d", toDb];
        const dump = spawn(toolPath(pgRootDir, "pg_dump", major), dumpArgs, { env, stdio: ["ignore", "pipe", "pipe"] });
        const restore = spawn(toolPath(pgRootDir, "pg_restore", major), restoreArgs, { env, stdio: ["pipe", "pipe", "pipe"] });

        let settled = false;
        let dumpFailed = false;
        const settle = (fn: () => void) => {
          if (!settled) {
            settled = true;
            signal?.removeEventListener("abort", onAbort);
            fn();
          }
        };
        const fail = (error: Error) => settle(() => reject(error));

        const onAbort = () => {
          dump.kill("SIGTERM");
          restore.kill("SIGTERM");
          fail(new Error("action cancelled"));
        };
        if (signal) {
          if (signal.aborted) {
            onAbort();
            return;
          }
          signal.addEventListener("abort", onAbort, { once: true });
        }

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
        restore.stderr.on("data", (chunk: Buffer) => streamStderr(onEvent, chunk));
        dump.stdout.pipe(restore.stdin);

        // A failed dump must not read as success if pg_restore happens to exit 0 on
        // truncated input — gate on both exit codes.
        dump.on("close", (code) => {
          if (code !== 0 && !settled) {
            dumpFailed = true;
            restore.kill();
            fail(new Error(`pg_dump exited with code ${code}`));
          }
        });
        restore.on("close", (code) => {
          if (settled || dumpFailed) {
            return;
          }
          if (code === 0) {
            settle(resolve);
          } else {
            fail(new Error(`pg_restore exited with code ${code}`));
          }
        });
      });
    },
  };
}

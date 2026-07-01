import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { OnEvent, PgToolRunner } from "@pg-worktrees/core/pg-ports";
import { app } from "electron";

type PgTool = "pg_dump" | "pg_restore";

function archDir(): string {
  return process.arch === "arm64" ? "arm64" : "x64";
}

/** Directory holding the bundled pg binaries for the current arch (packaged vs dev). */
export function pgBinDir(): string {
  const rel = join("pg", archDir(), "bin");
  return app.isPackaged ? join(process.resourcesPath, rel) : join(app.getAppPath(), "resources", rel);
}

function toolPath(tool: PgTool): string {
  const candidate = join(pgBinDir(), tool);
  if (!existsSync(candidate)) {
    throw new Error(`bundled ${tool} not found at ${candidate} — pg binaries are missing for ${process.arch}. Run \`pnpm vendor:pg\` on a ${process.arch} macOS host.`);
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
 * using the bundled per-arch binaries. Aborting `signal` kills both processes.
 */
export function createPgToolRunner(connectionString: string, signal?: AbortSignal): PgToolRunner {
  const url = new URL(connectionString);
  const host = url.hostname || "localhost";
  const port = url.port || "5432";
  const user = decodeURIComponent(url.username) || "postgres";
  const libDir = join(dirname(pgBinDir()), "lib");
  const env = {
    ...process.env,
    PGPASSWORD: decodeURIComponent(url.password),
    // Fallback lookup path for the bundled dylibs (binaries also carry @loader_path rpaths).
    DYLD_LIBRARY_PATH: existsSync(libDir) ? libDir : undefined,
  };

  return {
    dumpRestore(fromDb: string, toDb: string, onEvent: OnEvent): Promise<void> {
      return new Promise<void>((resolve, reject) => {
        const dumpArgs = ["-h", host, "-p", port, "-U", user, "-Fc", fromDb];
        const restoreArgs = ["-h", host, "-p", port, "-U", user, "--no-owner", "--no-privileges", "-d", toDb];
        const dump = spawn(toolPath("pg_dump"), dumpArgs, { env, stdio: ["ignore", "pipe", "pipe"] });
        const restore = spawn(toolPath("pg_restore"), restoreArgs, { env, stdio: ["pipe", "pipe", "pipe"] });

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

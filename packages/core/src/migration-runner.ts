import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { createInterface } from "node:readline";

import { CodedError } from "./errors";
import { onAbort } from "./on-abort";
import type { OnEvent } from "./pg-ports";
import { killProcessGroup } from "./process-tree";

const MIGRATE_COMMAND_TIMEOUT_MS = 5 * 60_000;

export function runMigrateCommand(opts: {
  command: string;
  connectionString: string;
  cwd: string;
  /** What leads the command to the database, for a project that has no `DATABASE_URL`. */
  env?: Record<string, string>;
  onEvent: OnEvent;
  signal?: AbortSignal;
  /** Test seam — production callers rely on the default. */
  timeoutMs?: number;
}): Promise<void> {
  const { command, connectionString, cwd, onEvent, signal, timeoutMs = MIGRATE_COMMAND_TIMEOUT_MS } = opts;
  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: connectionString, ...opts.env };

  return new Promise<void>((resolvePromise, reject) => {
    if (signal?.aborted) {
      reject(new CodedError("migration cancelled", { code: "MIGRATIONS_FAILED" }));

      return;
    }

    // `detached` makes the child lead its own process group so a cancel/timeout can
    // SIGKILL the whole tree (sh → npx → prisma) via killProcessGroup. Killing just
    // child.pid would leave the prisma process orphaned, still applying migrations to
    // the base DB after we report the run as cancelled/failed.
    const child = spawn("sh", ["-c", command], { cwd: resolve(cwd), env, stdio: ["ignore", "pipe", "pipe"], detached: true });

    const stopListening = onAbort(signal, () => killProcessGroup(child));

    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessGroup(child);
    }, timeoutMs);

    // Stream stdout/stderr line-by-line to the event log. Error listeners on both the
    // streams and their readline interfaces are required: a broken pipe (e.g. after the
    // SIGKILL above) emits 'error', which with no listener would crash the main process.
    for (const stream of [child.stdout, child.stderr]) {
      stream.on("error", () => {});
      const rl = createInterface({ input: stream });

      rl.on("line", (line) => onEvent({ type: "log", data: line }));
      rl.on("error", () => {});
    }

    child.on("error", (error) => {
      clearTimeout(timer);
      stopListening();
      reject(error);
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      stopListening();

      if (timedOut) {
        reject(new CodedError(`migration command timed out after ${timeoutMs / 1000}s: ${command}`, { code: "MIGRATIONS_FAILED" }));
      } else if (signal?.aborted) {
        reject(new CodedError("migration cancelled", { code: "MIGRATIONS_FAILED" }));
      } else if (code === 0) {
        resolvePromise();
      } else {
        reject(new CodedError(`migration command exited with code ${code}: ${command}`, { code: "MIGRATIONS_FAILED" }));
      }
    });
  });
}

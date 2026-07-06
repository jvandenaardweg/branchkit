import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import type { OnEvent } from "./pg-ports";

const MIGRATE_COMMAND_TIMEOUT_MS = 5 * 60_000;

export function runMigrateCommand(opts: {
  command: string;
  connectionString: string;
  cwd: string;
  onEvent: OnEvent;
  signal?: AbortSignal;
}): Promise<void> {
  const { command, connectionString, cwd, onEvent, signal } = opts;
  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: connectionString };

  return new Promise<void>((resolvePromise, reject) => {
    if (signal?.aborted) {
      reject(new Error("migration cancelled"));
      return;
    }

    const child = spawn("sh", ["-c", command], { cwd: resolve(cwd), env, stdio: ["ignore", "pipe", "pipe"] });

    const onAbort = () => child.kill("SIGKILL");
    signal?.addEventListener("abort", onAbort, { once: true });

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, MIGRATE_COMMAND_TIMEOUT_MS);

    if (child.stdout) {
      const rl = createInterface({ input: child.stdout });
      rl.on("line", (line) => onEvent({ type: "log", data: line }));
    }
    if (child.stderr) {
      const rl = createInterface({ input: child.stderr });
      rl.on("line", (line) => onEvent({ type: "log", data: line }));
    }

    child.on("error", (error) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(error);
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (timedOut) {
        reject(new Error(`migration command timed out after ${MIGRATE_COMMAND_TIMEOUT_MS / 1000}s: ${command}`));
      } else if (signal?.aborted) {
        reject(new Error("migration cancelled"));
      } else if (code === 0) {
        resolvePromise();
      } else {
        reject(new Error(`migration command exited with code ${code}: ${command}`));
      }
    });
  });
}

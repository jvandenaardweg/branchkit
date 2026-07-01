import { spawn } from "node:child_process";
import { isBackupDbName } from "@pg-worktrees/core/worktree-naming";
import type { ActionEvent, ActionKind, ActionRequest } from "./action-types";
import { listWorktrees } from "./git";

const VALID_KINDS: ActionKind[] = ["backup", "create", "drop", "dropBackup", "promote", "refresh"];
const DB_FILTER = "@pg-worktrees/core";

interface ResolvedAction {
  args: string[];
  cwd: string;
}

/**
 * Validate the request and resolve the exact pnpm invocation. Everything runs
 * from the main checkout (which has node_modules + .env); the target worktree —
 * which may live under ~/.cursor/worktrees, ~/.t3/worktrees, a sibling dir, or
 * the repo itself — is addressed by `--worktree <path>`.
 */
async function resolveAction(request: ActionRequest): Promise<ResolvedAction> {
  if (!VALID_KINDS.includes(request.kind)) {
    throw new Error(`unknown action: ${request.kind}`);
  }

  // Spawn inside THIS workspace so `pnpm --filter` resolves the core package, even when
  // WORKTREE_REPO_DIR points the managed repo elsewhere. The CLI targets that repo via
  // --repo instead of via cwd.
  const cwd = process.cwd();
  const repoDir = process.env.WORKTREE_REPO_DIR;
  const repoArgs = repoDir ? ["--repo", repoDir] : [];

  // refresh/backup operate on snapshot/base only — no target worktree needed.
  if (request.kind === "refresh") {
    return { args: ["--filter", DB_FILTER, "worktree:db:refresh", "--", ...repoArgs], cwd };
  }
  if (request.kind === "backup") {
    return { args: ["--filter", DB_FILTER, "worktree:db:backup", "--", ...repoArgs], cwd };
  }
  if (request.kind === "dropBackup") {
    if (!request.dbName || !isBackupDbName(request.dbName)) {
      throw new Error("dropBackup requires a valid backup database name");
    }
    return { args: ["--filter", DB_FILTER, "worktree:db:drop-backup", "--", request.dbName, ...repoArgs], cwd };
  }

  if (!request.worktreePath) {
    throw new Error(`${request.kind} requires a worktree`);
  }
  const worktrees = await listWorktrees();
  const match = worktrees.find((wt) => wt.path === request.worktreePath);
  if (!match) {
    throw new Error("worktree not found");
  }

  const passthrough = ["--", "--worktree", match.path, ...repoArgs];
  if (request.kind === "promote") {
    passthrough.push("--yes");
  }
  return { args: ["--filter", DB_FILTER, `worktree:db:${request.kind}`, ...passthrough], cwd };
}

/**
 * Spawn the worktree-db CLI and yield streamed output events. If `signal` aborts
 * (e.g. the client disconnects mid-action), the spawned process tree is killed so
 * a long-running promote/refresh does not keep running unattended.
 */
export async function* runAction(request: ActionRequest, signal?: AbortSignal): AsyncGenerator<ActionEvent> {
  const resolved = await resolveAction(request);
  yield { type: "start", data: `$ pnpm ${resolved.args.join(" ")}  (cwd: ${resolved.cwd})` };

  const child = spawn("pnpm", resolved.args, {
    cwd: resolved.cwd,
    detached: process.platform !== "win32",
    env: process.env,
  });

  const queue: ActionEvent[] = [];
  let resolveNext: (() => void) | null = null;
  const push = (event: ActionEvent) => {
    queue.push(event);
    resolveNext?.();
    resolveNext = null;
  };

  const onChunk = (type: "error" | "log") => (chunk: Buffer) => {
    for (const line of chunk.toString().split("\n")) {
      if (line.trim()) {
        push({ type, data: line });
      }
    }
  };
  child.stdout.on("data", onChunk("log"));
  child.stderr.on("data", onChunk("error"));

  let finished = false;
  child.on("close", (code) => {
    finished = true;
    push({ type: "exit", data: String(code ?? 0) });
  });
  child.on("error", (err) => {
    finished = true;
    push({ type: "error", data: err.message });
    push({ type: "exit", data: "1" });
  });

  const onAbort = () => {
    if (!finished && child.pid) {
      if (process.platform === "win32") {
        child.kill("SIGTERM");
      } else {
        process.kill(-child.pid, "SIGTERM");
      }
      push({ type: "error", data: "aborted — client disconnected" });
    }
  };
  if (signal?.aborted) {
    onAbort();
  } else {
    signal?.addEventListener("abort", onAbort, { once: true });
  }

  try {
    while (true) {
      if (queue.length > 0) {
        const event = queue.shift();
        if (event) {
          yield event;
          if (event.type === "exit") {
            return;
          }
        }
      } else if (finished) {
        return;
      } else {
        await new Promise<void>((resolve) => {
          resolveNext = resolve;
        });
      }
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (child.exitCode === null && child.signalCode === null && child.pid) {
      if (process.platform === "win32") {
        child.kill("SIGTERM");
      } else {
        process.kill(-child.pid, "SIGTERM");
      }
    }
  }
}

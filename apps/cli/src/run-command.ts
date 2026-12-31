/**
 * The command of `branchkit run`: started in the foreground, and in the primary checkout started again once a
 * `git switch` goes to a branch with another database. New variables alone don't do that: an app that reads its env
 * files again can still keep the connections it has.
 */
import { execFile, spawn } from "node:child_process";
import { type FSWatcher, readFileSync, watch } from "node:fs";
import { constants } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

import { CodedError } from "@branchkit/core/errors";
import { onAbort } from "@branchkit/core/on-abort";
import { readWorktreeIdentity, type WorktreeIdentityInfo } from "@branchkit/node/worktree-link";

import { linuxPids, orElse } from "./connections";

/** How long what `run` started gets to end by itself. */
const STOP_MS = 5000;

interface Process {
  parent: number;
  pid: number;
}

/** What `/proc` has on every process. A small container can lack `ps`, or have one that knows no options. */
export const linuxProcesses = (proc = "/proc"): Process[] =>
  linuxPids(proc).flatMap((pid) =>
    // Nothing for one that ended meanwhile.
    orElse<Process[]>([], () => {
      // `pid (name) state parent …`, where the name can hold anything.
      const [state, parent] = readFileSync(`${proc}/${pid}/stat`, "utf8")
        .replace(/^.*\) /s, "")
        .split(" ");

      return state === "Z" ? [] : [{ parent: Number(parent), pid: Number(pid) }];
    })
  );

/** Every process that runs. One that ended but is still listed does not count. */
async function processes(): Promise<Process[]> {
  if (process.platform === "linux") {
    return linuxProcesses();
  }

  const { stdout } = await promisify(execFile)("ps", ["-A", "-o", "pid=,ppid=,stat="]);

  return stdout.split("\n").flatMap((line) => {
    const [pid, parent, state = "Z"] = line.trim().split(/\s+/);

    return state.startsWith("Z") ? [] : [{ parent: Number(parent), pid: Number(pid) }];
  });
}

function signalAll(pids: number[], name: NodeJS.Signals): void {
  for (const pid of pids) {
    orElse(false, () => process.kill(pid, name));
  }
}

/** Stop `root` and everything it started, one by one: npm, for one, does not pass a signal on. */
async function stopTree(root: number): Promise<void> {
  const running = await processes();
  const tree = [root];

  for (const pid of tree) {
    tree.push(...running.filter(({ parent }) => parent === pid).map((child) => child.pid));
  }

  signalAll(tree, "SIGTERM");
  const deadline = Date.now() + STOP_MS;
  let left = tree;

  while (left.length > 0 && Date.now() < deadline) {
    await sleep(50);
    const alive = new Set((await processes()).map(({ pid }) => pid));

    left = left.filter((pid) => alive.has(pid));
  }

  signalAll(left, "SIGKILL");
}

/** Run `command` in the foreground and resolve to its exit code, as a shell would report it. `stop` ends it, with everything it started. */
export function runCommand(command: string[], env: NodeJS.ProcessEnv, stop?: AbortSignal): Promise<number> {
  return new Promise((done, fail) => {
    const child = spawn(command[0], command.slice(1), { env, stdio: "inherit" });
    // ctrl+c reaches the command through the terminal; a signal sent to this process has to be passed on.
    const forward = (name: NodeJS.Signals): void => void child.kill(name);
    // Any end still on the terminal means that: `run -- app </dev/null` gets the key press too.
    const onTerminal = process.stdin.isTTY || process.stdout.isTTY || process.stderr.isTTY;
    const interrupt = onTerminal ? (): void => undefined : forward;

    process.on("SIGTERM", forward).on("SIGHUP", forward).on("SIGINT", interrupt);
    let stopped: Promise<void> | undefined;

    onAbort(stop, () => {
      // Where the other processes can't be listed, only the command itself.
      stopped = child.pid === undefined ? undefined : stopTree(child.pid).catch(() => void child.kill());
    });

    const settle = (): void => void process.off("SIGTERM", forward).off("SIGHUP", forward).off("SIGINT", interrupt);

    child.on("error", (error: NodeJS.ErrnoException) => {
      settle();
      fail(error.code === "ENOENT" ? new CodedError(`command not found: ${command[0]}`, { code: "NO_PROGRAM" }) : error);
    });

    child.on("close", (code, name) => {
      const end = (): void => {
        settle();
        done(code ?? 128 + constants.signals[name as NodeJS.Signals]);
      };

      // What it started can live longer than the command itself, and still hold the port.
      void (stopped ?? Promise.resolve()).then(end);
    });
  });
}

const SIGNALS = ["SIGHUP", "SIGINT", "SIGTERM"] as const;

/** Git writes HEAD more than once during a rebase, and its hooks still run then. */
const SETTLE_MS = 150;

/**
 * Run `command` in the primary checkout at `dir`, with the variables that `envFor` gives for what it is on, and start it
 * again when that becomes a branch with another database. On a detached HEAD it goes on as it is.
 */
export async function runInPrimary(
  dir: string,
  command: string[],
  say: (line: string) => void,
  envFor: (identity: WorktreeIdentityInfo) => Promise<NodeJS.ProcessEnv>
): Promise<number> {
  let identity = await readWorktreeIdentity(dir);
  let started: { branchDb: string | null; stop: AbortController } | undefined;
  let timer: NodeJS.Timeout | undefined;
  /** The exit code after a signal that came while the command was being stopped: it is not started again then. */
  let ended: number | undefined;
  const end = (name: NodeJS.Signals): void => void (ended ??= 128 + constants.signals[name]);

  const look = async (): Promise<void> => {
    const { branch, branchDb } = await readWorktreeIdentity(dir);

    if (!started || started.stop.signal.aborted || branch === null || branchDb === started.branchDb) {
      return;
    }

    say(`branchkit: ${branch} uses another database, so ${command[0]} is started again`);

    for (const name of SIGNALS) {
      process.on(name, end);
    }

    started.stop.abort();
  };

  let watcher: FSWatcher | undefined;

  try {
    watcher = watch(identity.commonDir, (_event, name) => {
      if (name !== "HEAD") {
        return;
      }

      clearTimeout(timer);
      // Halfway a git command it can't be read: the next change of HEAD looks again.
      timer = setTimeout(() => void look().catch(() => undefined), SETTLE_MS);
    });

    watcher.on("error", () => undefined);
  } catch {
    // The system can be out of watches. Then the command still runs, on the database it began with.
  }

  try {
    for (;;) {
      const env = await envFor(identity);
      // The user can have chosen a database for the branch now, or have switched to another one.
      const { branch } = identity;

      identity = await readWorktreeIdentity(dir);

      if (identity.branch !== branch) {
        continue;
      }

      started = { branchDb: identity.branchDb, stop: new AbortController() };
      const code = await runCommand(command, env, started.stop.signal);

      for (const name of SIGNALS) {
        process.off(name, end);
      }

      if (!started.stop.signal.aborted) {
        return code;
      }

      if (ended !== undefined) {
        return ended;
      }

      identity = await readWorktreeIdentity(dir);
    }
  } finally {
    // A look that has begun by now has nothing left to stop.
    started = undefined;
    clearTimeout(timer);
    watcher?.close();
  }
}

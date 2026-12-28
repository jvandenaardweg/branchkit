import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readWorktreeIdentity, recordBranchDb } from "@branchkit/node/worktree-link";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { linuxProcesses, runCommand, runInPrimary } from "./run-command";
import { pretendPlatform, programsIn } from "./testing/on-path";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();

  return { ...fs, watch: vi.fn(fs.watch) };
});

vi.mock("@branchkit/node/worktree-link", async (original) => {
  const link = await original<typeof import("@branchkit/node/worktree-link")>();

  return { ...link, readWorktreeIdentity: vi.fn(link.readWorktreeIdentity) };
});

let dir: string;
const git = (...args: string[]): string => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
const at = (file: string): string => join(dir, file);
const lines = (file: string): string[] => (existsSync(at(file)) ? readFileSync(at(file), "utf8").trim().split("\n") : []);

/** Whether a process is there and has not ended. */
const isRunning = (pid: string): boolean => {
  try {
    return !execFileSync("ps", ["-o", "stat=", "-p", pid], { encoding: "utf8" }).trim().startsWith("Z");
  } catch {
    return false;
  }
};

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-run-")));
  execFileSync("git", ["init", "-q", "-b", "main", dir]);
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "init");
});

afterEach(() => {
  say.mockClear();
  rmSync(dir, { force: true, recursive: true });
});

const say = vi.fn();
const started = (count: number) => vi.waitFor(() => expect(lines("started")).toHaveLength(count), { interval: 20, timeout: 10_000 });

it("starts a command again after a switch to another database, with all that it started, and not after any other", async () => {
  // An app behind a script that passes no signal on, as npm is, which ends by itself once there is a file `stop`.
  const app = `const fs = require("node:fs");
    fs.appendFileSync("started", process.env.DB + " " + process.pid + "\\n");
    setInterval(() => fs.existsSync("stop") && process.exit(5), 20);`;

  writeFileSync(at("app.js"), app);
  writeFileSync(at("script.sh"), `trap "" TERM\n"${process.execPath}" app.js\nexit $?\n`);

  for (const branch of ["feature/a", "other"]) {
    git("branch", branch);
  }

  await recordBranchDb(dir, "feature/a", [], "shop_dev_feature_a");
  const said: string[] = [];

  const envFor = async (): Promise<NodeJS.ProcessEnv> => ({
    ...process.env,
    DB: (await readWorktreeIdentity(dir)).branchDb ?? "base",
  });

  const ended = runInPrimary(dir, ["sh", "-c", `cd "${dir}" && exec sh script.sh`], (line) => said.push(line), envFor);

  await started(1);
  git("switch", "-q", "other");
  git("switch", "-q", "feature/a");
  await started(2);
  const [first, second] = lines("started").map((line) => line.split(" "));

  expect([first[0], second[0]]).toEqual(["base", "shop_dev_feature_a"]);
  expect(isRunning(first[1])).toBe(false);
  expect(said).toEqual(["branchkit: feature/a uses another database, so sh is started again"]);

  // As a bisect does: the app goes on.
  git("switch", "-q", "--detach");
  git("switch", "-q", "feature/a");

  await new Promise((done) => {
    setTimeout(done, 400);
  });

  expect(isRunning(second[1])).toBe(true);
  writeFileSync(at("stop"), "");
  expect(await ended).toBe(5);
  expect(lines("started")).toHaveLength(2);
}, 30_000);

it("does not start a command twice when the user chose a database for the branch just before", async () => {
  git("switch", "-q", "-c", "feature/a");

  const envFor = async (): Promise<NodeJS.ProcessEnv> => {
    await recordBranchDb(dir, "feature/a", [], "shop_dev_feature_a");
    // Git writes HEAD again.
    git("switch", "-q", "feature/a");

    return process.env;
  };

  const command = ["sh", "-c", `echo run >> "${at("started")}"; sleep 0.6; exit 3`];

  expect(await runInPrimary(dir, command, say, envFor)).toBe(3);
  expect(lines("started")).toHaveLength(1);
  expect(say).not.toHaveBeenCalled();
});

it("asks for the variables again when the branch was switched meanwhile", async () => {
  git("branch", "feature/a");
  await recordBranchDb(dir, "feature/a", [], "shop_dev_feature_a");
  const read: Array<string | null> = [];

  const envFor = async (): Promise<NodeJS.ProcessEnv> => {
    const { branchDb } = await readWorktreeIdentity(dir);

    read.push(branchDb);
    git("switch", "-q", "feature/a");

    return { ...process.env, DB: branchDb ?? "base" };
  };

  expect(await runInPrimary(dir, ["sh", "-c", `echo "$DB" >> "${at("started")}"`], say, envFor)).toBe(0);
  expect(read).toEqual([null, "shop_dev_feature_a"]);
  expect(lines("started")).toEqual(["shop_dev_feature_a"]);
});

it("says nothing about a switch once the command has ended, also when it was looking at that already", async () => {
  git("branch", "feature/a");
  await recordBranchDb(dir, "feature/a", [], "shop_dev_feature_a");
  const command = ["sh", "-c", `echo run >> "${at("started")}"; until [ -e "${at("stop")}" ]; do sleep 0.02; done`];
  const listening = process.listenerCount("SIGTERM");
  const ended = runInPrimary(dir, command, say, () => Promise.resolve(process.env));

  await started(1);
  const reading = vi.mocked(readWorktreeIdentity);
  let goOn: () => void = () => undefined;

  const afterwards = new Promise<void>((resolve) => {
    goOn = resolve;
  });

  const before = reading.mock.calls.length;

  reading.mockImplementationOnce((path) => afterwards.then(() => readWorktreeIdentity(path)));
  git("switch", "-q", "feature/a");
  await vi.waitFor(() => expect(reading.mock.calls.length).toBeGreaterThan(before), { interval: 20, timeout: 5000 });
  writeFileSync(at("stop"), "");
  expect(await ended).toBe(0);

  goOn();
  expect(await reading.mock.results[before].value).toMatchObject({ branchDb: "shop_dev_feature_a" });
  expect(say).not.toHaveBeenCalled();
  expect(process.listenerCount("SIGTERM")).toBe(listening);
});

it("ends on a signal that comes while the command is being stopped for a switch", async () => {
  git("branch", "feature/a");
  await recordBranchDb(dir, "feature/a", [], "shop_dev_feature_a");

  const app = `process.on("SIGTERM", () => setTimeout(() => process.exit(0), 500));
    require("node:fs").appendFileSync(${JSON.stringify(at("started"))}, "run\\n");
    setInterval(() => undefined, 1000);`;

  const ended = runInPrimary(dir, [process.execPath, "-e", app], say, () => Promise.resolve(process.env));

  await started(1);
  git("switch", "-q", "feature/a");
  await vi.waitFor(() => expect(say).toHaveBeenCalledTimes(1), { interval: 20, timeout: 5000 });
  process.emit("SIGTERM", "SIGTERM");

  expect(await ended).toBe(143);
  expect(lines("started")).toHaveLength(1);
}, 15_000);

it("starts a command without a watch when the system has none left", async () => {
  vi.mocked(watch).mockImplementationOnce(() => {
    throw new Error("ENOSPC: System limit for number of file watchers reached");
  });

  expect(await runInPrimary(dir, ["sh", "-c", "exit 4"], say, () => Promise.resolve(process.env))).toBe(4);
});

it("goes on without a watch that fails later", async () => {
  await runInPrimary(dir, ["sh", "-c", "exit 0"], say, () => {
    vi.mocked(watch).mock.results.at(-1)?.value.emit("error", new Error("EMFILE"));

    return Promise.resolve(process.env);
  });
});

it("goes on when git's folder can't be read halfway a git command, and looks again at the next change", async () => {
  git("branch", "feature/a");
  await recordBranchDb(dir, "feature/a", [], "shop_dev_feature_a");
  const app = `require("node:fs").appendFileSync("${at("started")}", "app\\n"); setInterval(() => {}, 1000);`;
  const ended = runInPrimary(dir, [process.execPath, "-e", app], say, () => Promise.resolve(process.env));

  await started(1);
  const onChange = vi.mocked(watch).mock.lastCall?.at(-1) as unknown as (event: string, name: string) => void;
  // No repository without its HEAD.
  const head = readFileSync(at(".git/HEAD"), "utf8");

  rmSync(at(".git/HEAD"));
  onChange("rename", "HEAD");

  await new Promise((done) => {
    setTimeout(done, 400);
  });

  expect(say).not.toHaveBeenCalled();
  writeFileSync(at(".git/HEAD"), head.replace("main", "feature/a"));
  await started(2);
  expect(say).toHaveBeenCalledTimes(1);
  process.emit("SIGTERM", "SIGTERM");
  expect(await ended).toBe(143);
}, 15_000);

describe("runCommand", () => {
  const { env } = process;

  /** What a signal to this process does to the command, without sending one: that would stop the tests. */
  const signalled = (name: NodeJS.Signals, before: ReadonlySet<unknown>): void => {
    for (const listener of process.listeners(name).filter((found) => !before.has(found))) {
      (listener as (signal: string) => void)(name);
    }
  };

  it("resolves to the exit code as a shell has it", async () => {
    expect(await runCommand(["sh", "-c", "exit 7"], env)).toBe(7);
    expect(await runCommand(["sh", "-c", "kill -KILL $$"], env)).toBe(137);
  });

  it("says which command there is not, and passes on why another can't be started", async () => {
    await expect(runCommand([at("nope")], env)).rejects.toThrow(`command not found: ${at("nope")}`);
    writeFileSync(at("plain"), "not a program");
    await expect(runCommand([at("plain")], env)).rejects.toThrow("EACCES");
    // Nothing of it is left to hear a signal, nor does a stop for it find anything.
    const stop = new AbortController();
    const running = runCommand([at("nope")], env, stop.signal);

    stop.abort();
    await expect(running).rejects.toThrow("command not found");
  });

  it.each([
    { exit: 143, isTTY: false, signal: "SIGTERM" as const },
    { exit: 129, isTTY: true, signal: "SIGHUP" as const },
    { exit: 130, isTTY: false, signal: "SIGINT" as const },
    // The terminal gives the command ctrl+c itself: a second one would cut its clean-up short.
    { exit: 0, isTTY: true, signal: "SIGINT" as const },
  ])("passes $signal on, on a terminal: $isTTY", async ({ exit, isTTY, signal }) => {
    const tty = Object.getOwnPropertyDescriptor(process.stderr, "isTTY");

    Object.defineProperty(process.stderr, "isTTY", { configurable: true, value: isTTY });
    const listeners = (): number => process.listenerCount(signal);
    const [count, before] = [listeners(), new Set<unknown>(process.listeners(signal))];

    try {
      const running = runCommand(["sh", "-c", `echo >> "${at("started")}"; exec sleep 0.5`], env);

      await started(1);
      signalled(signal, before);
      expect(await running).toBe(exit);
      expect(listeners()).toBe(count);
    } finally {
      Object.defineProperty(process.stderr, "isTTY", tty ?? { configurable: true, value: undefined });
    }
  });

  it.each(["darwin", "linux"] as const)("stops the command, whichever way the processes are listed (%s)", async (platform) => {
    const restore = pretendPlatform(platform);

    try {
      const stop = new AbortController();
      const running = runCommand(["sh", "-c", `echo >> "${at("started")}"; exec sleep 30`], env, stop.signal);

      await started(1);
      stop.abort();
      expect(await running).toBe(143);
    } finally {
      restore();
    }
  });

  it("stops at least the command itself where the other processes can't be listed", async () => {
    const restore = pretendPlatform("darwin");

    vi.stubEnv("PATH", programsIn(at("bin"), {}));

    try {
      const stop = new AbortController();
      const app = `require("node:fs").writeFileSync("${at("started")}", "app\\n"); setInterval(() => {}, 1000);`;
      const running = runCommand([process.execPath, "-e", app], env, stop.signal);

      await started(1);
      stop.abort();
      expect(await running).toBe(143);
    } finally {
      restore();
      vi.unstubAllEnvs();
    }
  });

  it("kills what does not end by itself, after five seconds", async () => {
    const stop = new AbortController();
    const running = runCommand(["sh", "-c", `trap "" TERM; echo >> "${at("started")}"; while :; do sleep 1; done`], env, stop.signal);

    await started(1);
    const from = Date.now();

    stop.abort();
    expect(await running).toBe(137);
    expect(Date.now() - from).toBeGreaterThan(4900);
  }, 15_000);
});

it("reads /proc for what runs: whatever its name holds, and not what ended", () => {
  const stats = {
    1: "1 (systemd) S 0 1 1 0",
    20: "20 (next-server (v1) S 1 20 20 0",
    21: "21 (a) R 7 (b) S 20 20 20 0",
    22: "22 (defunct) Z 20 20 20 0",
  };

  for (const [pid, stat] of Object.entries(stats)) {
    mkdirSync(at(`proc/${pid}`), { recursive: true });
    writeFileSync(at(`proc/${pid}/stat`), `${stat}\n`);
  }

  // It ended between the list and the look; and what is no process.
  mkdirSync(at("proc/23"));
  mkdirSync(at("proc/sys"));

  expect(linuxProcesses(at("proc"))).toEqual([
    { parent: 0, pid: 1 },
    { parent: 1, pid: 20 },
    { parent: 20, pid: 21 },
  ]);
});

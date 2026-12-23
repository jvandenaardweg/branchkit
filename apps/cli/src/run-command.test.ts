import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readWorktreeIdentity, recordBranchDb } from "@branchkit/node/worktree-link";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { runInPrimary } from "./run-command";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, watch: vi.fn(fs.watch) };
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

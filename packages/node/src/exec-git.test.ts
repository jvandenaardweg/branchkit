import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { askingGitOnce, execGit } from "./exec-git";

let repo: string;

beforeEach(async () => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-exec-git-")));
  await execGit(["-C", repo, "init", "-q"]);
});

afterEach(() => {
  rmSync(repo, { force: true, recursive: true });
});

const name = (): Promise<string> =>
  execGit(["-C", repo, "config", "user.name"]).then(
    ({ stdout }) => stdout.trim(),
    () => "failed"
  );

const rename = (to: string): Promise<unknown> => execGit(["-C", repo, "config", "user.name", to], { changes: true });

it("asks git again each time", async () => {
  await rename("a");
  expect(await name()).toBe("a");
  await rename("b");
  expect(await name()).toBe("b");
});

it("asks the same question once in what only reads, and again the next time that runs", async () => {
  await rename("a");

  const names = askingGitOnce(async (to: string) => {
    const first = await name();

    // As another program does.
    execFileSync("git", ["-C", repo, "config", "user.name", to]);

    return [first, await name()];
  });

  expect(await names("b")).toEqual(["a", "a"]);
  expect(await names("c")).toEqual(["b", "b"]);
  expect(await name()).toBe("c");
});

it("asks again after a command that changes something, also what was asked meanwhile", async () => {
  await rename("a");

  const names = askingGitOnce(async () => {
    const [first] = await Promise.all([name(), rename("b")]);

    return [first, await name()];
  });

  expect((await names())[1]).toBe("b");
});

it("keeps a failure too", async () => {
  await rename("a");

  const failures = askingGitOnce(async () => {
    const ask = () => execGit(["-C", repo, "rev-parse", "--verify", "HEAD"]).catch((error: unknown) => error);
    const first = await ask();

    return (await ask()) === first && first instanceof Error;
  });

  expect(await failures()).toBe(true);
});

import { describe, expect, it } from "vitest";
import { inspectRepoDir, type PathExists } from "./repo-inspect";

function fakeExists(paths: string[]): PathExists {
  const set = new Set(paths);
  return (path) => set.has(path);
}

describe("inspectRepoDir", () => {
  it("detects a git repo with prisma migrations", () => {
    const exists = fakeExists(["/repo/.git", "/repo/prisma/migrations"]);
    expect(inspectRepoDir("/repo", exists)).toEqual({
      path: "/repo",
      defaultName: "repo",
      isGitRepo: true,
      hasPrismaMigrations: true,
    });
  });

  it("detects a git repo without prisma migrations", () => {
    const exists = fakeExists(["/repo/.git"]);
    const pick = inspectRepoDir("/repo", exists);
    expect(pick.isGitRepo).toBe(true);
    expect(pick.hasPrismaMigrations).toBe(false);
  });

  it("flags a plain directory as not a git repo", () => {
    const pick = inspectRepoDir("/plain", fakeExists([]));
    expect(pick.isGitRepo).toBe(false);
    expect(pick.hasPrismaMigrations).toBe(false);
  });

  it("prefills the default name from the directory basename", () => {
    expect(inspectRepoDir("/Users/x/Projects/my-app", fakeExists([])).defaultName).toBe("my-app");
  });
});

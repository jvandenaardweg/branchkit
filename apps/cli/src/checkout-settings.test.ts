import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { clearGitCaches } from "@branchkit/node/git";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type CloneSettings, loadSettings } from "./checkout-settings";
import { type SavedSettings, writeSettings } from "./settings";

const url = "postgres://localhost:5432/shop";

describe("the settings of a checkout", () => {
  let tmp = "";
  let repo = "";
  const git = (...args: string[]): string =>
    execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
  const project = (content: object, dir = repo): void => writeFileSync(join(dir, "branchkit.json"), JSON.stringify(content));
  const commit = (content: object): void => {
    project(content);
    git("add", "-A");
    git("commit", "-q", "-m", "settings");
  };
  const load = (saved?: Omit<SavedSettings, "url">): Promise<CloneSettings> => {
    clearGitCaches();
    const settingsFile = join(repo, ".git", "branchkit.json");
    if (saved) {
      writeSettings(settingsFile, { ...saved, url });
    }
    return loadSettings({ mainWorktreeRoot: repo, settingsFile });
  };
  const mainKey = async (): Promise<string> => (await load()).main.envKey.value;

  beforeEach(() => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-settings-")));
    repo = join(tmp, "repo");
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    git("commit", "-q", "--allow-empty", "-m", "init");
  });
  afterEach(() => rmSync(tmp, { recursive: true }));

  it("are the defaults without any file, then what is saved, then what the project says", async () => {
    const at = async (saved?: Omit<SavedSettings, "url">) => {
      const { envFile, envKey, injection } = (await load(saved)).at(repo);
      return { envFile, envKey, injection };
    };
    expect(await at()).toEqual({
      envFile: { source: "default", value: null },
      envKey: { source: "default", value: "DATABASE_URL" },
      injection: { autoDetect: true, format: "dotenv", key: "DATABASE_URL", mode: "file", targetFile: ".env.local" },
    });
    expect(await at({ envKey: "DATABASE_URL" })).toMatchObject({ envFile: { source: "default" }, envKey: { source: "saved" } });
    const saved = { envFile: ".env.mine", envKey: "MY_URL" };
    expect(await at(saved)).toMatchObject({
      envFile: { source: "saved", value: ".env.mine" },
      envKey: { source: "saved", value: "MY_URL" },
    });
    project({ envKey: "POSTGRES_URL" });
    expect(await at(saved)).toMatchObject({
      envFile: { source: "saved", value: ".env.mine" },
      envKey: { source: "project", value: "POSTGRES_URL" },
      injection: { autoDetect: false, key: "POSTGRES_URL", targetFile: ".env.mine" },
    });
    project({ envFile: "./apps/web/.envrc" });
    expect(await at(saved)).toMatchObject({
      envFile: { source: "project", value: "apps/web/.envrc" },
      envKey: { source: "saved", value: "MY_URL" },
      injection: { format: "shell", targetFile: "apps/web/.envrc" },
    });
  });

  it("add what is saved for a merge to what the project says, which wins", async () => {
    project({ merge: { refs: { "note.item_id": "item" }, skip: ["audit"] } });
    const saved = { refs: { "log.user_id": "users", "note.item_id": "other" }, skip: ["audit", "sessions"] };
    expect((await load({ envKey: "DATABASE_URL", merge: saved })).at(repo).merge).toEqual({
      project: { refs: { "note.item_id": "item" }, skip: ["audit"] },
      saved: { refs: { "log.user_id": "users" }, skip: ["sessions"] },
    });
  });

  it("are a branch's own, or else the main branch's, which the base is always looked up with", async () => {
    git("branch", "old");
    commit({ envKey: "POSTGRES_URL", migrations: "db/migrations/" });
    git("branch", "renames");
    const worktree = (name: string): string => {
      git("worktree", "add", "-q", join(tmp, name), name);
      return join(tmp, name);
    };
    const [old, renames] = ["old", "renames"].map(worktree);
    project({ envKey: "OTHER_URL", migrations: "elsewhere" }, renames);

    const settings = await load();
    const values = [old, renames, repo].map((path) => settings.at(path).envKey.value);
    expect(values).toEqual(["POSTGRES_URL", "OTHER_URL", "POSTGRES_URL"]);
    expect(settings.main).toMatchObject({ envKey: { value: "POSTGRES_URL" }, migrations: "db/migrations" });

    // Also with that branch in the primary checkout.
    git("switch", "-q", "-c", "theirs");
    project({ envKey: "THEIR_URL" });
    const switched = await load();
    expect([switched.main.envKey.value, switched.at(repo).envKey.value]).toEqual(["POSTGRES_URL", "THEIR_URL"]);
  });

  it("are as they are in the primary checkout while that is on the main branch, committed or not", async () => {
    project({ envKey: "NEW_URL" });
    expect(await mainKey()).toBe("NEW_URL");
    commit({ envKey: "POSTGRES_URL" });
    project({ envKey: "NEW_URL" });
    expect(await mainKey()).toBe("NEW_URL");
    rmSync(join(repo, "branchkit.json"));
    expect(await mainKey()).toBe("DATABASE_URL");
    // A folder with that name is something else.
    mkdirSync(join(repo, "branchkit.json"));
    expect(await mainKey()).toBe("DATABASE_URL");
  });

  it("are those of origin while the main branch here is behind, or not there", async () => {
    commit({ envKey: "POSTGRES_URL" });
    const clone = join(tmp, "clone");
    git("clone", "-q", repo, clone);
    repo = clone;
    git("reset", "-q", "--hard", "HEAD~");
    expect(await mainKey()).toBe("POSTGRES_URL");
    git("switch", "-q", "-c", "feature");
    expect(await mainKey()).toBe("POSTGRES_URL");
    git("branch", "-q", "-D", "main");
    expect(await mainKey()).toBe("POSTGRES_URL");
    // Taken out on the main branch, and not pushed yet.
    git("switch", "-q", "main");
    git("rm", "-q", "branchkit.json");
    git("commit", "-q", "-m", "remove");
    expect(await mainKey()).toBe("DATABASE_URL");
  });

  it("go by the checkout where git doesn't say which branch is the main one", async () => {
    git("branch", "-q", "-m", "main", "trunk");
    project({ envKey: "POSTGRES_URL" });
    expect(await mainKey()).toBe("POSTGRES_URL");
  });

  it("in a bare repository, never take the saved setup for the project's file", async () => {
    commit({ envKey: "POSTGRES_URL" });
    const bare = join(tmp, "bare.git");
    git("clone", "-q", "--bare", repo, bare);
    clearGitCaches();
    const settingsFile = join(bare, "branchkit.json");
    writeSettings(settingsFile, { envKey: "MY_URL", url });
    const settings = await loadSettings({ mainWorktreeRoot: bare, settingsFile });
    expect([settings.main.envKey, settings.at(bare).envKey, settings.main.project?.warnings]).toEqual([
      { source: "project", value: "POSTGRES_URL" },
      { source: "project", value: "POSTGRES_URL" },
      [],
    ]);
  });

  it("are refused while the file that they come from can't be used, with its name", async () => {
    git("branch", "feature");
    git("worktree", "add", "-q", join(tmp, "feature"), "feature");
    writeFileSync(join(tmp, "feature", "branchkit.json"), "{");
    const settings = await load();
    expect(settings.main.envKey.value).toBe("DATABASE_URL");
    expect(() => settings.at(join(tmp, "feature"))).toThrow(`${join(tmp, "feature", "branchkit.json")} is not valid JSON`);
    commit({ envKey: "NOT OK" });
    await expect(load()).rejects.toThrow(`envKey in ${join(repo, "branchkit.json")} is not a valid variable name`);
    git("switch", "-q", "-c", "other");
    await expect(load()).rejects.toThrow("envKey in branchkit.json on main is not a valid variable name");
  });
});

/**
 * A project with a `branchkit.json` of its own, as the people who work on it meet it: against a real Postgres
 * (testcontainers) and real git worktrees. Needs Docker and pg_dump/pg_restore on PATH; skips (never fails) without them.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { clearGitCaches } from "@branchkit/node/git";
import { beforeEach, describe, expect, it } from "vitest";

import { followSwitch } from "./commands/follow";
import { guided, key } from "./testing/guided";
import { useProject } from "./testing/project";
import { systemPgMajor } from "./testing/system-pg";

const major = systemPgMajor();
const suite = major === null ? describe.skip : describe;

suite("a project with settings of its own", () => {
  const project = useProject(major as number);
  const { cli, dbNames, git, ok, uriFor } = project;
  const read = (...path: string[]): string => readFileSync(join(...path), "utf8");
  const saved = (): string => join(project.repo, ".git", "branchkit.json");
  const write = (dir: string, content: object): void => writeFileSync(join(dir, "branchkit.json"), JSON.stringify(content));
  /** Has it on the main branch, as a pull does. */
  function commit(content: object): void {
    write(project.repo, content);
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "settings");
  }

  beforeEach(() => writeFileSync(join(project.repo, ".env"), `POSTGRES_URL=${uriFor("shop")}\n`));

  it("works for a teammate without any setup, also on a branch from before the file", async () => {
    const { hotfix, repo } = project;
    const alone = await cli(["new", "--worktree", hotfix]);
    expect(alone).toMatchObject({ code: 2, err: expect.stringContaining(`add a DATABASE_URL line to ${join(repo, ".env")}`) });

    // On a branch it does not say where the base is, and what does help from there works.
    write(hotfix, { envKey: "POSTGRES_URL" });
    const early = await cli(["new", "--worktree", hotfix]);
    expect(early).toMatchObject({ code: 2, err: expect.stringContaining("until then, run `branchkit init --env-key POSTGRES_URL`") });
    await ok("init", "--no-snapshot", "--env-key", "POSTGRES_URL", "--worktree", hotfix);
    expect((await ok("status", "--worktree", hotfix)).err).not.toContain("error");
    for (const file of [saved(), join(hotfix, "branchkit.json")]) {
      rmSync(file);
    }

    commit({ envKey: "POSTGRES_URL" });
    await ok("new", "--worktree", hotfix);
    expect(existsSync(saved())).toBe(false);
    expect(read(hotfix, ".env.local")).toContain(`POSTGRES_URL=${uriFor("shop_dev_hotfix")}`);
    expect(JSON.parse((await ok("env", "--json", "--worktree", hotfix)).out)).toMatchObject({
      env: { POSTGRES_URL: uriFor("shop_dev_hotfix") },
    });

    writeFileSync(join(repo, ".env"), "");
    const none = await cli(["new", "--worktree", hotfix]);
    expect(none).toMatchObject({ code: 2, err: expect.stringContaining("add a POSTGRES_URL line") });
    // The one that --url gives is kept, as nothing else says where the base is.
    const third = join(project.tmp, "third");
    git("worktree", "add", "-q", third);
    const { err } = await ok("use-base", "--worktree", third, "--url", uriFor("shop"), "--yes");
    expect(err).toContain("no env file here has a POSTGRES_URL");
    expect(JSON.parse(read(saved()))).toMatchObject({ injection: { key: "DATABASE_URL" } });
  }, 60_000);

  it("finds the base in the env file that the project names", async () => {
    const { hotfix, repo } = project;
    writeFileSync(join(repo, ".env"), "");
    for (const dir of [repo, hotfix]) {
      mkdirSync(join(dir, "apps", "web"), { recursive: true });
    }
    writeFileSync(join(repo, "apps", "web", ".env"), `DATABASE_URL=${uriFor("shop")}\n`);
    commit({ envFile: "apps/web/.env" });
    // The file of another app, with the same variable.
    writeFileSync(join(repo, ".env"), `DATABASE_URL=${uriFor("postgres")}\n`);
    await ok("new", "--worktree", hotfix);
    expect(read(hotfix, "apps", "web", ".env")).toContain(`DATABASE_URL=${uriFor("shop_dev_hotfix")}`);
  }, 60_000);

  it("wins over a setup that was saved before, which stays as it is", async () => {
    const { hotfix, repo } = project;
    await ok("init", "--no-snapshot", "--url", uriFor("shop"), "--env-path", ".env.mine", "--worktree", repo);
    const before = read(saved());
    commit({ envKey: "POSTGRES_URL" });
    await ok("new", "--worktree", hotfix);
    expect(read(hotfix, ".env.mine")).toContain(`POSTGRES_URL=${uriFor("shop_dev_hotfix")}`);
    expect(read(saved())).toBe(before);
  }, 60_000);

  it("never has a branch decide which database is the base, also not in the primary checkout", async () => {
    const { hotfix, repo } = project;
    writeFileSync(join(repo, ".env"), `POSTGRES_URL=${uriFor("shop")}\nOTHER_URL=${uriFor("postgres")}\n`);
    commit({ envKey: "POSTGRES_URL" });
    write(hotfix, { allowRemote: true, envKey: "OTHER_URL", url: "postgres://db.example.com/app" });
    const { err } = await ok("new", "--worktree", hotfix);
    expect(err).toContain(`warning: allowRemote in ${join(hotfix, "branchkit.json")} does nothing`);
    expect(err).toContain(`warning: url in ${join(hotfix, "branchkit.json")} does nothing`);
    expect(read(hotfix, ".env.local")).toContain(`OTHER_URL=${uriFor("shop_dev_hotfix")}`);

    git("switch", "-q", "-c", "theirs");
    write(repo, { envKey: "OTHER_URL" });
    expect(JSON.parse((await ok("status", "--json", "--worktree", repo)).out)).toMatchObject({ base: "shop" });
  }, 60_000);

  it("never gets a password in a file that git would take along", async () => {
    const { feature, hotfix, repo } = project;
    for (const [envFile, why] of [
      ["config.env", "git does not ignore config.env, which the project's branchkit.json names — add it to .gitignore"],
      [".gitignore", "the project's branchkit.json names that file"],
      [".git/config", "is a file of git itself"],
    ]) {
      commit({ envFile, envKey: "POSTGRES_URL" });
      const { code, err } = await cli(["new", "--worktree", hotfix]);
      expect([code, err]).toEqual([2, expect.stringContaining(why)]);
    }
    // To git, `:/safe.env` is a pattern for the file `safe.env`, which it does ignore.
    mkdirSync(join(hotfix, ":"));
    writeFileSync(join(hotfix, ".gitignore"), ".env*\n/safe.env\n");
    commit({ envFile: ":/safe.env", envKey: "POSTGRES_URL" });
    expect((await cli(["new", "--worktree", hotfix])).err).toContain("git does not ignore :/safe.env");
    expect(existsSync(join(hotfix, "config.env"))).toBe(false);
    expect(await dbNames()).not.toContain("shop_dev_hotfix");

    // Nor by what leads it back to the base, which overrides the line of the primary checkout in that file.
    commit({ envFile: "config.env", envKey: "POSTGRES_URL" });
    const { err } = await ok("use-base", "--worktree", hotfix);
    expect(err).toContain("config.env is not ignored by git");
    expect(existsSync(join(hotfix, "config.env"))).toBe(false);

    // Nor by the git hook, after a pull on a branch that has its database here.
    commit({ envKey: "POSTGRES_URL" });
    git("switch", "-q", "-c", "here");
    await ok("new", "--worktree", repo);
    expect(read(repo, ".env")).toContain("shop_dev_here");
    writeFileSync(join(repo, ".env"), "");
    write(repo, { envFile: "config.env", envKey: "POSTGRES_URL" });
    clearGitCaches();
    const io = { color: false, confirm: () => Promise.resolve(false), err: () => undefined, out: () => undefined };
    await expect(followSwitch(io, repo, true)).rejects.toThrow("git does not ignore config.env");
    expect(existsSync(join(repo, "config.env"))).toBe(false);
    expect(existsSync(join(feature, "config.env"))).toBe(false);
  }, 60_000);

  it("checks the migrations that it names, and refuses what needs them while they are not there", async () => {
    const { feature, repo } = project;
    writeFileSync(join(repo, ".env"), `DATABASE_URL=${uriFor("shop")}\n`);
    for (const name of ["a", "b"]) {
      mkdirSync(join(repo, name, "drizzle", "meta"), { recursive: true });
      writeFileSync(join(repo, name, "drizzle", "meta", "_journal.json"), JSON.stringify({ dialect: "postgresql", entries: [] }));
    }
    commit({ migrations: "b/drizzle" });
    expect((await cli(["promote", "--yes", "--worktree", feature])).err).toMatch(/checked: +b\/drizzle\n +not checked: +a\/drizzle/);

    commit({ migrations: "db" });
    const why = "there are no Prisma or Drizzle migrations for Postgres in db, which branchkit.json names as their folder";
    expect((await ok("ls", "--worktree", feature)).err).toContain(`warning: ${why}. Until that is right, promote and merge refuse`);
    expect(await cli(["promote", "--yes", "--worktree", feature])).toMatchObject({
      code: 2,
      err: expect.stringContaining(`refusing to promote: ${why}`),
    });
    expect(await cli(["merge", "feature", "--yes", "--worktree", repo])).toMatchObject({
      code: 2,
      err: expect.stringContaining(`refusing to merge: ${why}`),
    });
  }, 60_000);

  it("has every merge go by it, and what is typed for one hold for that one only", async () => {
    const { feature, repo } = project;
    commit({ envKey: "POSTGRES_URL", merge: { refs: { "note.place_id": "place" }, skip: ["audit"] } });
    await ok("init", "--no-snapshot", "--worktree", repo);
    await project.sql(
      "shop",
      "CREATE TABLE audit (id int PRIMARY KEY); CREATE TABLE place (id serial PRIMARY KEY); CREATE TABLE other (id serial PRIMARY KEY); CREATE TABLE note (id int PRIMARY KEY, place_id int)"
    );
    await ok("reset", "--yes", "--worktree", feature);
    await project.sql("shop_dev_feature", "INSERT INTO item VALUES (3)");
    const merge = (...flags: string[]) => ok("merge", "feature", "--yes", ...flags, "--worktree", repo);

    const first = await merge("--ref", "note.place_id=other", "--skip", "audit");
    expect(first.err).toContain("note: with --skip audit --ref note.place_id=place, from the project's branchkit.json");
    expect(first.err).toContain(
      "note: --ref holds for this merge only for note.place_id: the project's branchkit.json says something else"
    );
    expect(first.err).not.toContain("remembered");
    expect(JSON.parse(read(saved()))).not.toHaveProperty("merge");

    await project.sql("shop_dev_feature", "INSERT INTO item VALUES (4)");
    const second = await merge("--ref", "note.place_id=place", "--skip", "other");
    expect(second.err).not.toContain("this merge only");
    expect(second.err).toContain("To give them to your team: `branchkit config --share`");
    expect(JSON.parse(read(saved()))).toMatchObject({ merge: { refs: {}, skip: ["other"] } });
  }, 60_000);

  describe("in the setup", () => {
    it("shows what the project says, and offers only the rest to change", async () => {
      const { repo } = project;
      commit({ envFile: ".env.shared", envKey: "POSTGRES_URL", migrations: "db" });
      const { frames, saved: isSaved } = await guided(
        // Down from the base: right on to the tools. Then the summary, and past the offers.
        [...key("e", "down", "return", "escape", "escape", "return"), ...key("return", "down", "down", "return")],
        { worktree: repo },
        { snapshot: false }
      );
      const all = frames.join("");
      expect(all).toMatch(/Env file +\.env\.shared +from branchkit\.json, ignored by git/);
      expect(all).toMatch(/Variable +POSTGRES_URL +from branchkit\.json/);
      expect(all).toMatch(/Migrations +none found +db, from branchkit\.json/);
      const menu = frames.find((frame) => frame.includes("What do you want to change?")) ?? "";
      expect(menu).toContain("What is from branchkit.json is for everyone who works on this project: change it in that file.");
      expect(menu).not.toMatch(/Env file|Variable/);
      expect(all).toContain("Which pg_dump and pg_restore?");
      expect(isSaved).toBe(true);
      // What is saved is not a copy of it, which would stay behind.
      expect(JSON.parse(read(saved()))).toMatchObject({ injection: { autoDetect: true, key: "DATABASE_URL" }, url: uriFor("shop") });
    }, 60_000);

    it("keeps what was saved of one's own under it, and takes no other choice", async () => {
      const { repo } = project;
      const init = (...flags: string[]) => cli(["init", "--no-snapshot", ...flags, "--worktree", repo]);
      await init("--url", uriFor("shop"), "--env-path", ".env.mine", "--env-key", "MY_URL");
      commit({ envFile: ".env.shared", envKey: "POSTGRES_URL" });
      expect(await init("--env-key", "MY_URL")).toMatchObject({
        code: 2,
        err: "error: envKey is POSTGRES_URL in the project's branchkit.json. Change it there, for everyone",
      });
      expect((await init("--env-path", ".env")).err).toContain("envFile is .env.shared in the project's branchkit.json");
      expect(await init("--env-path", "./.env.shared", "--env-key", "POSTGRES_URL")).toMatchObject({ code: 0 });
      expect(JSON.parse(read(saved()))).toMatchObject({ injection: { key: "MY_URL", targetFile: ".env.mine" } });

      commit({ envFile: ".gitignore" });
      expect((await init()).err).toMatch(/envFile in the project's branchkit\.json can't be used: \.gitignore is tracked by git/);
    }, 60_000);
  });
});

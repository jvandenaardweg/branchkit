/**
 * `undo`: which of the merges, syncs and promotes it takes back. Against a real Postgres of its own (testcontainers) and real git
 * worktrees. Needs Docker and pg_dump/pg_restore on PATH; skips (never fails) without them. What undoing one does is in the tests of `merge`.
 */
import { describe, expect, it } from "vitest";

import { useProject } from "../testing/project";
import { systemPgMajor } from "../testing/system-pg";

const major = systemPgMajor();
const suite = major === null ? describe.skip : describe;

suite("undo", () => {
  const project = useProject(major as number);
  const { cli, ok, sql } = project;
  const own = "shop_dev_feature";
  const other = "shop_dev_hotfix";
  const add = (db: string, id: number): Promise<unknown> => sql(db, `INSERT INTO item VALUES (${id})`);
  const ids = async (db: string): Promise<unknown[]> => (await sql(db, "SELECT id FROM item ORDER BY id")).map(({ id }) => id);
  const undo = (at: string, ...argv: string[]): ReturnType<typeof cli> => cli(["undo", ...argv, "--worktree", at]);
  const inBase = (...argv: string[]): Promise<unknown> => ok(...(argv as [string]), "--yes", "--worktree", project.repo);
  const nothing = "\n`branchkit undo --list` shows what can be undone, and how";

  it("takes back what was done last, on a branch, on the main branch and by name", async () => {
    await ok("new", "--worktree", project.hotfix);

    expect(await undo(project.repo, "--yes")).toMatchObject({
      code: 2,
      err: "error: there is no merge into shop, and no promote, to undo",
    });

    expect(await undo(project.feature, "--yes")).toMatchObject({
      code: 2,
      err: `error: there is no merge, sync or promote of ${own} to undo`,
    });

    await add("shop", 10);
    await ok("sync", "--yes", "--worktree", project.feature);
    const synced = `This takes what was synced from shop just now out of ${own} again.\naborted`;

    // It asks first, and says which one it is.
    expect(await cli(["undo", "--worktree", project.feature], false)).toEqual({ code: 0, err: synced, out: "" });
    expect((await cli(["undo", "feature", "--worktree", project.repo], false)).err).toBe(synced);
    expect(await ids(own)).toContain(10);
    // The base got nothing yet, whoever asks.
    expect((await undo(project.feature, "main")).err).toBe(`error: there is no merge into shop, and no promote, to undo${nothing}`);

    expect(await undo(project.feature, "--yes")).toMatchObject({
      code: 0,
      out: expect.stringContaining(`took the sync with shop out of ${own}`),
    });

    expect(await ids(own)).not.toContain(10);

    await add(own, 20);
    await add(other, 30);
    await inBase("merge", "feature");
    await inBase("merge", "hotfix");

    // On a branch it is about that branch, also when another one was merged later.
    expect((await cli(["undo", "--worktree", project.feature], false)).err).toContain(`merged from ${own} just now out of shop`);
    expect((await cli(["undo", "main", "--worktree", project.feature], false)).err).toContain(`merged from ${other} just now out of shop`);
    expect(await undo(project.repo, "--yes")).toMatchObject({ code: 0 });
    expect(await ids("shop")).toEqual(expect.not.arrayContaining([30]));

    // Once: the merge before it needs its name.
    expect((await undo(project.repo, "--yes")).err).toBe(
      `error: the last merge into shop is undone already. For an earlier one, name its branch${nothing}`
    );

    expect(await undo(project.repo, "feature", "--yes")).toMatchObject({ code: 0 });
    expect(await ids("shop")).not.toContain(20);
  }, 120_000);

  it("knows a promote from what was merged before and after it", async () => {
    await ok("new", "--worktree", project.hotfix);
    await add(own, 20);
    await inBase("merge", "feature");
    await ok("promote", "--yes", "--worktree", project.feature);
    const promote = `which it was before the promote of ${own}, just now`;

    for (const argv of [
      ["undo", "--worktree", project.repo],
      ["undo", "--worktree", project.feature],
      ["undo", "feature", "--worktree", project.repo],
    ]) {
      expect((await cli(argv, false)).err, argv.join(" ")).toContain(promote);
    }

    expect((await undo(project.hotfix, "--yes")).err).toContain(`there is no merge, sync or promote of ${other} to undo`);

    const { merges, promote: listed } = JSON.parse((await undo(project.hotfix, "--list", "--json")).out) as Record<string, unknown>;

    expect({ listed, merges }).toEqual({
      listed: { backup: expect.stringContaining("_bak_"), from: own, promotedAt: expect.stringMatching(/^\d{4}-/) },
      merges: [],
    });

    expect((await undo(project.repo, "--list")).out).toContain(`The promote of ${own} into shop, just now, can be undone too`);

    // A merge that came after it goes first, whoever is named. Only the option of `promote` takes both back.
    await add(other, 30);
    await inBase("merge", "hotfix");
    expect((await cli(["undo", "--worktree", project.repo], false)).err).toContain(`merged from ${other} just now out of shop`);

    expect(await undo(project.repo, "feature", "--yes")).toMatchObject({
      code: 2,
      err: `error: the promote of ${own} is not the last change of shop: 1 merge came after it. To take back all of that at once: \`branchkit promote --undo\`${nothing}`,
    });

    expect((await cli(["promote", "--undo", "--worktree", project.repo], false)).err).toContain(
      "1 merge into shop came after it: what that brought is then only in that backup."
    );

    expect(await undo(project.repo, "--yes")).toMatchObject({ code: 0 });
    expect(JSON.parse((await undo(project.repo, "--yes", "--json")).out)).toMatchObject({ base: "shop", undone: true });
    expect(JSON.parse((await undo(project.repo, "--list", "--json")).out)).toMatchObject({ promote: null });
  }, 120_000);

  it("does not skip an earlier merge to undo the promote before it", async () => {
    await ok("new", "--worktree", project.hotfix);
    await ok("promote", "--yes", "--worktree", project.feature);
    await ok("reset", "--yes", "--worktree", project.hotfix);
    await add(other, 30);
    await inBase("merge", "hotfix");
    await ok("reset", "--yes", "--worktree", project.feature);
    await add(own, 40);
    await inBase("merge", "feature");
    expect(await undo(project.repo, "--yes")).toMatchObject({ code: 0 });

    expect(await undo(project.repo, "--yes")).toMatchObject({ code: 2, err: expect.stringContaining("1 merge came after it") });
    expect(await ids("shop")).toContain(30);
  }, 120_000);

  it("does not undo a promote for a merge after it that can't be undone any more", async () => {
    await ok("new", "--worktree", project.hotfix);
    await ok("promote", "--yes", "--worktree", project.feature);
    await ok("reset", "--yes", "--worktree", project.feature);
    await ok("reset", "--yes", "--worktree", project.hotfix);
    await add(own, 40);
    await inBase("merge", "feature");
    await add(other, 30);
    await inBase("merge", "hotfix");
    await ok("rm", "hotfix", "--yes", "--worktree", project.repo);

    expect(await undo(project.repo, "feature", "--yes")).toMatchObject({
      code: 2,
      err: expect.stringContaining("2 merges came after it"),
    });

    expect((await cli(["promote", "--undo", "--worktree", project.repo], false)).err).toContain("what those brought is then only in");
    expect(await ids("shop")).toEqual(expect.arrayContaining([30, 40]));
  }, 120_000);

  it("needs no database of the branch to undo its promote", async () => {
    await add(own, 20);
    await ok("promote", "--yes", "--worktree", project.feature);
    await ok("rm", "feature", "--yes", "--worktree", project.repo);
    expect(await undo(project.repo, "feature", "--yes")).toMatchObject({ code: 0, out: expect.stringContaining("back as shop") });
    expect(await ids("shop")).not.toContain(20);
  }, 120_000);

  it("refuses where there is nothing that it can be about", async () => {
    expect((await undo(project.hotfix, "--yes")).err).toContain("this worktree has no database of its own to undo anything of");

    expect(await undo(project.repo, "nope", "--yes")).toMatchObject({
      code: 2,
      err: expect.stringContaining('branch "nope" has no database'),
    });

    expect(await undo(project.repo, "feature", "--list")).toMatchObject({
      code: 2,
      err: "error: --list shows everything that can be undone: leave feature out",
    });
  }, 60_000);
});

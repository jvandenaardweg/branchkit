/**
 * Two clones of a repo that work with the same branch database, on a real Postgres: neither drops or replaces it without a word on the other.
 * Needs Docker and pg_dump/pg_restore on PATH; skips (never fails) without them.
 */
import { copyFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { buildContext } from "./context";
import { key } from "./testing/guided";
import { useShop } from "./testing/shop";
import { systemPgMajor } from "./testing/system-pg";
import { pick, press } from "./testing/view-keys";

const major = systemPgMajor();
const suite = major === null ? describe.skip : describe;
const DB = "shop_dev_feat";

suite("a database that two clones use", () => {
  const shop = useShop(major as number);
  const { cli, git, sql } = shop;
  let second: string;
  let ours: string;
  let theirs: string;

  const isThere = async (): Promise<boolean> => (await sql(`SELECT 1 FROM pg_database WHERE datname = '${DB}'`)).length === 1;

  /** Theirs is made first. Ours goes on with it when their worktree is gone, and then that is there again. */
  beforeEach(async () => {
    const { repo, tmp } = shop;

    [ours, second, theirs] = [join(tmp, "ours"), join(tmp, "second"), join(tmp, "theirs")];
    git(repo, "clone", "-q", repo, second);
    copyFileSync(join(repo, ".env"), join(second, ".env"));
    git(second, "worktree", "add", "-q", "-b", "feat", theirs);
    expect(await cli(["new", "--worktree", theirs])).toMatchObject({ code: 0 });
    git(repo, "worktree", "add", "-q", "-b", "feat", ours);
  });

  async function share(): Promise<void> {
    git(second, "worktree", "remove", "--force", theirs);
    expect(await cli(["new", "--worktree", ours])).toMatchObject({ code: 0 });
    git(second, "worktree", "add", "-q", theirs, "feat");
  }

  it("rm needs more than --yes, and says where it is still used", async () => {
    await share();
    const refused = await cli(["rm", "--yes", "--json", "--worktree", ours]);

    expect(refused.code).toBe(2);

    expect(JSON.parse(refused.out)).toMatchObject({
      code: "USED_ELSEWHERE",
      error: expect.stringMatching(/still uses shop_dev_feat: .*theirs \(feat\)\. Ask .* pass --yes --even-if-used$/),
    });

    // From there it is the same.
    expect((await cli(["rm", "--yes", "--worktree", theirs])).err).toContain("ours (feat)");
    git(theirs, "switch", "-q", "-c", "other");
    expect((await cli(["rm", "--yes", "--worktree", ours])).err).toContain("theirs (other)");
    expect((await cli(["ls", "--json", "--worktree", ours])).out).not.toContain("otherUse");
    expect(await isThere()).toBe(true);
    expect(await cli(["rm", "--yes", "--even-if-used", "--worktree", ours])).toMatchObject({ code: 0 });
    expect(await isThere()).toBe(false);
  }, 60_000);

  it("rm asks on a terminal, and drops it after a yes", async () => {
    await share();
    const confirm = vi.fn(() => Promise.resolve(false));

    await cli(["rm", "--worktree", ours], { confirm });

    expect(confirm.mock.calls).toEqual([
      [expect.stringMatching(/^This DROPS .* still uses .*theirs \(feat\)\.$/), undefined, "--yes --even-if-used"],
    ]);

    expect(await isThere()).toBe(true);
    expect(await cli(["rm", "--worktree", ours], { confirm: () => Promise.resolve(true) })).toMatchObject({ code: 0 });
    expect(await isThere()).toBe(false);
  }, 60_000);

  it("reset needs the same, and asks the same on a terminal", async () => {
    await share();
    await sql("CREATE TABLE ours (id int)", DB);
    const confirm = vi.fn(() => Promise.resolve(false));

    expect(await cli(["reset", "--yes", "--worktree", ours])).toMatchObject({
      code: 2,
      err: expect.stringMatching(/nothing is replaced: .* still uses shop_dev_feat: .*theirs \(feat\)\. .* pass --yes --even-if-used/),
    });

    await cli(["reset", "--worktree", ours], { confirm });

    expect(confirm.mock.calls).toEqual([
      [expect.stringMatching(/^This REPLACES .* still uses .*theirs \(feat\)\.$/), undefined, "--yes --even-if-used"],
    ]);

    expect(await sql("SELECT to_regclass('ours') IS NULL AS gone", DB)).toEqual([{ gone: false }]);
    expect(await cli(["reset", "--yes", "--even-if-used", "--worktree", ours])).toMatchObject({ code: 0 });
    expect(await sql("SELECT to_regclass('ours') IS NULL AS gone", DB)).toEqual([{ gone: true }]);
  }, 60_000);

  it("rm asks no more than usual once the other clone has no worktree on it", async () => {
    await share();
    git(second, "worktree", "remove", "--force", theirs);
    expect(await cli(["rm", "--yes", "--worktree", ours])).toMatchObject({ code: 0 });
    expect(await isThere()).toBe(false);
  }, 60_000);

  it("rm also takes the name of one that only the other clone uses", async () => {
    expect((await cli(["rm", DB, "--yes", "--worktree", shop.repo])).err).toContain("theirs (feat)");
    expect(await isThere()).toBe(true);
    expect(await cli(["rm", DB, "--yes", "--even-if-used", "--worktree", shop.repo])).toMatchObject({ code: 0 });
    expect(await isThere()).toBe(false);
  }, 60_000);

  it("the view says it in its question", async () => {
    await share();
    const context = await buildContext({ worktree: ours }, () => undefined);
    const { frames } = await press(context, [pick("reset"), ...key("n"), pick("rm"), ...key("n")]).finally(context.dispose);

    const shown = frames.join("\n").replaceAll(/\s+/g, " ");

    expect(shown).toMatch(/Replace shop_dev_feat [^?]*\? It may still be in use: another clone of this repository still uses/);
    expect(shown).toMatch(/Drop shop_dev_feat\? It may still be in use: another clone of this repository still uses/);
    expect(await isThere()).toBe(true);
  }, 60_000);
});

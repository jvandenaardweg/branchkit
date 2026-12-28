import { describe, expect, it } from "vitest";

import { type DbKind, dbCommentSql, type DbMeta, kindOf, parseDbMeta, setDbComment } from "./db-meta";
import { FakePg } from "./testing/fake-pg";

const at = "2026-12-01T10:00:00.000Z";

/** Comments as Branchkit wrote them before it wrote the kind and the version, word for word. */
const OLDER: Array<[DbKind | undefined, string]> = [
  ["branch", `{"clonedFrom":"shop_snapshot","clonedAt":"${at}","worktreeBranch":"feat/x","worktreePath":"/code/x","worktreeToken":"wt_1"}`],
  // All it had, when it was made again from a checkpoint after it was dropped.
  ["branch", `{"restoredAt":"${at}","restoredFrom":"ckpt_shop_dev_x_before"}`],
  ["branch", `{"mergedFrom":"shop_dev_y","mergedAt":"${at}","start":"a1"}`],
  ["checkpoint", `{"checkpointName":"before","checkpointOf":"shop_dev_x","clonedAt":"${at}","start":"a1","startPoint":"1/2"}`],
  ["shadow", `{"shadowOf":"shop_dev_x","clonedAt":"${at}"}`],
  ["snapshot", `{"baseWrites":"12","clonedFrom":"shop_development","snapshotAt":"${at}","startId":"a1","syncPoint":"1/2"}`],
  ["base", `{"promotedFrom":"shop_dev_x","promotedAt":"${at}"}`],
  ["base", `{"restoredFrom":"shop_development_bak_1","restoredAt":"${at}"}`],
  ["base", `{"mergedFrom":"shop_dev_x","mergedAt":"${at}"}`],
  ["branch", `{"clonedFrom":"shop_dev_y"}`],
  [undefined, `{"protectedAt":"${at}"}`],
  [undefined, "a note of somebody else"],
];

describe("the kind of a database", () => {
  it("is told by what an older comment has, which is read as it was", () => {
    for (const [kind, comment] of OLDER) {
      const meta = parseDbMeta(comment);

      expect([comment, kindOf(meta)]).toEqual([comment, kind]);
      expect(meta).toEqual(comment.startsWith("{") ? JSON.parse(comment) : {});
    }
  });

  it("is what the comment says, and then only what one of that kind has is read", () => {
    const meta = parseDbMeta(`{"version":1,"kind":"checkpoint","checkpointOf":"shop_dev_x","promotedFrom":"shop_dev_y"}`);

    expect(meta).toEqual({ checkpointOf: "shop_dev_x", kind: "checkpoint" });
    expect(kindOf(meta)).toBe("checkpoint");
    // A kind this version does not know is no reason to read nothing.
    expect(parseDbMeta(`{"version":9,"kind":"vault","clonedFrom":"shop_snapshot"}`)).toEqual({ clonedFrom: "shop_snapshot" });
  });
});

describe("parseDbMeta", () => {
  it("reads only the pin of a database that Branchkit linked or pinned without having made it", () => {
    const link = `"worktreeBranch":"test","worktreePath":"/code/test","worktreeToken":"wt_1"`;

    expect(parseDbMeta(`{"version":1,"kind":"branch","lastPromotedAt":"${at}",${link}}`)).toEqual({});
    expect(parseDbMeta(`{${link},"protectedAt":"${at}"}`)).toEqual({ protectedAt: at });

    expect(parseDbMeta(`{"version":1,"kind":"branch","clonedAt":"${at}",${link}}`)).toMatchObject({
      kind: "branch",
      worktreeToken: "wt_1",
    });
  });

  it("reads nothing out of what is no provenance, and only text out of what is", () => {
    for (const comment of [null, "", "null", "12", '"text"', "[1]", "true", "{"]) {
      expect(parseDbMeta(comment), String(comment)).toEqual({});
    }

    expect(parseDbMeta('{"clonedFrom":{"name":"x"},"start":1,"worktreePath":null,"clonedAt":"now","other":"x"}')).toEqual({
      clonedAt: "now",
    });

    expect(parseDbMeta('{"kind":"toString","clonedAt":"now"}')).toEqual({ clonedAt: "now" });
    expect(parseDbMeta('{"kind":["base"],"clonedAt":"now"}')).toEqual({ clonedAt: "now" });
  });
});

describe("dbCommentSql", () => {
  const written = async (kind: DbKind, meta: DbMeta): Promise<unknown> => {
    const pg = new FakePg();

    pg.dbs.add("shop_dev_x");
    await setDbComment(pg, "shop_dev_x", kind, meta);

    return pg.comments.get("shop_dev_x");
  };

  it("writes the version and the kind, and of what it is given only what that kind has", async () => {
    const branch = parseDbMeta(OLDER[0][1]);

    expect(await written("branch", { ...branch, lastPromotedAt: at })).toEqual({
      version: 1,
      kind: "branch",
      ...branch,
      lastPromotedAt: at,
    });

    expect(await written("base", { ...branch, mergedAt: at, mergedFrom: "shop_dev_y" })).toEqual({
      version: 1,
      kind: "base",
      mergedAt: at,
      mergedFrom: "shop_dev_y",
    });
  });

  it("refuses a name that is no identifier", () => {
    expect(() => dbCommentSql('x"; DROP', "base", {})).toThrow("database name");
  });
});

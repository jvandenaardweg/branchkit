import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { byAge, type DirEntry, findRepoDir, isMissingRelationError, memoizeListDirEntries, readDirEntries, timeInName } from "./adapter";

describe("the order of migrations of several folders", () => {
  it("is that of the times in their names, whichever tool made them", () => {
    expect(["20260102030405_a", "20260102T0304_b", "0_init", "0001_init", "20260102", "2026010203040506"].map(timeInName)).toEqual([
      "20260102030405",
      "202601020304",
      "",
      "",
      "",
      "20260102030405",
    ]);
  });

  it("keeps the one of each folder, also when a migration in it is older than the one before", () => {
    const made = (...times: string[]) => times.map((madeAt) => ({ madeAt }));

    expect(byAge([made("3", "1", "5"), made("", "2", "3", "4")]).map(({ madeAt }) => madeAt)).toEqual(["", "2", "3", "1", "3", "4", "5"]);
    expect(byAge([])).toEqual([]);
  });
});

describe("readDirEntries", () => {
  it("lists a real directory with isDirectory flags", async () => {
    const root = await mkdtemp(join(tmpdir(), "pg-wt-"));

    await mkdir(join(root, "sub"));
    await writeFile(join(root, "file.txt"), "");

    expect((await readDirEntries(root)).sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { isDirectory: false, name: "file.txt" },
      { isDirectory: true, name: "sub" },
    ]);
  });

  it("returns [] for a missing directory", async () => {
    expect(await readDirEntries("/nonexistent/branchkit/xyz-does-not-exist-42")).toEqual([]);
  });
});

describe("memoizeListDirEntries", () => {
  it("lists each path once, even across concurrent in-flight calls", async () => {
    const list = vi.fn<(path: string) => Promise<DirEntry[]>>(() => Promise.resolve([{ isDirectory: true, name: "sub" }]));
    const memo = memoizeListDirEntries(list);

    // Both calls start before either resolves — they must share one underlying read.
    const [a, b] = await Promise.all([memo("/repo"), memo("/repo")]);

    expect(a).toEqual(b);
    expect(await memo("/repo")).toEqual(a);
    expect(list).toHaveBeenCalledTimes(1);

    await memo("/repo/other");
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("wraps a synchronous lister", async () => {
    const memo = memoizeListDirEntries(() => [{ isDirectory: false, name: "f" }]);

    expect(await memo("/repo")).toEqual([{ isDirectory: false, name: "f" }]);
  });
});

describe("findRepoDir", () => {
  /** A repo of directories only; `isMatch` looks for one with the name `target`. */
  const find = (paths: string[], isListed = false) => {
    const listed: string[] = [];

    const list = (path: string): DirEntry[] => {
      listed.push(path);

      const names = paths.flatMap((dir) =>
        `/repo/${dir}/`.startsWith(`${path}/`) ? [`/repo/${dir}/`.slice(path.length + 1).split("/")[0]] : []
      );

      return [...new Set(names)].filter(Boolean).map((name) => ({ isDirectory: !name.endsWith(".txt"), name }));
    };

    return findRepoDir("/repo", list, (name) => name === "target", isListed).then((found) => ({ found, listed }));
  };

  it("finds the shallowest match, and does not take the repo itself for one", async () => {
    expect((await find(["a/b/target", "z/target"])).found).toBe("z/target");
    expect((await find(["a/b"])).found).toBeNull();
    const list = (path: string): DirEntry[] => (path === "/target" ? [] : []);

    expect(await findRepoDir("/target", list, () => true)).toBeNull();
  });

  it("does not look in node_modules, in hidden directories or in files", async () => {
    const { found, listed } = await find(["node_modules/target", ".git/target", "notes.txt"]);

    expect(found).toBeNull();
    expect(listed).toEqual(["/repo"]);
  });

  it("looks everywhere in folders that are known without a disk", async () => {
    const deep = "1/2/3/4/5/6/7/8/target";

    expect((await find([deep], true)).found).toBe(deep);
  });

  it("gives up six levels down, and after two thousand directories", async () => {
    expect((await find(["1/2/3/4/5/target"])).found).toBe("1/2/3/4/5/target");
    expect((await find(["1/2/3/4/5/6/target"])).found).toBeNull();
    const many = (count: number) => [...Array.from({ length: count }, (_, i) => `d${String(i).padStart(4, "0")}`), "target"];

    // The repo itself is the first one.
    expect((await find(many(1998))).found).toBe("target");
    const { found, listed } = await find(many(1999));

    expect(found).toBeNull();
    expect(listed).toHaveLength(2000);
  });
});

describe("isMissingRelationError", () => {
  it("is only what Postgres says of a missing table or schema", () => {
    expect(isMissingRelationError({ code: "42P01" })).toBe(true);
    expect(isMissingRelationError({ code: "3F000" })).toBe(true);

    for (const error of [{ code: "42501" }, new Error("42P01"), "42P01", null, undefined, 42]) {
      expect(isMissingRelationError(error)).toBe(false);
    }
  });
});

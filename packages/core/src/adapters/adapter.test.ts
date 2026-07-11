import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { type DirEntry, memoizeListDirEntries, readDirEntries } from "./adapter";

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

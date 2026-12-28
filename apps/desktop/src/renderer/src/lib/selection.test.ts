import { describe, expect, it } from "vitest";

import {
  parseSelectionParam,
  parseTabParam,
  resolveTab,
  searchForSelection,
  searchForTab,
  selectionWorktreePath,
  worktreeSelectionId,
} from "./selection";

describe("worktreeSelectionId / selectionWorktreePath", () => {
  it("round-trips a worktree path", () => {
    const id = worktreeSelectionId("/repos/app/.worktrees/feat-x");

    expect(id).toBe("wt:/repos/app/.worktrees/feat-x");
    expect(selectionWorktreePath(id)).toBe("/repos/app/.worktrees/feat-x");
  });

  it("returns null for non-worktree selections", () => {
    expect(selectionWorktreePath("base")).toBeNull();
    expect(selectionWorktreePath("orphan:app_dev_old")).toBeNull();
    expect(selectionWorktreePath(null)).toBeNull();
  });
});

describe("parseSelectionParam", () => {
  it("accepts the fixed node ids", () => {
    expect(parseSelectionParam("base")).toBe("base");
    expect(parseSelectionParam("snapshot")).toBe("snapshot");
    expect(parseSelectionParam("orphans")).toBe("orphans");
  });

  it("accepts prefixed ids with a non-empty suffix", () => {
    expect(parseSelectionParam("wt:/a/b")).toBe("wt:/a/b");
    expect(parseSelectionParam("orphan:app_dev_old")).toBe("orphan:app_dev_old");
  });

  it("drops empty suffixes", () => {
    expect(parseSelectionParam("wt:")).toBeUndefined();
    expect(parseSelectionParam("orphan:")).toBeUndefined();
  });

  it("drops non-strings and unknown shapes", () => {
    expect(parseSelectionParam(undefined)).toBeUndefined();
    expect(parseSelectionParam(42)).toBeUndefined();
    expect(parseSelectionParam(["wt:/a"])).toBeUndefined();
    expect(parseSelectionParam("garbage")).toBeUndefined();
    expect(parseSelectionParam("")).toBeUndefined();
  });
});

describe("parseTabParam", () => {
  it("accepts only the two non-default tabs", () => {
    expect(parseTabParam("schema")).toBe("schema");
    expect(parseTabParam("data")).toBe("data");
  });

  it("drops everything else (overview is the absent default)", () => {
    expect(parseTabParam("overview")).toBeUndefined();
    expect(parseTabParam("")).toBeUndefined();
    expect(parseTabParam(undefined)).toBeUndefined();
    expect(parseTabParam(1)).toBeUndefined();
  });
});

describe("resolveTab", () => {
  it("keeps the requested tab for a worktree selection", () => {
    expect(resolveTab("wt:/a", "schema")).toBe("schema");
    expect(resolveTab("wt:/a", "data")).toBe("data");
    expect(resolveTab("wt:/a", undefined)).toBe("overview");
  });

  it("forces overview for non-worktree selections", () => {
    expect(resolveTab("base", "schema")).toBe("overview");
    expect(resolveTab("orphans", "data")).toBe("overview");
    expect(resolveTab(null, "schema")).toBe("overview");
  });
});

describe("searchForSelection", () => {
  it("drops the tab when the selection changes", () => {
    expect(searchForSelection({ sel: "wt:/a", tab: "schema" }, "wt:/b")).toEqual({ sel: "wt:/b" });
  });

  it("keeps the tab when re-selecting the same worktree", () => {
    expect(searchForSelection({ sel: "wt:/a", tab: "data" }, "wt:/a")).toEqual({ sel: "wt:/a", tab: "data" });
  });

  it("clears everything on deselect", () => {
    expect(searchForSelection({ sel: "wt:/a", tab: "schema" }, null)).toEqual({});
  });

  it("selects from an empty search", () => {
    expect(searchForSelection({}, "base")).toEqual({ sel: "base" });
  });
});

describe("searchForTab", () => {
  it("writes the tab and keeps the selection", () => {
    expect(searchForTab({ sel: "wt:/a" }, "schema")).toEqual({ sel: "wt:/a", tab: "schema" });
  });

  it("expresses overview by omitting tab", () => {
    expect(searchForTab({ sel: "wt:/a", tab: "data" }, "overview")).toEqual({ sel: "wt:/a", tab: undefined });
  });
});

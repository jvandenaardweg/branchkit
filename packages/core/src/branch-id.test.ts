import { describe, expect, it } from "vitest";

import { type LocalBranches, NO_RECORD, wasDeleted } from "./branch-id";

describe("wasDeleted", () => {
  const branches: LocalBranches = new Map([
    ["main", NO_RECORD],
    ["renamed", { ...NO_RECORD, ids: ["br_1"] }],
  ]);

  it("is only sure of a branch whose id is gone", () => {
    expect(wasDeleted({ worktreeBranch: "gone", worktreeBranchId: "br_2" }, branches)).toBe(true);
    expect(wasDeleted({ worktreeBranch: "old-name", worktreeBranchId: "br_1" }, branches)).toBe(false);
    expect(wasDeleted({ worktreeBranch: "gone" }, branches)).toBe(false);
  });
});

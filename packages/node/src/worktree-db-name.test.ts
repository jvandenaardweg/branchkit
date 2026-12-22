import { describe, expect, it, vi } from "vitest";

import { detachedHeadError, resolveWorktreeBranch } from "./worktree-db-name";

describe("resolveWorktreeBranch", () => {
  it("returns the branch from the injected getter", async () => {
    const getBranch = vi.fn().mockResolvedValue("feature/x");
    await expect(resolveWorktreeBranch("/repo/wt", getBranch)).resolves.toBe("feature/x");
    expect(getBranch).toHaveBeenCalledWith("/repo/wt");
  });

  it("refuses a detached HEAD with the shared error message", async () => {
    const getBranch = vi.fn().mockResolvedValue(null);
    await expect(resolveWorktreeBranch("/repo/wt", getBranch)).rejects.toThrow(
      "worktree at /repo/wt is in detached HEAD state — cannot derive a database name"
    );
  });
});

describe("detachedHeadError", () => {
  it("names the worktree path", () => {
    expect(detachedHeadError("/x").message).toContain("/x");
  });
});

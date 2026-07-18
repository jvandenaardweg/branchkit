import { describe, expect, it, vi } from "vitest";

import { detachedHeadError, resolveWorktreeBranch, resolveWorktreeDbName } from "./worktree-db-name";

const NAMING = { baseDbName: "app_dev", snapshotDbName: "app_snap", devDbPrefix: "app_wt_", backupInfix: "_bak_" };

describe("resolveWorktreeBranch", () => {
  it("returns the branch from the injected getter", async () => {
    const getBranch = vi.fn().mockResolvedValue("feature/x");
    await expect(resolveWorktreeBranch("/repo/wt", getBranch)).resolves.toBe("feature/x");
    expect(getBranch).toHaveBeenCalledWith("/repo/wt");
  });

  it("refuses a detached HEAD with the shared error message", async () => {
    const getBranch = vi.fn().mockResolvedValue("HEAD");
    await expect(resolveWorktreeBranch("/repo/wt", getBranch)).rejects.toThrow(
      "worktree at /repo/wt is in detached HEAD state — cannot derive a database name"
    );
  });
});

describe("resolveWorktreeDbName", () => {
  it("derives the dev database name from the branch", async () => {
    const getBranch = vi.fn().mockResolvedValue("feature/x");
    await expect(resolveWorktreeDbName("/repo/wt", NAMING, getBranch)).resolves.toBe("app_wt_feature_x");
  });

  it("propagates the detached HEAD refusal", async () => {
    const getBranch = vi.fn().mockResolvedValue("HEAD");
    await expect(resolveWorktreeDbName("/repo/wt", NAMING, getBranch)).rejects.toThrow(/detached HEAD/);
  });
});

describe("detachedHeadError", () => {
  it("names the worktree path", () => {
    expect(detachedHeadError("/x").message).toContain("/x");
  });
});

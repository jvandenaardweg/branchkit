import { describe, expect, it } from "vitest";

import { DEFAULT_PROVISIONING, snapshotRebuildKind } from "./domain";

describe("snapshotRebuildKind", () => {
  it("returns the kind for snapshot-rebuilding actions", () => {
    expect(snapshotRebuildKind("promote")).toBe("promote");
    expect(snapshotRebuildKind("refresh")).toBe("refresh");
    expect(snapshotRebuildKind("restoreBackup")).toBe("restoreBackup");
  });

  it("returns null for actions that do not rebuild the snapshot", () => {
    expect(snapshotRebuildKind("create")).toBeNull();
    expect(snapshotRebuildKind("drop")).toBeNull();
    expect(snapshotRebuildKind("ensure")).toBeNull();
  });
});

describe("DEFAULT_PROVISIONING", () => {
  it("has all automatic behaviors off except success notifications", () => {
    expect(DEFAULT_PROVISIONING).toEqual({
      autoDrop: false,
      autoEnsure: false,
      notifyOnSuccess: true,
      shadowDb: false,
    });
  });
});

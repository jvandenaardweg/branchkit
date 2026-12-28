import { describe, expect, it } from "vitest";

import { createSnapshotRunRegistry } from "./snapshot-run-state";

describe("snapshot-run-state", () => {
  it("records a rebuilding state on start and clears it on succeed", () => {
    const reg = createSnapshotRunRegistry();

    reg.start("p1", "refresh", "run1");
    expect(reg.get("p1")).toEqual({ kind: "refresh", runId: "run1", status: "rebuilding" });
    reg.succeed("p1", "run1");
    expect(reg.get("p1")).toBeNull();
  });

  it("records the error on fail", () => {
    const reg = createSnapshotRunRegistry();

    reg.start("p1", "promote", "run1");
    reg.fail("p1", "run1", "pg_restore exploded");
    expect(reg.get("p1")).toEqual({ error: "pg_restore exploded", kind: "promote", status: "failed" });
  });

  it("ignores a stale-runId settle so an old run can't clobber a newer run's state", () => {
    const reg = createSnapshotRunRegistry();

    reg.start("p1", "refresh", "run1");
    reg.start("p1", "refresh", "run2"); // newer run took over
    reg.succeed("p1", "run1");
    expect(reg.get("p1")).toEqual({ kind: "refresh", runId: "run2", status: "rebuilding" });
    reg.fail("p1", "run1", "old failure");
    expect(reg.get("p1")).toEqual({ kind: "refresh", runId: "run2", status: "rebuilding" });
  });

  it("ignores a stale settle against a failed state (the failure stays visible)", () => {
    const reg = createSnapshotRunRegistry();

    reg.start("p1", "refresh", "run1");
    reg.fail("p1", "run1", "boom");
    reg.succeed("p1", "run1"); // duplicate settle after the failure landed
    expect(reg.get("p1")).toEqual({ error: "boom", kind: "refresh", status: "failed" });
  });

  it("keeps projects isolated", () => {
    const reg = createSnapshotRunRegistry();

    reg.start("p1", "refresh", "run1");
    reg.start("p2", "promote", "run2");
    reg.succeed("p1", "run1");
    expect(reg.get("p1")).toBeNull();
    expect(reg.get("p2")).toEqual({ kind: "promote", runId: "run2", status: "rebuilding" });
  });

  it("start overwrites a failed state (retry)", () => {
    const reg = createSnapshotRunRegistry();

    reg.start("p1", "refresh", "run1");
    reg.fail("p1", "run1", "boom");
    reg.start("p1", "refresh", "run2");
    expect(reg.get("p1")).toEqual({ kind: "refresh", runId: "run2", status: "rebuilding" });
  });
});

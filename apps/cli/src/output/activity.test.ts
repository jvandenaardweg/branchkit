import { describe, expect, it } from "vitest";

import { applyEvent, busyLines, failureText, progressBar, startActivity } from "./activity";

describe("activity", () => {
  const T0 = Date.parse("2026-12-15T12:00:00Z");

  it("puts the running step, the copy's progress bar and the elapsed time on its busy line", () => {
    const activity = startActivity("refresh from base: shop_snapshot", T0);
    applyEvent(activity, { data: "check base", step: "check", type: "step:start" });
    applyEvent(activity, { data: "check base", step: "check", type: "step:done" });
    applyEvent(activity, { data: "refresh shop_snapshot (pg_dump | pg_restore)", step: "refresh-snapshot", type: "step:start" });
    applyEvent(activity, { bytes: 50, data: "50 MB / ~200 MB (25%)", totalBytes: 200, type: "progress" });

    expect(busyLines([activity], T0 + 72_000)).toEqual([
      `⠋ refresh shop_snapshot (pg_dump | pg_restore)  ${"█".repeat(5)}${"░".repeat(15)} 50 MB / ~200 MB (25%)  ·  1m 12s`,
    ]);
  });

  it("shows a copy of unknown size without a bar, and keeps warnings", () => {
    const activity = startActivity("back up: shop_development", T0);
    applyEvent(activity, { data: "back up", step: "backup-base", type: "step:start" });
    applyEvent(activity, { bytes: 10, data: "10 MB copied", totalBytes: null, type: "progress" });
    expect(applyEvent(activity, { data: "detail", type: "log" })).toBe(false);
    applyEvent(activity, { data: "warning: collation mismatch", type: "log" });

    expect(busyLines([activity], T0 + 3000)).toEqual(["⠋ back up  10 MB copied  ·  3s  warning: collation mismatch"]);
  });

  it("never fills the bar before the copy is done, since the total is an estimate", () => {
    expect(progressBar(500, 200)).toBe(`${"█".repeat(19)}░`);
    expect(progressBar(0, 200)).toBe("░".repeat(20));
  });
});

describe("busyLines", () => {
  it("gives every parallel action its own line, oldest first", () => {
    const T0 = Date.parse("2026-12-15T12:00:00Z");
    const restore = startActivity("restore over base: shop_development_bak_1", T0);
    applyEvent(restore, { data: "back up shop_development", step: "backup", type: "step:start" });
    applyEvent(restore, { bytes: 1, data: "1 MB / ~4 MB (25%)", totalBytes: 4, type: "progress" });

    expect(busyLines([], T0)).toEqual([]);
    expect(busyLines([restore, startActivity("save checkpoint: shop_dev_x", T0 + 3000)], T0 + 5000)).toEqual([
      `⠋ back up shop_development  ${"█".repeat(5)}${"░".repeat(15)} 1 MB / ~4 MB (25%)  ·  5s`,
      "⠋ save checkpoint: shop_dev_x  ·  2s",
    ]);
  });

  it("caps the lines, counting the rest on the last", () => {
    const jobs = Array.from({ length: 6 }, (_, index) => startActivity(`pin: db${index}`, 0));

    expect(busyLines(jobs, 1000)).toEqual(["⠋ pin: db0  ·  1s", "⠋ pin: db1  ·  1s", "⠋ pin: db2  ·  1s", "  (+3 more running)"]);
  });
});

describe("failureText", () => {
  it("adds the pg tool's own reason to an exit-code error", () => {
    const activity = startActivity("refresh from base: shop_snapshot", 0);
    applyEvent(activity, { data: "pg_restore: creating TABLE public.t", type: "log" });
    applyEvent(activity, { data: "pg_restore: error: unsupported version (1.16) in file header", type: "log" });

    expect(failureText(new Error("pg_restore exited with code 1"), activity)).toBe(
      "error: pg_restore exited with code 1 — pg_restore: error: unsupported version (1.16) in file header"
    );
    expect(failureText(new Error("refusing: pinned"), activity)).toBe("error: refusing: pinned");
  });

  it("adds core's way back when a promote failed halfway", () => {
    const activity = startActivity("promote to base: shop_dev_feature", 0);
    applyEvent(activity, {
      data: 'restore from "shop_development_bak_20261223060457".',
      type: "error",
    });

    expect(failureText(new Error("connection lost"), activity)).toBe(
      'error: connection lost — restore from "shop_development_bak_20261223060457".'
    );
  });

  it("hints at matching tools when newer pg_restore trips an older server", () => {
    const activity = startActivity("refresh from base: shop_snapshot", 0);
    applyEvent(activity, {
      data: 'pg_restore: error: could not execute query: ERROR:  unrecognized configuration parameter "transaction_timeout"',
      type: "log",
    });

    expect(failureText(new Error("pg_restore exited with code 1"), activity)).toContain("install client tools of its major");
  });
});

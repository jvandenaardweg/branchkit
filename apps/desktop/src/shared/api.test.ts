import { describe, expect, it } from "vitest";

import { IPC } from "./api";

describe("IPC", () => {
  it("builds a per-runId action event channel", () => {
    expect(IPC.actionEventChannel("r1")).toBe("action:event:r1");
    expect(IPC.actionEventChannel("abc-123")).toBe("action:event:abc-123");
  });

  it("builds a per-runId data-diff event channel", () => {
    expect(IPC.dataDiffEventChannel("r1")).toBe("data:diff:event:r1");
  });
});

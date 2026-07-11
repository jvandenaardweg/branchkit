import { describe, expect, it } from "vitest";

import { shouldStartHidden, toLoginItemState, unsupportedLoginItem } from "./login-item-model";

function input(overrides: Partial<Parameters<typeof shouldStartHidden>[0]> = {}) {
  return { argv: [], env: {}, wasOpenedAtLogin: false, ...overrides };
}

describe("shouldStartHidden", () => {
  it("is false for a plain manual launch", () => {
    expect(shouldStartHidden(input())).toBe(false);
  });

  it("is true when the OS reports a login launch", () => {
    expect(shouldStartHidden(input({ wasOpenedAtLogin: true }))).toBe(true);
  });

  it("is true with the --hidden flag (packaged-binary override)", () => {
    expect(shouldStartHidden(input({ argv: ["/path/to/app", "--hidden"] }))).toBe(true);
  });

  it("is true with BRANCHKIT_START_HIDDEN=1 (dev override)", () => {
    expect(shouldStartHidden(input({ env: { BRANCHKIT_START_HIDDEN: "1" } }))).toBe(true);
  });

  it("ignores BRANCHKIT_START_HIDDEN values other than '1'", () => {
    expect(shouldStartHidden(input({ env: { BRANCHKIT_START_HIDDEN: "0" } }))).toBe(false);
  });

  it("BRANCHKIT_SMOKE=1 forces false even with every hidden signal set", () => {
    expect(
      shouldStartHidden(input({ wasOpenedAtLogin: true, argv: ["--hidden"], env: { BRANCHKIT_SMOKE: "1", BRANCHKIT_START_HIDDEN: "1" } }))
    ).toBe(false);
  });
});

describe("unsupportedLoginItem", () => {
  it("carries the reason for each unsupported variant", () => {
    expect(unsupportedLoginItem("dev")).toEqual({ status: "unsupported", reason: "dev" });
    expect(unsupportedLoginItem("os")).toEqual({ status: "unsupported", reason: "os" });
    expect(unsupportedLoginItem("platform")).toEqual({ status: "unsupported", reason: "platform" });
  });
});

describe("toLoginItemState", () => {
  it("maps an enabled login item to on", () => {
    expect(toLoginItemState({ openAtLogin: true, status: "enabled" })).toEqual({ status: "on" });
  });

  it("maps requires-approval to pending-approval (the OS reports openAtLogin false)", () => {
    expect(toLoginItemState({ openAtLogin: false, status: "requires-approval" })).toEqual({ status: "pending-approval" });
  });

  it("maps a non-registered item to off", () => {
    expect(toLoginItemState({ openAtLogin: false, status: "not-registered" })).toEqual({ status: "off" });
  });

  it("tolerates a missing status", () => {
    expect(toLoginItemState({ openAtLogin: true })).toEqual({ status: "on" });
  });
});

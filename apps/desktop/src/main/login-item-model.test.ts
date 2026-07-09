import { describe, expect, it } from "vitest";

import { shouldStartHidden, toLoginItemState } from "./login-item-model";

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

  it("is true with PGWT_START_HIDDEN=1 (dev override)", () => {
    expect(shouldStartHidden(input({ env: { PGWT_START_HIDDEN: "1" } }))).toBe(true);
  });

  it("ignores PGWT_START_HIDDEN values other than '1'", () => {
    expect(shouldStartHidden(input({ env: { PGWT_START_HIDDEN: "0" } }))).toBe(false);
  });

  it("PGWT_SMOKE=1 forces false even with every hidden signal set", () => {
    expect(shouldStartHidden(input({ wasOpenedAtLogin: true, argv: ["--hidden"], env: { PGWT_SMOKE: "1", PGWT_START_HIDDEN: "1" } }))).toBe(
      false
    );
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

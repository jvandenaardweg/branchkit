import { describe, expect, it } from "vitest";
import { shouldStartHidden, toLoginItemState } from "./login-item-model";

function input(overrides: Partial<Parameters<typeof shouldStartHidden>[0]> = {}) {
  return { argv: [], env: {}, smoke: false, wasOpenedAtLogin: false, ...overrides };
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

  it("smoke forces false even with every hidden signal set", () => {
    expect(
      shouldStartHidden(input({ smoke: true, wasOpenedAtLogin: true, argv: ["--hidden"], env: { PGWT_START_HIDDEN: "1" } }))
    ).toBe(false);
  });
});

describe("toLoginItemState", () => {
  it("is unsupported when unpackaged", () => {
    expect(toLoginItemState({ openAtLogin: false }, false)).toEqual({
      supported: false,
      openAtLogin: false,
      requiresApproval: false,
    });
  });

  it("maps an enabled login item", () => {
    expect(toLoginItemState({ openAtLogin: true, status: "enabled" }, true)).toEqual({
      supported: true,
      openAtLogin: true,
      requiresApproval: false,
    });
  });

  it("surfaces requires-approval (openAtLogin stays false while pending)", () => {
    expect(toLoginItemState({ openAtLogin: false, status: "requires-approval" }, true)).toEqual({
      supported: true,
      openAtLogin: false,
      requiresApproval: true,
    });
  });

  it("tolerates a missing status", () => {
    expect(toLoginItemState({ openAtLogin: true }, true)).toEqual({
      supported: true,
      openAtLogin: true,
      requiresApproval: false,
    });
  });
});

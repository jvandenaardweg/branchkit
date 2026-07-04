import { beforeEach, describe, expect, it, vi } from "vitest";

const mockApp = vi.hoisted(() => ({
  isPackaged: false,
  getLoginItemSettings: vi.fn(),
  setLoginItemSettings: vi.fn(),
}));
vi.mock("electron", () => ({ app: mockApp }));

import { getLoginItemState, setOpenAtLogin, wasOpenedAtLoginLaunch } from "./login-items";

beforeEach(() => {
  vi.clearAllMocks();
  mockApp.isPackaged = false;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("getLoginItemState", () => {
  it("is unsupported on the unpackaged dev binary (never queries the OS)", () => {
    expect(getLoginItemState()).toEqual({ status: "unsupported" });
    expect(mockApp.getLoginItemSettings).not.toHaveBeenCalled();
  });

  it("maps the OS settings onto the renderer state when packaged", () => {
    mockApp.isPackaged = true;
    mockApp.getLoginItemSettings.mockReturnValue({ openAtLogin: true });
    expect(getLoginItemState()).toEqual({ status: "on" });
  });

  it("degrades to unsupported (and logs) when the OS read throws", () => {
    mockApp.isPackaged = true;
    mockApp.getLoginItemSettings.mockImplementation(() => {
      throw new Error("boom");
    });
    expect(getLoginItemState()).toEqual({ status: "unsupported" });
    expect(console.error).toHaveBeenCalled();
  });
});

describe("setOpenAtLogin", () => {
  it("is a no-op (unsupported) on the unpackaged dev binary", () => {
    expect(setOpenAtLogin(true)).toEqual({ status: "unsupported" });
    expect(mockApp.setLoginItemSettings).not.toHaveBeenCalled();
  });

  it("writes the OS setting then re-reads the accepted state when packaged", () => {
    mockApp.isPackaged = true;
    mockApp.getLoginItemSettings.mockReturnValue({ openAtLogin: true });
    expect(setOpenAtLogin(true)).toEqual({ status: "on" });
    expect(mockApp.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: true });
  });

  it("falls through to the re-read (and logs) when the write throws", () => {
    mockApp.isPackaged = true;
    mockApp.setLoginItemSettings.mockImplementation(() => {
      throw new Error("denied");
    });
    mockApp.getLoginItemSettings.mockReturnValue({ openAtLogin: false });
    expect(setOpenAtLogin(true)).toEqual({ status: "off" });
    expect(console.error).toHaveBeenCalled();
  });
});

describe("wasOpenedAtLoginLaunch", () => {
  it("is true when the OS reports a login launch", () => {
    mockApp.getLoginItemSettings.mockReturnValue({ wasOpenedAtLogin: true });
    expect(wasOpenedAtLoginLaunch()).toBe(true);
  });

  it("is false when the OS reports a normal launch", () => {
    mockApp.getLoginItemSettings.mockReturnValue({ wasOpenedAtLogin: false });
    expect(wasOpenedAtLoginLaunch()).toBe(false);
  });

  it("is false (and logs) when the OS read throws", () => {
    mockApp.getLoginItemSettings.mockImplementation(() => {
      throw new Error("boom");
    });
    expect(wasOpenedAtLoginLaunch()).toBe(false);
    expect(console.error).toHaveBeenCalled();
  });
});

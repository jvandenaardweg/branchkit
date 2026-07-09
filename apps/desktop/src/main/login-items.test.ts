import { beforeEach, describe, expect, it, vi } from "vitest";

const mockApp = vi.hoisted(() => ({
  isPackaged: false,
  getLoginItemSettings: vi.fn(),
  setLoginItemSettings: vi.fn(),
}));
vi.mock("electron", () => ({ app: mockApp }));

import { getLoginItemState, setOpenAtLogin, wasOpenedAtLoginLaunch } from "./login-items";

/** Run a callback with process.platform faked (the module reads it per call). */
function withPlatform(platform: string, fn: () => void): void {
  const original = process.platform;
  Object.defineProperty(process, "platform", { value: platform, configurable: true });
  try {
    fn();
  } finally {
    Object.defineProperty(process, "platform", { value: original, configurable: true });
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  mockApp.isPackaged = false;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("getLoginItemState", () => {
  it("is unsupported (platform) on linux, before even the packaged check", () => {
    mockApp.isPackaged = true;
    withPlatform("linux", () => {
      expect(getLoginItemState()).toEqual({ status: "unsupported", reason: "platform" });
    });
    expect(mockApp.getLoginItemSettings).not.toHaveBeenCalled();
  });

  it("is unsupported (dev) on the unpackaged dev binary (never queries the OS)", () => {
    // On a supported platform — linux would short-circuit to "platform" first.
    withPlatform("darwin", () => {
      expect(getLoginItemState()).toEqual({ status: "unsupported", reason: "dev" });
    });
    expect(mockApp.getLoginItemSettings).not.toHaveBeenCalled();
  });

  it("maps the OS settings onto the renderer state when packaged", () => {
    mockApp.isPackaged = true;
    mockApp.getLoginItemSettings.mockReturnValue({ openAtLogin: true });
    withPlatform("darwin", () => {
      expect(getLoginItemState()).toEqual({ status: "on" });
    });
  });

  it("degrades to unsupported (os, and logs) when the OS read throws", () => {
    mockApp.isPackaged = true;
    mockApp.getLoginItemSettings.mockImplementation(() => {
      throw new Error("boom");
    });
    withPlatform("darwin", () => {
      expect(getLoginItemState()).toEqual({ status: "unsupported", reason: "os" });
    });
    expect(console.error).toHaveBeenCalled();
  });
});

describe("setOpenAtLogin", () => {
  it("short-circuits to unsupported (platform) on linux without touching the OS", () => {
    mockApp.isPackaged = true;
    withPlatform("linux", () => {
      expect(setOpenAtLogin(true)).toEqual({ status: "unsupported", reason: "platform" });
    });
    expect(mockApp.setLoginItemSettings).not.toHaveBeenCalled();
  });

  it("is a no-op (unsupported dev) on the unpackaged dev binary", () => {
    withPlatform("darwin", () => {
      expect(setOpenAtLogin(true)).toEqual({ status: "unsupported", reason: "dev" });
    });
    expect(mockApp.setLoginItemSettings).not.toHaveBeenCalled();
  });

  it("writes the OS setting then re-reads the accepted state when packaged", () => {
    mockApp.isPackaged = true;
    mockApp.getLoginItemSettings.mockReturnValue({ openAtLogin: true });
    withPlatform("darwin", () => {
      expect(setOpenAtLogin(true)).toEqual({ status: "on" });
    });
    expect(mockApp.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: true });
  });

  it("falls through to the re-read (and logs) when the write throws", () => {
    mockApp.isPackaged = true;
    mockApp.setLoginItemSettings.mockImplementation(() => {
      throw new Error("denied");
    });
    mockApp.getLoginItemSettings.mockReturnValue({ openAtLogin: false });
    withPlatform("darwin", () => {
      expect(setOpenAtLogin(true)).toEqual({ status: "off" });
    });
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

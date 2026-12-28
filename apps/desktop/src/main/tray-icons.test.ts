import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// tray-icons resolves the tray asset dir via the `app` API and loads the baked
// glyph through nativeImage. Mock both; capture the path createFromPath receives.
const createFromPath = vi.hoisted(() => vi.fn());

vi.mock("electron", () => ({
  app: { isPackaged: false, getAppPath: () => "/app" },
  nativeImage: { createFromPath },
}));

import { app } from "electron";

import { trayStatusIcon } from "./tray-icons";

const appMock = app as unknown as { isPackaged: boolean; getAppPath: () => string };
const originalResourcesPath = process.resourcesPath;

beforeEach(() => {
  vi.clearAllMocks();
  appMock.isPackaged = false;
  createFromPath.mockReturnValue({ isEmpty: () => false });
});

afterEach(() => {
  (process as unknown as { resourcesPath: string }).resourcesPath = originalResourcesPath;
});

describe("trayStatusIcon", () => {
  it("picks the dark glyph for the dark appearance (dev root)", () => {
    trayStatusIcon("green", true);
    expect(createFromPath).toHaveBeenCalledWith("/app/resources/tray/stack-green-dark.png");
  });

  it("picks the light glyph for the light appearance (dev root)", () => {
    trayStatusIcon("red", false);
    expect(createFromPath).toHaveBeenCalledWith("/app/resources/tray/stack-red-light.png");
  });

  it("returns the loaded NativeImage", () => {
    const image = { isEmpty: () => false };

    createFromPath.mockReturnValue(image);
    expect(trayStatusIcon("amber", false)).toBe(image);
  });

  it("resolves under process.resourcesPath when packaged", () => {
    appMock.isPackaged = true;
    (process as unknown as { resourcesPath: string }).resourcesPath = "/resources";
    trayStatusIcon("muted", true);
    expect(createFromPath).toHaveBeenCalledWith("/resources/tray/stack-muted-dark.png");
  });

  it("memoizes the image per tone and theme (tray renders on every push and mouse-enter)", () => {
    const image = { isEmpty: () => false };

    createFromPath.mockReturnValue(image);
    const first = trayStatusIcon("green", false);
    const second = trayStatusIcon("green", false);

    expect(first).toBe(second);
    expect(createFromPath).toHaveBeenCalledTimes(1);
  });
});

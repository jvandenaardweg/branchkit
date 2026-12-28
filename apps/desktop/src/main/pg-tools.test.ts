import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// pg-tools resolves the per-platform root via the `app` API, then delegates to the
// electron-free pg-tool-runner. Mock both: a mutable `app` to toggle packaged/dev,
// and the runner so we can assert what root each call was given.
vi.mock("electron", () => ({
  app: { isPackaged: false, getAppPath: () => "/app" },
}));

const runner = vi.hoisted(() => ({
  availablePgMajorsAt: vi.fn(),
  pgPlatformArchDir: vi.fn(),
  pgBinDirAt: vi.fn(),
}));

vi.mock("@branchkit/node/pg-tool-runner", () => runner);

import { app } from "electron";

import { availablePgMajors, pgBinDir, pgRootDir } from "./pg-tools";

const appMock = app as unknown as { isPackaged: boolean; getAppPath: () => string };

const originalResourcesPath = process.resourcesPath;

beforeEach(() => {
  vi.clearAllMocks();
  appMock.isPackaged = false;
  runner.pgPlatformArchDir.mockReturnValue("darwin-arm64");
});

afterEach(() => {
  (process as unknown as { resourcesPath: string }).resourcesPath = originalResourcesPath;
});

describe("pg-tools root resolution (dev)", () => {
  it("availablePgMajors delegates with the dev resources root", () => {
    runner.availablePgMajorsAt.mockReturnValue([16, 17]);

    expect(availablePgMajors()).toEqual([16, 17]);
    expect(runner.availablePgMajorsAt).toHaveBeenCalledWith("/app/resources/pg/darwin-arm64");
  });

  it("pgBinDir delegates with the resolved root and major", () => {
    runner.pgBinDirAt.mockReturnValue("/app/resources/pg/darwin-arm64/16/bin");

    expect(pgBinDir(16)).toBe("/app/resources/pg/darwin-arm64/16/bin");
    expect(runner.pgBinDirAt).toHaveBeenCalledWith("/app/resources/pg/darwin-arm64", 16);
  });

  it("pgRootDir resolves under the dev resources root", () => {
    expect(pgRootDir()).toBe("/app/resources/pg/darwin-arm64");
  });
});

describe("pg-tools root resolution (packaged)", () => {
  it("resolves under process.resourcesPath when packaged", () => {
    appMock.isPackaged = true;
    (process as unknown as { resourcesPath: string }).resourcesPath = "/resources";
    runner.availablePgMajorsAt.mockReturnValue([16]);

    expect(availablePgMajors()).toEqual([16]);
    expect(runner.availablePgMajorsAt).toHaveBeenCalledWith("/resources/pg/darwin-arm64");
  });
});

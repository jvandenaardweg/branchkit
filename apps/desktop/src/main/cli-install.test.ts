import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// cli-install wires FS + electron to the pure cli-install-model. Mock electron with a
// mutable `app` (toggle packaged/dev + point getAppPath at a temp dir), mock node:os
// homedir to an isolated temp dir so shim writes never touch the real home, and mock
// node:fs so writeFileSync can be forced to throw for the install-error branches while
// every other fs call delegates to the real implementation.
const osState = vi.hoisted(() => ({ home: "/tmp/branchkit-home" }));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();

  return { ...actual, homedir: () => osState.home };
});

const fsState = vi.hoisted(() => ({ throwOnWrite: false, throwOnRemove: false, thrown: undefined as unknown }));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();

  return {
    ...actual,
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      if (fsState.throwOnWrite) {
        throw fsState.thrown;
      }

      return actual.writeFileSync(...args);
    },
    rmSync: (...args: Parameters<typeof actual.rmSync>) => {
      if (fsState.throwOnRemove) {
        throw fsState.thrown;
      }

      return actual.rmSync(...args);
    },
  };
});

vi.mock("electron", () => ({
  app: { isPackaged: false, getAppPath: () => "/app" },
}));

import { app } from "electron";

import { bundledCliPath, getCliInstallStatus, installCliShim, uninstallCliShim } from "./cli-install";
import { shimScript, shimTargetPath } from "./cli-install-model";

const appMock = app as unknown as { isPackaged: boolean; getAppPath: () => string };

const originalResourcesPath = process.resourcesPath;
const originalPath = process.env.PATH;

let appPath: string;

/** Create the bundled CLI file under a fake app/resources tree; returns its absolute path. */
function createDevBundle(root: string): string {
  const cliDir = join(root, "resources", "cli");

  mkdirSync(cliDir, { recursive: true });
  const bundle = join(cliDir, "branchkit.cjs");

  writeFileSync(bundle, "// bundled cli");

  return bundle;
}

beforeEach(() => {
  vi.clearAllMocks();
  fsState.throwOnWrite = false;
  fsState.throwOnRemove = false;
  fsState.thrown = undefined;
  appMock.isPackaged = false;
  appPath = mkdtempSync(join(tmpdir(), "branchkit-app-"));
  appMock.getAppPath = () => appPath;
  osState.home = mkdtempSync(join(tmpdir(), "branchkit-home-"));
});

afterEach(() => {
  (process as unknown as { resourcesPath: string }).resourcesPath = originalResourcesPath;

  if (originalPath === undefined) {
    delete process.env.PATH;
  } else {
    process.env.PATH = originalPath;
  }
});

describe("bundledCliPath", () => {
  it("returns the dev resources path when the bundle exists", () => {
    const bundle = createDevBundle(appPath);

    expect(bundledCliPath()).toBe(bundle);
  });

  it("returns null in a dev build without a bundle", () => {
    expect(bundledCliPath()).toBeNull();
  });

  it("resolves under process.resourcesPath when packaged and present", () => {
    appMock.isPackaged = true;
    const resources = mkdtempSync(join(tmpdir(), "branchkit-res-"));

    (process as unknown as { resourcesPath: string }).resourcesPath = resources;
    const cliDir = join(resources, "cli");

    mkdirSync(cliDir, { recursive: true });
    const bundle = join(cliDir, "branchkit.cjs");

    writeFileSync(bundle, "// bundled cli");

    expect(bundledCliPath()).toBe(bundle);
  });

  it("returns null when packaged but the bundle is absent", () => {
    appMock.isPackaged = true;
    (process as unknown as { resourcesPath: string }).resourcesPath = mkdtempSync(join(tmpdir(), "branchkit-res-"));
    expect(bundledCliPath()).toBeNull();
  });
});

describe("getCliInstallStatus", () => {
  it("reports not-installed when a bundle exists but no shim is present", () => {
    createDevBundle(appPath);
    process.env.PATH = "/usr/bin";

    const status = getCliInstallStatus();

    expect(status.state).toBe("not-installed");
    expect(status.installed).toBe(false);
    expect(status.target).toBe(shimTargetPath(osState.home));
    expect(status.onPath).toBe(false);
  });

  it("reports installed and onPath when the baked shim matches the bundle", () => {
    const bundle = createDevBundle(appPath);
    const target = shimTargetPath(osState.home);

    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, shimScript(bundle));
    process.env.PATH = `/usr/bin:${dirname(target)}`;

    const status = getCliInstallStatus();

    expect(status.state).toBe("installed");
    expect(status.installed).toBe(true);
    expect(status.onPath).toBe(true);
  });

  it("reports unavailable in a dev build without a bundle", () => {
    const status = getCliInstallStatus();

    expect(status.state).toBe("unavailable");
    expect(status.installed).toBe(false);
  });

  it("treats an unset PATH as not on PATH", () => {
    createDevBundle(appPath);
    delete process.env.PATH;
    expect(getCliInstallStatus().onPath).toBe(false);
  });
});

describe("installCliShim", () => {
  it("errors when there is no CLI bundle to install", () => {
    const status = installCliShim();

    expect(status.error).toContain("No CLI bundle found");
    expect(status.state).toBe("unavailable");
    expect(status.installed).toBe(false);
  });

  it("writes an executable shim and reports installed", () => {
    const bundle = createDevBundle(appPath);

    const status = installCliShim();

    expect(status.error).toBeUndefined();
    expect(status.installed).toBe(true);
    expect(status.state).toBe("installed");

    const target = shimTargetPath(osState.home);

    expect(readFileSync(target, "utf8")).toBe(shimScript(bundle));
    expect(statSync(target).mode & 0o777).toBe(0o755);
  });

  it("surfaces a permission message on EACCES", () => {
    createDevBundle(appPath);
    fsState.throwOnWrite = true;
    fsState.thrown = Object.assign(new Error("denied"), { code: "EACCES" });

    const status = installCliShim();

    expect(status.error).toContain("No permission to write");
    expect(status.error).toContain(shimTargetPath(osState.home));
    expect(status.installed).toBe(false);
  });

  it("surfaces a permission message on EPERM", () => {
    createDevBundle(appPath);
    fsState.throwOnWrite = true;
    fsState.thrown = Object.assign(new Error("op not permitted"), { code: "EPERM" });

    expect(installCliShim().error).toContain("No permission to write");
  });

  it("surfaces a generic write failure for a coded non-permission error", () => {
    createDevBundle(appPath);
    fsState.throwOnWrite = true;
    fsState.thrown = Object.assign(new Error("disk gone"), { code: "ENOENT" });

    const status = installCliShim();

    expect(status.error).toContain("Could not write");
    expect(status.error).toContain("disk gone");
  });

  it("surfaces a generic write failure for an Error without a code", () => {
    createDevBundle(appPath);
    fsState.throwOnWrite = true;
    fsState.thrown = new Error("boom");

    expect(installCliShim().error).toContain("boom");
  });

  it("stringifies a non-object thrown value", () => {
    createDevBundle(appPath);
    fsState.throwOnWrite = true;
    fsState.thrown = "string failure";

    const status = installCliShim();

    expect(status.error).toContain("Could not write");
    expect(status.error).toContain("string failure");
  });

  it("handles a falsy thrown value", () => {
    createDevBundle(appPath);
    fsState.throwOnWrite = true;
    fsState.thrown = "";

    const status = installCliShim();

    expect(status.error).toContain("Could not write");
    expect(status.error?.endsWith(": ")).toBe(true);
  });
});

describe("uninstallCliShim", () => {
  it("removes our shim and reports not-installed", () => {
    const bundle = createDevBundle(appPath);
    const target = shimTargetPath(osState.home);

    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, shimScript(bundle));

    const status = uninstallCliShim();

    expect(status.error).toBeUndefined();
    expect(status.installed).toBe(false);
    expect(status.state).toBe("not-installed");
    expect(existsSync(target)).toBe(false);
  });

  it("is a no-op when nothing is installed", () => {
    createDevBundle(appPath);

    const status = uninstallCliShim();

    expect(status.error).toBeUndefined();
    expect(status.state).toBe("not-installed");
  });

  it("leaves a foreign file in place and explains why", () => {
    createDevBundle(appPath);
    const target = shimTargetPath(osState.home);

    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, "#!/bin/sh\necho not ours\n");

    const status = uninstallCliShim();

    expect(status.error).toContain("isn't a branchkit-desktop shim");
    expect(existsSync(target)).toBe(true);
  });

  it("surfaces a permission message on EACCES", () => {
    const bundle = createDevBundle(appPath);
    const target = shimTargetPath(osState.home);

    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, shimScript(bundle));
    fsState.throwOnRemove = true;
    fsState.thrown = Object.assign(new Error("denied"), { code: "EACCES" });

    const status = uninstallCliShim();

    expect(status.error).toContain("No permission to remove");
    expect(status.error).toContain(target);
  });

  it("surfaces a generic failure for a coded non-permission error", () => {
    const bundle = createDevBundle(appPath);
    const target = shimTargetPath(osState.home);

    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, shimScript(bundle));
    fsState.throwOnRemove = true;
    fsState.thrown = Object.assign(new Error("disk gone"), { code: "ENOENT" });

    const status = uninstallCliShim();

    expect(status.error).toContain("Could not remove");
    expect(status.error).toContain("disk gone");
  });
});

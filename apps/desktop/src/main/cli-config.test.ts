import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { ProjectSummary } from "../shared/domain";

// The mock closures read from a hoisted, per-test-mutable holder so a single set of
// module mocks can serve every case (syncCliProjectsFile reads app.getPath + the store).
const state = vi.hoisted(() => ({ userData: "", projects: [] as ProjectSummary[] }));

vi.mock("electron", () => ({ app: { getPath: () => state.userData } }));
vi.mock("./store", () => ({ getConfigStore: () => ({ list: () => state.projects }) }));

import { buildCliProjectsFile, CLI_PROJECTS_FILENAME, syncCliProjectsFile } from "./cli-config";

const PROJECT: ProjectSummary = {
  id: "p1",
  name: "App",
  repoDir: "/repo",
  naming: { baseDbName: "app_dev", snapshotDbName: "app_snap", devDbPrefix: "app_dev_wt_", backupInfix: "_bak_" },
  migration: { type: "prisma", migrationsPath: "prisma/migrations" },
  injection: { mode: "file", targetFile: ".env.local", key: "DATABASE_URL" },
  provisioning: { autoDrop: true, autoEnsure: false, notifyOnSuccess: true, shadowDb: true },
  autoFetchIntervalMinutes: 0,
  hasConnection: true,
};

describe("buildCliProjectsFile", () => {
  it("projects the CLI-relevant settings, keyed by repoDir", () => {
    const file = buildCliProjectsFile([PROJECT]);

    expect(file.version).toBe(1);

    expect(file.projects).toEqual([
      {
        repoDir: "/repo",
        naming: PROJECT.naming,
        injection: PROJECT.injection,
        migration: PROJECT.migration,
        provisioning: PROJECT.provisioning,
      },
    ]);
  });

  it("never includes ids, names, or anything connection-related", () => {
    const raw = JSON.stringify(buildCliProjectsFile([PROJECT]));

    expect(raw).not.toContain("p1");
    expect(raw).not.toContain('"name"');
    expect(raw.toLowerCase()).not.toContain("connection");
  });
});

describe("syncCliProjectsFile", () => {
  const dirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();

    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("writes the projected project list to <userData>/cli-projects.json", () => {
    const dir = mkdtempSync(join(tmpdir(), "branchkit-cli-"));

    dirs.push(dir);
    state.userData = dir;
    state.projects = [PROJECT];

    syncCliProjectsFile();

    const written = JSON.parse(readFileSync(join(dir, CLI_PROJECTS_FILENAME), "utf8"));

    expect(written).toEqual(buildCliProjectsFile([PROJECT]));
  });

  it("never throws when the write fails; logs the error instead", () => {
    // A userData dir whose parent does not exist makes writeFileSync throw ENOENT.
    state.userData = join(tmpdir(), `branchkit-missing-${Math.random().toString(36).slice(2)}`, "nested");
    state.projects = [PROJECT];
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() => syncCliProjectsFile()).not.toThrow();
    expect(errorSpy).toHaveBeenCalledWith("failed to write cli-projects.json:", expect.anything());
  });
});

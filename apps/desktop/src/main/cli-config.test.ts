import { describe, expect, it } from "vitest";
import type { ProjectSummary } from "../shared/domain";
import { buildCliProjectsFile } from "./cli-config";

const PROJECT: ProjectSummary = {
  id: "p1",
  name: "App",
  repoDir: "/repo",
  naming: { baseDbName: "app_dev", snapshotDbName: "app_snap", devDbPrefix: "app_dev_wt_", backupInfix: "_bak_" },
  migration: { type: "prisma", migrationsPath: "prisma/migrations" },
  injection: { mode: "file", targetFile: ".env.local", key: "DATABASE_URL" },
  provisioning: { autoDrop: true, autoEnsure: false, notifyOnSuccess: true, shadowDb: true },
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

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_INJECTION } from "@branchkit/core/injection-settings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_PROVISIONING, type ProjectInput } from "../shared/domain";
import type { ConfigStore } from "./config-store";
import { seedProjectsFromEnv } from "./seed-projects";

/** Minimal ConfigStore fake: records adds, hands out sequential ids. */
function fakeStore(initialCount = 0) {
  const added: ProjectInput[] = [];
  const activated: Array<string | null> = [];

  const store = {
    list: () => Array.from({ length: initialCount + added.length }, (_, i) => ({ id: `p${i}` })),
    add: (input: ProjectInput) => {
      added.push(input);

      return { id: `p${initialCount + added.length - 1}`, name: input.name };
    },
    setLastActiveProjectId: (id: string | null) => {
      activated.push(id);
    },
  } as unknown as ConfigStore;

  return { store, added, activated };
}

describe("seedProjectsFromEnv", () => {
  let tmp: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "seed-projects-"));
    // The module logs per-entry outcomes; keep test output clean and assertable.
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(tmp, { recursive: true, force: true });
  });

  const seedFile = (entries: unknown): string => {
    const path = join(tmp, "seed.json");

    writeFileSync(path, JSON.stringify(entries));

    return path;
  };

  it("is inert when BRANCHKIT_SEED_PROJECTS is unset", async () => {
    const { store, added } = fakeStore();

    await seedProjectsFromEnv(store);
    expect(added).toEqual([]);
  });

  it("never touches a store that already holds projects", async () => {
    vi.stubEnv("BRANCHKIT_SEED_PROJECTS", seedFile([{ name: "x", repoDir: tmp, connectionString: "postgres://u@h/db" }]));
    const { store, added } = fakeStore(1);

    await seedProjectsFromEnv(store);
    expect(added).toEqual([]);
  });

  it("logs and returns on an unreadable seed file", async () => {
    vi.stubEnv("BRANCHKIT_SEED_PROJECTS", join(tmp, "missing.json"));
    const { store, added } = fakeStore();

    await seedProjectsFromEnv(store);
    expect(added).toEqual([]);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("cannot read"), expect.anything());
  });

  it("logs and returns when the seed file is not a JSON array", async () => {
    vi.stubEnv("BRANCHKIT_SEED_PROJECTS", seedFile({ name: "not-an-array" }));
    const { store, added } = fakeStore();

    await seedProjectsFromEnv(store);
    expect(added).toEqual([]);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("must contain a JSON array"));
  });

  it("assembles the same ProjectInput the wizard would and activates the added project", async () => {
    // A repo with a real Prisma migrations layout, so detection pre-selects prisma.
    const repo = join(tmp, "repo");
    const migrations = join(repo, "prisma", "migrations");

    mkdirSync(migrations, { recursive: true });
    writeFileSync(join(migrations, "migration_lock.toml"), 'provider = "postgresql"\n');

    vi.stubEnv(
      "BRANCHKIT_SEED_PROJECTS",
      seedFile([{ name: "demo", repoDir: repo, connectionString: "postgres://u@localhost/app_development" }])
    );

    const { store, added, activated } = fakeStore();

    await seedProjectsFromEnv(store);

    expect(added).toHaveLength(1);

    expect(added[0]).toMatchObject({
      name: "demo",
      repoDir: repo,
      baseConnectionString: "postgres://u@localhost/app_development",
      migration: { type: "prisma", migrationsPath: "prisma/migrations" },
      injection: DEFAULT_INJECTION,
      provisioning: DEFAULT_PROVISIONING,
      autoFetchIntervalMinutes: 0,
    });

    expect(added[0].naming.baseDbName).toBe("app_development");
    expect(activated).toEqual(["p0"]);
  });

  it("skips bad entries without blocking the rest", async () => {
    const plainRepo = join(tmp, "plain");

    mkdirSync(plainRepo, { recursive: true });
    // A repo with a Drizzle journal, so detection pre-selects drizzle.
    const drizzleRepo = join(tmp, "drizzle-repo");

    mkdirSync(join(drizzleRepo, "drizzle", "meta"), { recursive: true });
    writeFileSync(join(drizzleRepo, "drizzle", "meta", "_journal.json"), '{"entries":[]}');

    vi.stubEnv(
      "BRANCHKIT_SEED_PROJECTS",
      seedFile([
        // No database in the URL → inputFor throws → per-entry skip.
        { name: "broken", repoDir: plainRepo, connectionString: "not-a-postgres-url" },
        null,
        { name: "ok", repoDir: plainRepo, connectionString: "postgres://u@localhost/other_db" },
        { name: "drizzled", repoDir: drizzleRepo, connectionString: "postgres://u@localhost/third_db" },
      ])
    );

    const { store, added, activated } = fakeStore();

    await seedProjectsFromEnv(store);

    expect(added.map((p) => p.name)).toEqual(["ok", "drizzled"]);
    // A repo with no migrations layout falls through to the adapterless setup.
    expect(added[0].migration).toEqual({ type: "none" });
    expect(added[1].migration).toEqual({ type: "drizzle", migrationsPath: "drizzle" });
    // Each successful add re-points the active project; the last one wins.
    expect(activated).toEqual(["p0", "p1"]);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("skipped broken:"), expect.anything());
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("skipped <unnamed>:"), expect.anything());
  });
});

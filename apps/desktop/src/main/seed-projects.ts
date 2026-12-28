/**
 * Opt-in project seeding for demo/e2e launches: when `BRANCHKIT_SEED_PROJECTS`
 * points at a JSON file and the store holds zero projects, each entry is added
 * through the SAME path the setup wizard uses — inspectRepoDir detection,
 * wizard defaults, ConfigStore.add validation + safeStorage encryption — so a
 * seeded project is indistinguishable from a hand-added one. A non-empty store
 * is never touched, so the variable is inert on a real install. Pairs with
 * BRANCHKIT_USER_DATA (user-data-override.ts) for fully isolated instances.
 *
 * Entry shape: { "name": "...", "repoDir": "/abs/path", "connectionString": "postgres://..." }
 * The last successfully added entry becomes the active project.
 */
import { readFile } from "node:fs/promises";

import { DEFAULT_INJECTION } from "@branchkit/core/injection-settings";
import { dbNameFromConnectionString, defaultNamingForBase } from "@branchkit/core/worktree-naming";

import { DEFAULT_PROVISIONING, type ProjectInput } from "../shared/domain";
import type { ConfigStore } from "./config-store";
import { inspectRepoDir } from "./repo-inspect";

interface SeedEntry {
  connectionString: string;
  name: string;
  repoDir: string;
}

/** Mirror of the setup wizard's ProjectInput assembly for one seed entry. */
async function inputFor(entry: SeedEntry): Promise<ProjectInput> {
  const baseDbName = dbNameFromConnectionString(entry.connectionString);

  if (!baseDbName) {
    throw new Error("connectionString must be a postgres:// URL that names a database");
  }

  const inspection = await inspectRepoDir(entry.repoDir);

  return {
    name: entry.name,
    repoDir: entry.repoDir,
    baseConnectionString: entry.connectionString,
    naming: defaultNamingForBase(baseDbName),
    // Same precedence as the wizard's detection-pre-selected ORM card.
    migration: inspection.prismaMigrationsPath
      ? { type: "prisma", migrationsPath: inspection.prismaMigrationsPath }
      : inspection.drizzleMigrationsPath
        ? { type: "drizzle", migrationsPath: inspection.drizzleMigrationsPath }
        : { type: "none" },
    injection: DEFAULT_INJECTION,
    provisioning: DEFAULT_PROVISIONING,
    autoFetchIntervalMinutes: 0,
  };
}

export async function seedProjectsFromEnv(store: ConfigStore): Promise<void> {
  const path = process.env.BRANCHKIT_SEED_PROJECTS;

  if (!path || store.list().length > 0) {
    return;
  }

  let entries: unknown;

  try {
    entries = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    console.error(`seed-projects: cannot read ${path}:`, error instanceof Error ? error.message : error);

    return;
  }

  if (!Array.isArray(entries)) {
    console.error(`seed-projects: ${path} must contain a JSON array of {name, repoDir, connectionString}`);

    return;
  }

  for (const entry of entries as SeedEntry[]) {
    // Per-entry: one bad entry (missing repo, invalid URL) must not block the rest
    // or the app boot; ConfigStore.add applies the shared schema validation.
    try {
      const summary = store.add(await inputFor(entry));

      store.setLastActiveProjectId(summary.id);
      console.log(`seed-projects: added ${summary.name}`);
    } catch (error) {
      console.error(`seed-projects: skipped ${entry?.name ?? "<unnamed>"}:`, error instanceof Error ? error.message : error);
    }
  }
}

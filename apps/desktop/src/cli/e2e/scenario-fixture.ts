/**
 * Shared repo + base-DB staging for the lifecycle e2e suites (server-lifecycle,
 * worktree-lifecycle) — the same setup idiom as cli-matrix, extracted so new suites
 * don't reach into (or churn) that file. cli-matrix keeps its private copies on
 * purpose: it predates this module and is left untouched.
 */
import { Client } from "pg";

import type { AdapterFixture } from "./adapter-fixtures";
import { createRepo, type GitRepo } from "./git-fixture";
import { assertNotHostRepo, type E2eServer } from "./harness";

export const BASE_DB = "e2e_base";
export const SNAPSHOT_DB = "e2e_base_snapshot";

/** Mirrors defaultNamingForBase("e2e_base") → prefix "e2e_base_dev_", slug of the branch. */
export function devDbFor(branch: string): string {
  return `e2e_base_dev_${branch.replace(/[^a-z0-9]+/gi, "_")}`;
}

/** Query an arbitrary connection string (proves an env-file URL is genuinely connectable). */
export async function querySql(url: string, sql: string): Promise<Record<string, unknown>[]> {
  const client = new Client({ connectionString: url });

  await client.connect();

  try {
    return (await client.query(sql)).rows as Record<string, unknown>[];
  } finally {
    await client.end();
  }
}

/**
 * Repo with NO migration artifacts + `e2e_base` (widget table, 3 rows) — the CLI's
 * auto-detect fallback finds neither prisma nor drizzle markers and lands on the
 * none adapter.
 */
export async function setupBareBase(server: E2eServer, tmp: string): Promise<GitRepo> {
  const repo = createRepo(tmp);

  assertNotHostRepo(repo.root);
  await server.run("postgres", `CREATE DATABASE "${BASE_DB}"`);
  await server.run(BASE_DB, "CREATE TABLE widget (id int); INSERT INTO widget VALUES (1),(2),(3);");

  return repo;
}

/** Repo with `names` committed on main + `e2e_base` (widget table + seeded ledger). */
export async function setupBase(server: E2eServer, tmp: string, fx: AdapterFixture, names: readonly string[]): Promise<GitRepo> {
  const repo = await setupBareBase(server, tmp);

  await fx.writeMigrations(repo.root, names);
  repo.commitAll("feat: migrations");
  await fx.seedLedger(server.run, BASE_DB, names);

  return repo;
}

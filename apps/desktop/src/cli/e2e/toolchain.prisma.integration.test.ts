/**
 * Tier 2 — Prisma toolchain conformance. Runs the REAL `prisma migrate deploy` against
 * the container, then asserts the Prisma adapter reads the resulting
 * `_prisma_migrations` ledger exactly right, and that the full CLI loop
 * (ensure → status → promote) behaves on a toolchain-written ledger. This is the pin
 * that goes red if a Prisma bump changes the ledger schema the adapter depends on.
 *
 * Own file → own container, so it runs in parallel with the Drizzle toolchain suite.
 */
import { join } from "node:path";

import type { MigrationAdapter } from "@pg-worktrees/core/adapters/adapter";
import { PrismaMigrationAdapter } from "@pg-worktrees/core/adapters/prisma";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createConnector } from "../../main/pg-client";
import { makeTmpParent, rmTmp } from "./git-fixture";
import { cli, type E2eServer, hasDocker, parseJsonLine, resetE2e, startServer, stubE2eEnv } from "./harness";
import { containerMajorFor, resolvePgTools } from "./pg-tools-fixture";
import { stageFixture } from "./toolchain-fixture";

const BASE_DB = "e2e_base";
const EXPECTED = ["20240101000000_init", "20240102000000_add_gadget"];

const tools = hasDocker() ? resolvePgTools() : null;
const suite = tools ? describe : describe.skip;
if (hasDocker() && !tools) {
  console.warn("[e2e toolchain.prisma] Docker present but pg tools unavailable — suite skipped");
}

suite("Prisma toolchain conformance (real prisma migrate deploy)", () => {
  const activeTools = tools;
  if (!activeTools) {
    return;
  }
  let server: E2eServer;
  beforeAll(async () => {
    server = await startServer(containerMajorFor(activeTools));
  }, 180_000);
  afterAll(async () => {
    await server?.stop();
  });

  let tmp: string;
  beforeEach(async () => {
    await server.dropAllE2e();
    tmp = makeTmpParent();
    stubE2eEnv({ toolsRoot: activeTools.rootDir, configPath: join(tmp, "no-config.json") });
  });
  afterEach(() => {
    resetE2e();
    rmTmp(tmp);
  });

  it("the adapter reads a real prisma-deploy ledger, and the CLI loop promotes a toolchain-migrated dev DB", async () => {
    const { repo, runToolchain } = stageFixture("prisma-app", tmp);
    await server.run("postgres", `CREATE DATABASE "${BASE_DB}"`);

    // The real toolchain writes _prisma_migrations into base.
    runToolchain("prisma", ["migrate", "deploy", "--schema", join(repo.root, "prisma", "schema.prisma")], server.uriFor(BASE_DB));

    // Conformance pin: the adapter names exactly the committed migrations, in order.
    const adapter: MigrationAdapter = new PrismaMigrationAdapter("prisma/migrations");
    const connector = createConnector(server.uriFor(BASE_DB));
    expect(await adapter.listAppliedMigrations(connector, BASE_DB, [repo.root])).toEqual(EXPECTED);
    expect(await adapter.listOnDiskMigrations(repo.root)).toEqual(EXPECTED);

    // Full CLI loop over the toolchain-written ledger.
    const wt = repo.addWorktree("feat-a");
    const url = server.uriFor(BASE_DB);
    expect((await cli(["ensure", "--worktree", wt, "--url", url])).code).toBe(0);

    const status = parseJsonLine((await cli(["status", "--json", "--worktree", wt, "--url", url])).out);
    expect(status.guarded).toBe(true);
    expect(status.migrations.state).toBe("in_sync");
    expect(status.migrations.promotable).toBe(true);

    expect((await cli(["promote", "--yes", "--worktree", wt, "--url", url])).code).toBe(0);
    // Base still carries both migrations after the promote.
    expect(await adapter.listAppliedMigrations(connector, BASE_DB, [repo.root])).toEqual(EXPECTED);
  }, 240_000);
});

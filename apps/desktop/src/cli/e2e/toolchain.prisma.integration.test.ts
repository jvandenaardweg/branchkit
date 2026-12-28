/**
 * Tier 2 — Prisma toolchain conformance. Runs the REAL `prisma migrate deploy` against
 * the container, then asserts the Prisma adapter reads the resulting
 * `_prisma_migrations` ledger exactly right, and that the full CLI loop
 * (ensure → status → promote) behaves on a toolchain-written ledger. This is the pin
 * that goes red if a Prisma bump changes the ledger schema the adapter depends on.
 *
 * Runs once per supported Prisma major: the fixtures differ only in how the toolchain
 * gets its connection (6: `url = env(...)` in schema.prisma; 7: `prisma.config.ts`
 * datasource), which is exactly the surface Prisma 7 broke — the folder layout and
 * ledger the adapter depends on must stay identical across majors.
 *
 * Own file → own container, so it runs in parallel with the Drizzle toolchain suite.
 */
import { join } from "node:path";

import type { MigrationAdapter } from "@branchkit/core/adapters/adapter";
import { PrismaMigrationAdapter } from "@branchkit/core/adapters/prisma";
import { createConnector } from "@branchkit/node/pg-client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { makeTmpParent, rmTmp } from "./git-fixture";
import { cli, type E2eServer, hasDocker, parseJsonLine, resetE2e, startServer, stubE2eEnv } from "./harness";
import { containerMajorFor, resolvePgTools } from "./pg-tools-fixture";
import { stageFixture } from "./toolchain-fixture";

const BASE_DB = "e2e_base";
const EXPECTED = ["20240101000000_init", "20240102000000_add_gadget"];

// One case per supported Prisma major. Schema/config paths are relative to the staged
// repo root, which is also the toolchain's cwd. Prisma 7 takes no --schema: it reads
// the fixture's prisma.config.ts (auto-discovered from cwd).
const CASES = [
  { deployArgs: ["migrate", "deploy", "--schema", "prisma/schema.prisma"], fixture: "prisma-app", label: "prisma 6" },
  { deployArgs: ["migrate", "deploy"], fixture: "prisma-7-app", label: "prisma 7" },
];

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

  it.each(CASES)(
    "$label: the adapter reads a real prisma-deploy ledger, and the CLI loop promotes a toolchain-migrated dev DB",
    async ({ deployArgs, fixture }) => {
      const { repo, runToolchain } = stageFixture(fixture, tmp);

      await server.run("postgres", `CREATE DATABASE "${BASE_DB}"`);

      // The real toolchain writes _prisma_migrations into base.
      runToolchain("prisma", deployArgs, server.uriFor(BASE_DB));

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
    },
    240_000
  );
});

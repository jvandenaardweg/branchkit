/**
 * Tier 2 — Drizzle toolchain conformance. Runs the REAL `drizzle-kit migrate` against
 * the container, then asserts the Drizzle adapter maps the resulting
 * `drizzle.__drizzle_migrations` rows (content hash + `created_at` == journal `when`, and
 * since 1.0 the name of the folder) back to the committed migrations, and that the full CLI loop behaves on that
 * ledger. This is the pin that goes red if a drizzle-kit bump changes the ledger
 * schema or the hash/when the adapter depends on.
 *
 * Own file → own container, so it runs in parallel with the Prisma toolchain suite.
 */
import { join } from "node:path";

import { DrizzleMigrationAdapter } from "@branchkit/core/adapters/drizzle";
import { createConnector } from "@branchkit/node/pg-client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { makeTmpParent, rmTmp } from "./git-fixture";
import { cli, type E2eServer, hasDocker, parseJsonLine, resetE2e, startServer, stubE2eEnv } from "./harness";
import { containerMajorFor, resolvePgTools } from "./pg-tools-fixture";
import { stageFixture } from "./toolchain-fixture";

const BASE_DB = "e2e_base";

const tools = hasDocker() ? resolvePgTools() : null;
const suite = tools ? describe : describe.skip;

if (hasDocker() && !tools) {
  console.warn("[e2e toolchain.drizzle] Docker present but pg tools unavailable — suite skipped");
}

suite("Drizzle toolchain conformance (real drizzle-kit migrate)", () => {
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

  it.each([
    ["drizzle-app", ["0000_init", "0001_add_gadget"]],
    ["drizzle-1-app", ["20261229150535_init", "20261229150538_add_gadget"]],
  ])(
    "the adapter maps a real drizzle-kit ledger back to the migrations of %s, and the CLI loop promotes a toolchain-migrated dev DB",
    async (fixture, expected) => {
      const { repo, runToolchain } = stageFixture(fixture, tmp);

      await server.run("postgres", `CREATE DATABASE "${BASE_DB}"`);

      // The real toolchain writes drizzle.__drizzle_migrations into base.
      runToolchain("drizzle-kit", ["migrate"], server.uriFor(BASE_DB));

      // Conformance pin: the rows resolve to the committed migrations, in order.
      const adapter = new DrizzleMigrationAdapter("drizzle");
      const connector = createConnector(server.uriFor(BASE_DB));

      expect(await adapter.listAppliedMigrations(connector, BASE_DB, [repo.root])).toEqual(expected);
      expect(await adapter.listOnDiskMigrations(repo.root)).toEqual(expected);

      // Full CLI loop over the toolchain-written ledger.
      const wt = repo.addWorktree("feat-a");
      const url = server.uriFor(BASE_DB);

      expect((await cli(["ensure", "--worktree", wt, "--url", url])).code).toBe(0);

      const status = parseJsonLine((await cli(["status", "--json", "--worktree", wt, "--url", url])).out);

      expect(status.guarded).toBe(true);
      expect(status.migrations.state).toBe("in_sync");
      expect(status.migrations.promotable).toBe(true);

      expect((await cli(["promote", "--yes", "--worktree", wt, "--url", url])).code).toBe(0);
      expect(await adapter.listAppliedMigrations(connector, BASE_DB, [repo.root])).toEqual(expected);
    },
    240_000
  );
});

/**
 * Tier 1b — server-wide lifecycle commands (refresh + the backup family) against a
 * real container, plus the pg-tools availability guard. Runs once with the Prisma
 * fixture: per-adapter dump/restore ledger survival is already pinned by the
 * cli-matrix suite, and these commands share that same path — the worktree-lifecycle
 * suite carries Drizzle. refresh/backup are the first e2e proof of the CLI's lazy
 * PgToolRunner driving real pg_dump | pg_restore end to end.
 *
 * Own file → own container, so it runs in parallel with the other e2e suites.
 */
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { prismaFixture } from "./adapter-fixtures";
import { createRepo, makeTmpParent, rmTmp } from "./git-fixture";
import { assertNotHostRepo, cli, type E2eServer, hasDocker, parseJsonLine, resetE2e, startServer, stubE2eEnv } from "./harness";
import { containerMajorFor, resolvePgTools } from "./pg-tools-fixture";
import { BASE_DB, devDbFor, setupBase, SNAPSHOT_DB } from "./scenario-fixture";

const tools = hasDocker() ? resolvePgTools() : null;
const suite = tools ? describe : describe.skip;
if (hasDocker() && !tools) {
  console.warn("[e2e server-lifecycle] Docker present but pg tools unavailable — suite skipped");
}

/** A seeded, out-of-namespace-proof backup name (fixed timestamp — no same-second collisions). */
const SEEDED_BACKUP = "e2e_base_bak_20240101000000";

suite("server lifecycle commands (refresh + backup family, real Postgres)", () => {
  const activeTools = tools;
  if (!activeTools) {
    return;
  }
  const fx = prismaFixture;
  const [m1, m2, m3] = fx.migrations;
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

  it("refresh builds the snapshot from base (data + ledger through pg_dump|pg_restore), and rebuilds it fresh", async () => {
    const repo = await setupBase(server, tmp, fx, [m1, m2]);
    const url = server.uriFor(BASE_DB);

    // First refresh: no snapshot exists yet.
    const first = await cli(["refresh", "--repo", repo.root, "--url", url]);
    expect(first.code).toBe(0);
    expect(first.out.findLast((l) => l.trim().length > 0)).toBe(`snapshot ready: ${SNAPSHOT_DB}`);

    // The dump/restore carried both the data and the applied-migration ledger.
    expect(await server.dbExists(SNAPSHOT_DB)).toBe(true);
    const widgets = await server.run(SNAPSHOT_DB, "SELECT count(*)::int AS c FROM widget");
    expect(Number(widgets[0].c)).toBe(3);
    expect(await fx.countApplied(server.run, SNAPSHOT_DB)).toBe(2);

    // Second refresh after base moved: the snapshot is genuinely rebuilt, not stale.
    await server.run(BASE_DB, "INSERT INTO widget VALUES (999)");
    const second = await cli(["refresh", "--json", "--repo", repo.root, "--url", url]);
    expect(second.code).toBe(0);
    expect(parseJsonLine<{ snapshot: string }>(second.out)).toEqual({ snapshot: SNAPSHOT_DB });
    const after = await server.run(SNAPSHOT_DB, "SELECT count(*)::int AS c FROM widget");
    expect(Number(after[0].c)).toBe(4);
  }, 120_000);

  it("refresh fails (exit 1) when the base database does not exist", async () => {
    // Repo with committed migrations but no base DB at all.
    const repo = createRepo(tmp);
    assertNotHostRepo(repo.root);
    await fx.writeMigrations(repo.root, [m1, m2]);
    repo.commitAll("feat: migrations");

    const res = await cli(["refresh", "--repo", repo.root, "--url", server.uriFor(BASE_DB)]);
    expect(res.code).toBe(1);
    expect(res.err.join("")).toContain(`base database "${BASE_DB}" does not exist`);
    expect(await server.dbExists(SNAPSHOT_DB)).toBe(false);
  }, 120_000);

  it("refresh and backup refuse (exit 2) before any DB work when pg tools are absent", async () => {
    const repo = createRepo(tmp);
    assertNotHostRepo(repo.root);
    // The real resolution chain: BRANCHKIT_PG_DIR → pgRootDirForCli → availablePgMajorsAt.
    vi.stubEnv("BRANCHKIT_PG_DIR", join(tmp, "no-tools"));
    // A dead URL — succeeding proves the guard fires before any connection is made.
    const deadUrl = "postgres://user:pass@127.0.0.1:1/e2e_base";

    for (const argv of [["refresh"], ["backup"]]) {
      const res = await cli([...argv, "--repo", repo.root, "--url", deadUrl]);
      expect(res.code).toBe(2);
      expect(res.err.join("")).toContain("needs the app's bundled Postgres tools");
    }
  }, 120_000);

  it("backup copies base (data + ledger); backup list is newest-first and only ever names backups", async () => {
    const repo = await setupBase(server, tmp, fx, [m1, m2]);
    const url = server.uriFor(BASE_DB);
    // A dev DB that must never show up in `backup list`.
    const wt = repo.addWorktree("feat-a");
    expect((await cli(["ensure", "--worktree", wt, "--url", url])).code).toBe(0);

    // No backups yet.
    const empty = await cli(["backup", "list", "--json", "--repo", repo.root, "--url", url]);
    expect(empty.code).toBe(0);
    expect(parseJsonLine<unknown[]>(empty.out)).toEqual([]);
    const emptyHuman = await cli(["backup", "list", "--repo", repo.root, "--url", url]);
    expect(emptyHuman.out.join("\n")).toContain("no backup databases found.");

    // An older backup seeded by name (list is name-based via parseBackupTimestamp).
    await server.run("postgres", `CREATE DATABASE "${SEEDED_BACKUP}"`);

    // A real backup: stdout is the name only.
    const backedUp = await cli(["backup", "--repo", repo.root, "--url", url]);
    expect(backedUp.code).toBe(0);
    const newBackup = backedUp.out.findLast((l) => l.trim().length > 0);
    if (newBackup === undefined) {
      throw new Error("backup printed no name");
    }
    expect(newBackup).toMatch(/^e2e_base_bak_\d{14}$/);

    // The copy carried data + ledger through pg_dump | pg_restore.
    const widgets = await server.run(newBackup, "SELECT count(*)::int AS c FROM widget");
    expect(Number(widgets[0].c)).toBe(3);
    expect(await fx.countApplied(server.run, newBackup)).toBe(2);

    // list: exactly the two backups, newest first — never base/snapshot/dev DBs.
    const listed = parseJsonLine<Array<{ createdAt: string; name: string }>>(
      (await cli(["backup", "list", "--json", "--repo", repo.root, "--url", url])).out
    );
    expect(listed.map((b) => b.name)).toEqual([newBackup, SEEDED_BACKUP]);
    expect(Number.isNaN(Date.parse(listed[0].createdAt))).toBe(false);
  }, 120_000);

  it("backup drop removes a backup, and refuses base and dev-DB names (exit 2, nothing dropped)", async () => {
    const repo = await setupBase(server, tmp, fx, [m1, m2]);
    const url = server.uriFor(BASE_DB);
    const wt = repo.addWorktree("feat-a");
    const devDb = devDbFor("feat-a");
    expect((await cli(["ensure", "--worktree", wt, "--url", url])).code).toBe(0);
    await server.run("postgres", `CREATE DATABASE "${SEEDED_BACKUP}"`);

    // Off a TTY without --yes it refuses before touching anything.
    const unconfirmed = await cli(["backup", "drop", SEEDED_BACKUP, "--repo", repo.root, "--url", url]);
    expect(unconfirmed.code).toBe(2);
    expect(await server.dbExists(SEEDED_BACKUP)).toBe(true);

    const dropped = await cli(["backup", "drop", SEEDED_BACKUP, "--repo", repo.root, "--url", url, "--yes"]);
    expect(dropped.code).toBe(0);
    expect(dropped.out.join("\n")).toContain(`dropped backup ${SEEDED_BACKUP}`);
    expect(await server.dbExists(SEEDED_BACKUP)).toBe(false);

    for (const name of [BASE_DB, devDb]) {
      const res = await cli(["backup", "drop", name, "--repo", repo.root, "--url", url, "--yes"]);
      expect(res.code).toBe(2);
      expect(res.err.join("")).toContain("refusing to drop");
      expect(await server.dbExists(name)).toBe(true);
    }
  }, 120_000);

  it("backup restore overwrites base + snapshot from the backup, preserving the current base as a new backup first", async () => {
    const repo = await setupBase(server, tmp, fx, [m1, m2]);
    const url = server.uriFor(BASE_DB);

    // A backup with the "good" state (widget=3, ledger=2), seeded by SQL so its
    // name never collides with the preserve-backup restore takes in the same second.
    await server.run("postgres", `CREATE DATABASE "${SEEDED_BACKUP}"`);
    await server.run(SEEDED_BACKUP, "CREATE TABLE widget (id int); INSERT INTO widget VALUES (1),(2),(3);");
    await fx.seedLedger(server.run, SEEDED_BACKUP, [m1, m2]);

    // Base then diverges (widget=4, ledger=3) — restore must roll BOTH back.
    await server.run(BASE_DB, "INSERT INTO widget VALUES (999)");
    await fx.seedLedger(server.run, BASE_DB, [m1, m2, m3]);

    const res = await cli(["backup", "restore", SEEDED_BACKUP, "--yes", "--repo", repo.root, "--url", url]);
    expect(res.code).toBe(0);
    expect(res.out.join("\n")).toContain(`restored ${SEEDED_BACKUP} over ${BASE_DB}`);

    // Base is back on the backup's state, stamped with restore provenance.
    const widgets = await server.run(BASE_DB, "SELECT count(*)::int AS c FROM widget");
    expect(Number(widgets[0].c)).toBe(3);
    expect(await fx.countApplied(server.run, BASE_DB)).toBe(2);
    const comment = await server.run(
      "postgres",
      "SELECT shobj_description(d.oid, 'pg_database') AS c FROM pg_database d WHERE datname = $1",
      [BASE_DB]
    );
    expect(String(comment[0].c)).toContain("restoredFrom");

    // The snapshot was rebuilt from the restored base.
    const snapWidgets = await server.run(SNAPSHOT_DB, "SELECT count(*)::int AS c FROM widget");
    expect(Number(snapWidgets[0].c)).toBe(3);

    // The pre-restore base survives as a NEW backup carrying the divergent state.
    const listed = parseJsonLine<Array<{ name: string }>>((await cli(["backup", "list", "--json", "--repo", repo.root, "--url", url])).out);
    expect(listed).toHaveLength(2);
    const preserved = listed.map((b) => b.name).find((name) => name !== SEEDED_BACKUP);
    if (preserved === undefined) {
      throw new Error("restore did not preserve the previous base as a backup");
    }
    const preservedWidgets = await server.run(preserved, "SELECT count(*)::int AS c FROM widget");
    expect(Number(preservedWidgets[0].c)).toBe(4);
    expect(await fx.countApplied(server.run, preserved)).toBe(3);
  }, 120_000);

  it("backup restore guards: no --yes off a TTY (exit 2, untouched), non-backup name (exit 2), missing backup (exit 1)", async () => {
    const repo = await setupBase(server, tmp, fx, [m1, m2]);
    const url = server.uriFor(BASE_DB);
    await server.run("postgres", `CREATE DATABASE "${SEEDED_BACKUP}"`);
    await server.run(BASE_DB, "INSERT INTO widget VALUES (999)");

    const unconfirmed = await cli(["backup", "restore", SEEDED_BACKUP, "--repo", repo.root, "--url", url]);
    expect(unconfirmed.code).toBe(2);
    expect(unconfirmed.err.join("")).toContain("refusing to proceed without confirmation");
    const widgets = await server.run(BASE_DB, "SELECT count(*)::int AS c FROM widget");
    expect(Number(widgets[0].c)).toBe(4);

    const notABackup = await cli(["backup", "restore", SNAPSHOT_DB, "--yes", "--repo", repo.root, "--url", url]);
    expect(notABackup.code).toBe(2);
    expect(notABackup.err.join("")).toContain("refusing to restore");

    const missing = await cli(["backup", "restore", "e2e_base_bak_20990101000000", "--yes", "--repo", repo.root, "--url", url]);
    expect(missing.code).toBe(1);
    expect(missing.err.join("")).toContain("does not exist — nothing to restore");
  }, 120_000);
});

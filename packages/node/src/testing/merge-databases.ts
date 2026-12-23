/** Test-only: a base, the data a branch of it began with, and that branch, on a real Postgres. */
import { execFileSync } from "node:child_process";

import { type DbMeta, parseDbMeta } from "@branchkit/core/db-meta";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { Client } from "pg";

import type { Side, Take } from "../merge/classify";
import { type MergePlan, type MergeRequest, withMerge } from "../merge/merge";
import type { TablePlan } from "../merge/plan";
import type { MergeSide } from "../merge/state";
import { undoMerge } from "../merge/undo";

/** An own server to run these tests on, instead of a container. */
const OWN_SERVER = process.env.MERGE_TEST_URL;

export function hasServer(): boolean {
  if (OWN_SERVER) {
    return true;
  }
  try {
    execFileSync("docker", ["info"], { stdio: "ignore", timeout: 8000 });
    return true;
  } catch {
    return false;
  }
}

export async function startServer(image = "postgres:16"): Promise<{ stop(): Promise<unknown>; url: string }> {
  if (OWN_SERVER) {
    return { stop: () => Promise.resolve(), url: OWN_SERVER };
  }
  // Nothing here has to survive a crash. Kept in memory, as other suites use the disk at the same time.
  const container = await new PostgreSqlContainer(image)
    .withCommand(["postgres", "-c", "fsync=off"])
    .withTmpFs({ "/var/lib/postgresql/data": "rw" })
    .start();
  return { stop: () => container.stop(), url: container.getConnectionUri() };
}

export async function connect(url: string, database: string): Promise<Client> {
  const at = new URL(url);
  at.pathname = `/${database}`;
  const client = new Client({ connectionString: at.toString() });
  client.on("error", () => {});
  await client.connect();
  return client;
}

export type Which = MergeSide | "start";
export type Row = Record<string, unknown>;

export const take =
  (side: Side): Take =>
  () =>
    side;
export const takeNothing: Take = () => null;

export type MergeOptions = Partial<Pick<MergeRequest, "refs" | "remembered" | "skip" | "start">> & {
  /** Runs after the plan was shown. */
  meanwhile?: () => Promise<unknown>;
  take?: Take;
};

export class MergeDatabases {
  readonly names: Record<Which, string>;
  private readonly original: string;
  readonly url: string;

  private constructor(url: string, name: string) {
    this.url = url;
    this.original = `${name}_original`;
    this.names = { base: `${name}_base`, branch: `${name}_branch`, start: `${name}_start` };
  }

  /** Makes them the way `branchkit new` does. */
  static async create(url: string, name: string, schema: string): Promise<MergeDatabases> {
    const databases = new MergeDatabases(url, name);
    await databases.drop();
    await databases.admin(`CREATE DATABASE ${databases.original}`);
    await databases.query(databases.original, schema);
    await databases.reset();
    return databases;
  }

  /** Makes all three anew, as they were. */
  async reset(): Promise<void> {
    const { base, branch, start } = this.names;
    await this.dropAll([base, branch, start]);
    await this.admin(`CREATE DATABASE ${base} TEMPLATE ${this.original}`);
    const [point] = await this.run(
      "base",
      `SELECT system_identifier || '/' || d.oid || '/' || pg_snapshot_xmin(pg_current_snapshot()) || '/schema' AS base,
        system_identifier || '/' || pg_snapshot_xmin(pg_current_snapshot()) AS branch
        FROM pg_control_system(), pg_database d WHERE datname = current_database()`
    );
    await this.admin(`CREATE DATABASE ${start} TEMPLATE ${this.original}`);
    await this.admin(`CREATE DATABASE ${branch} TEMPLATE ${this.original}`);
    await this.admin(`COMMENT ON DATABASE ${start} IS '${JSON.stringify({ startId: "s", syncPoint: point.base })}'`);
    await this.admin(`COMMENT ON DATABASE ${branch} IS '${JSON.stringify({ start: "s", startPoint: point.branch })}'`);
  }

  /** Puts another database in base's place, as it was when the branch began: a promote or a restore does that. */
  async replaceBase(): Promise<void> {
    await this.dropAll([this.names.base]);
    await this.admin(`CREATE DATABASE ${this.names.base} TEMPLATE ${this.original}`);
  }

  /** What the comment of a database says. */
  async meta(which: Which): Promise<DbMeta> {
    const [{ comment }] = await this.admin(
      `SELECT shobj_description(oid, 'pg_database') AS comment FROM pg_database WHERE datname = '${this.names[which]}'`
    );
    return parseDbMeta(comment as string | null);
  }

  /** What core's privateStart says. */
  async start(): Promise<MergeRequest["start"]> {
    const [branch, start] = [await this.meta("branch"), await this.meta("start")];
    return { basePoint: start.syncPoint, branchPoint: branch.startPoint, dbName: this.names.start };
  }

  drop(): Promise<void> {
    return this.dropAll([...Object.values(this.names), this.original]);
  }

  private async dropAll(names: string[]): Promise<void> {
    for (const name of names) {
      await this.admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    }
  }

  /** Leaves only comparing all rows to tell what changed. */
  async forgetPoints(): Promise<void> {
    await this.admin(`COMMENT ON DATABASE ${this.names.start} IS '{"startId": "s"}'`);
    const { startPoint: _, ...meta } = await this.meta("branch");
    await this.admin(`COMMENT ON DATABASE ${this.names.branch} IS '${JSON.stringify(meta)}'`);
  }

  /**
   * The rows that are older than the points say a change can be, and yet not in the start: there should be none.
   * Asked in another way than the merge does it.
   */
  async lostChanges(clients: Record<Which, Client>, tables: string[]): Promise<string[]> {
    const { basePoint, branchPoint } = await this.start();
    const lost: string[] = [];
    // The point is about another database when base was replaced since.
    const { rows } = await clients.base.query<{ oid: string }>(
      "SELECT oid::text AS oid FROM pg_database WHERE datname = current_database()"
    );
    const isKnown = basePoint?.split("/")[1] === rows[0].oid;
    for (const [side, xid] of [
      ["base", isKnown ? basePoint?.split("/")[2] : undefined],
      ["branch", branchPoint?.split("/")[1]],
    ] as const) {
      for (const table of xid === undefined ? [] : tables) {
        const old = await clients[side].query<{ row: string }>(`SELECT t::text AS row FROM ${table} t WHERE xmin::text::bigint < ${xid}`);
        const start = await clients.start.query<{ row: string }>(`SELECT t::text AS row FROM ${table} t`);
        const left = new Map<string, number>();
        for (const { row } of start.rows) {
          left.set(row, (left.get(row) ?? 0) + 1);
        }
        for (const { row } of old.rows) {
          const times = left.get(row) ?? 0;
          left.set(row, times - 1);
          if (times === 0) {
            lost.push(`${side} ${table} ${row}`);
          }
        }
      }
    }
    return lost;
  }

  connect(which: Which): Promise<Client> {
    return connect(this.url, this.names[which]);
  }

  async admin(sql: string): Promise<Row[]> {
    return this.query("postgres", sql);
  }

  /** Runs `sql` in one of them, or in all. */
  async run(which: Which | "all", sql: string): Promise<Row[]> {
    if (which === "all") {
      await Promise.all(Object.values(this.names).map((name) => this.query(name, sql)));
      return [];
    }
    return this.query(this.names[which], sql);
  }

  private async query(database: string, sql: string): Promise<Row[]> {
    const client = await connect(this.url, database);
    try {
      const result = await client.query<Row>(sql);
      return [result].flat().at(-1)?.rows ?? [];
    } finally {
      await client.end();
    }
  }

  async request(from: MergeSide, { refs, remembered, skip, start }: MergeOptions = {}): Promise<MergeRequest> {
    return {
      base: this.names.base,
      branch: this.names.branch,
      connectionString: this.url,
      from,
      refs,
      remembered,
      skip,
      start: start ?? (await this.start()),
    };
  }

  async plan(from: MergeSide, options: MergeOptions = {}): Promise<MergePlan> {
    return withMerge(await this.request(from, options), (merge) => merge.plan(options.take ?? takeNothing));
  }

  /** Plans and writes, as the command does. */
  async merge(from: MergeSide, options: MergeOptions = {}): Promise<MergePlan & { merged: boolean }> {
    const { meanwhile, take: side = takeNothing } = options;
    return withMerge(await this.request(from, options), async (merge) => {
      const shown = await merge.plan(side);
      await meanwhile?.();
      return merge.write(side, shown);
    });
  }

  /** `mergedAt`: of the merge to undo, when that is not the last one that `into` says it got. */
  async undo(into: MergeSide, mergedAt?: string): Promise<TablePlan[]> {
    const { branch, start } = this.names;
    const last = mergedAt ?? String((await this.meta(into)).mergedAt);
    return undoMerge({ branch, connectionString: this.url, mergedAt: last, start, target: this.names[into] });
  }
}

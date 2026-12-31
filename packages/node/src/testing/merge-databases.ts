/** Test-only: a base, the data a branch of it began with, and that branch, on a real Postgres. */
import { type DbMeta, parseDbMeta } from "@branchkit/core/db-meta";
import { hasDocker, startPostgres } from "@branchkit/core/testing/postgres-container";
import { Client } from "pg";
import { vi } from "vitest";

import type { Side, Take } from "../merge/classify";
import { type MergePlan, type MergeRequest, withMerge } from "../merge/merge";
import type { TablePlan } from "../merge/plan";
import type { MergeSide } from "../merge/state";
import { type KeptMerge, keptMerges, undoMerge } from "../merge/undo";
import { newClient } from "../pg-client";
import { keepCounters, shareCounters } from "../shared-counters";
import { POINT_SQL } from "../snapshot-sync";

/** An own server to run these tests on, instead of a container. */
const OWN_SERVER = process.env.MERGE_TEST_URL;

export const hasServer = (): boolean => Boolean(OWN_SERVER) || hasDocker();

export async function startServer(major = Number(process.env.TEST_POSTGRES ?? 18)): Promise<{ stop(): Promise<unknown>; url: string }> {
  if (OWN_SERVER) {
    return { stop: () => Promise.resolve(), url: OWN_SERVER };
  }

  const container = await startPostgres(major);

  return { stop: () => container.stop(), url: container.getConnectionUri() };
}

export async function connect(url: string, database: string): Promise<Client> {
  const at = new URL(url);

  at.pathname = `/${database}`;
  // With the settings that Branchkit's own have, whatever the server has: the SQL of these tests counts on them.
  const client = newClient({ connectionString: at.toString() });

  await client.connect();
  await client.query("SET DateStyle = 'ISO'; SET TimeZone = 'UTC'");

  return client;
}

/** Runs `fn` as if the process died when it was about to send the `nth` query like `at`; true when it got that far. */
export async function killedAt(at: RegExp, nth: number, fn: () => Promise<unknown>): Promise<boolean> {
  const query = Client.prototype.query;
  let left = nth;

  const spy = vi.spyOn(Client.prototype, "query").mockImplementation(function kill(this: Client, ...args: unknown[]) {
    left -= left > 0 && at.test(String(args[0])) ? 1 : 0;

    if (left === 0) {
      throw new Error("killed");
    }

    return Reflect.apply(query, this, args);
  } as never);

  try {
    await fn();
  } catch (error) {
    if (left > 0) {
      throw error;
    }
  } finally {
    spy.mockRestore();
  }

  return left === 0;
}

export type Which = MergeSide | "start";
export type Row = Record<string, unknown>;

export const take =
  (side: Side): Take =>
  () =>
    side;
export const takeNothing: Take = () => null;

type MergeOptions = Partial<Pick<MergeRequest, "logs" | "remembered" | "skip" | "start">> & {
  /** Whether it may do nothing else than what was shown: always, unless there is a `meanwhile`. */
  isExact?: boolean;
  /** Runs after the plan was shown. */
  meanwhile?: () => Promise<unknown>;
  take?: Take;
};

export class MergeDatabases {
  private readonly isShared: boolean;
  readonly names: Record<Which, string>;
  private readonly original: string;
  /** The other branches of base. */
  private readonly siblings: MergeDatabases[] = [];
  readonly url: string;

  private constructor(
    url: string,
    name: string,
    isShared: boolean,
    { base, original } = { base: `${name}_base`, original: `${name}_original` }
  ) {
    this.url = url;
    this.isShared = isShared;
    this.original = original;
    this.names = { base, branch: `${name}_branch`, start: `${name}_start` };
  }

  /** Makes them the way `branchkit new` does. `isShared`: the branch takes its numbers from the base's counters. */
  static async create(url: string, name: string, schema: string, { isShared = false } = {}): Promise<MergeDatabases> {
    const databases = new MergeDatabases(url, name, isShared);

    await databases.drop();
    await databases.admin(`CREATE DATABASE ${databases.original}`);
    await databases.query(databases.original, schema);
    await databases.reset();

    return databases;
  }

  /** Makes all three anew, as they were, and the other branches of base. */
  async reset(): Promise<void> {
    const { base } = this.names;

    await this.dropAll([base]);
    await this.admin(`CREATE DATABASE ${base} TEMPLATE ${this.original}`);

    for (const databases of [this, ...this.siblings]) {
      await databases.makeBranch();
    }
  }

  /** Another branch of the same base, which has to be as it was made. */
  async sibling(): Promise<MergeDatabases> {
    const { base } = this.names;
    const sibling = new MergeDatabases(this.url, `${base}_${this.siblings.length + 2}`, this.isShared, { base, original: this.original });

    for (const one of [this, ...this.siblings]) {
      sibling.siblings.push(one);
      one.siblings.push(sibling);
    }

    await sibling.makeBranch();

    return sibling;
  }

  private async makeBranch(): Promise<void> {
    const { base, branch, start } = this.names;

    await this.dropAll([branch, start]);
    const [{ database, xid }] = await this.run("base", POINT_SQL);

    await this.admin(`CREATE DATABASE ${start} TEMPLATE ${this.original}`);
    await this.admin(`CREATE DATABASE ${branch} TEMPLATE ${this.original}`);

    if (this.isShared) {
      const reason = await shareCounters(this.url, base, branch);

      if (reason !== null) {
        throw new Error(reason);
      }
    }

    await this.admin(`COMMENT ON DATABASE ${start} IS '${JSON.stringify({ startId: "s", syncPoint: `${database}/${xid}/schema` })}'`);

    await this.admin(
      `COMMENT ON DATABASE ${branch} IS '${JSON.stringify({ start: "s", startPoint: `${String(database).split("/")[0]}/${xid}` })}'`
    );
  }

  /** Puts another database in base's place, as it was when the branch began: a promote or a restore does that. */
  async replaceBase(): Promise<void> {
    const { base } = this.names;
    const next = `${base}_next`;

    await this.admin(`CREATE DATABASE ${next} TEMPLATE ${this.original}`);
    await keepCounters(this.url, base, next);
    await this.dropAll([base]);
    await this.admin(`ALTER DATABASE ${next} RENAME TO ${base}`);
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
    return this.dropAll([...[this, ...this.siblings].flatMap(({ names }) => Object.values(names)), this.original]);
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

  async request(from: MergeSide, { logs, remembered, skip, start }: MergeOptions = {}): Promise<MergeRequest> {
    return {
      base: this.names.base,
      branch: this.names.branch,
      connectionString: this.url,
      from,
      logs,
      remembered,
      skip,
      start: start ?? (await this.start()),
    };
  }

  async plan(from: MergeSide, options: MergeOptions = {}): Promise<MergePlan> {
    return withMerge(await this.request(from, options), async (merge) => (await merge.plan(options.take ?? takeNothing))[0]);
  }

  /** Plans and writes, as the command does. */
  async merge(from: MergeSide, options: MergeOptions = {}): Promise<MergePlan & { merged: boolean }> {
    const { meanwhile, isExact = meanwhile === undefined, take: side = takeNothing } = options;

    return withMerge(await this.request(from, options), async (merge) => {
      const [shown] = await merge.plan(side);

      await meanwhile?.();

      return merge.write(side, shown, isExact);
    });
  }

  /** The starts of all branches of base. */
  private starts(): { dbName: string; usedBy: string[] }[] {
    return [this, ...this.siblings].map(({ names }) => ({ dbName: names.start, usedBy: [names.branch] }));
  }

  /** The merges that can be undone, of all branches of base. */
  keptOfAll(): Promise<KeptMerge[]> {
    return keptMerges(this.url, this.starts());
  }

  /** The merges that can be undone. `users`: the databases that began with this start. */
  async kept(users = [this.names.branch]): Promise<KeptMerge[]> {
    return keptMerges(this.url, [{ dbName: this.names.start, usedBy: users }]);
  }

  /** `mergedAt`: of the merge to undo, when that is not the last one that `into` says it got. */
  async undo(into: MergeSide, mergedAt?: string): Promise<TablePlan[]> {
    const { branch, start } = this.names;
    const last = mergedAt ?? String((await this.meta(into)).mergedAt);

    return undoMerge({
      branch,
      connectionString: this.url,
      mergedAt: last,
      others: this.starts(),
      starts: [{ dbName: start, usedBy: [branch] }],
      target: this.names[into],
    });
  }
}

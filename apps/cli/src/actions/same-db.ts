/**
 * Whether a database is still the one that a question was about. A question can stay open for long, and what comes after it
 * goes by name: meanwhile another terminal can have dropped that database and made one with the same name.
 */
import { RefusalError } from "@branchkit/core/errors";
import type { PgConnector } from "@branchkit/core/pg-ports";

import type { CliContext } from "../context";

/** The id Postgres gave each database on the server: another one with the same name has another id. */
export type DbIds = ReadonlyMap<string, string>;

export async function readDbIds(connector: PgConnector): Promise<DbIds> {
  const { rows } = await connector.withClient("postgres", (client) =>
    client.query<{ id: string; name: string }>("SELECT datname AS name, oid::text AS id FROM pg_database")
  );

  return new Map(rows.map(({ id, name }) => [name, id]));
}

/** Refuses when one of `names` is another database now than in `shown`, or is there where it was not. */
export async function assertSameDbs({ ctx }: Pick<CliContext, "ctx">, names: string[], shown: DbIds): Promise<void> {
  const now = await readDbIds(ctx.connector);
  const changed = names.find((name) => now.get(name) !== shown.get(name));

  if (changed !== undefined) {
    throw new RefusalError(`${changed} was dropped or replaced meanwhile — nothing done`, { code: "CHANGED_MEANWHILE" });
  }
}

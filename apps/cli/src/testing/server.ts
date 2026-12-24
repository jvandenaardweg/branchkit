/** A Postgres of its own for a suite (testcontainers). */
import { serverIn, startPostgres } from "@branchkit/core/testing/postgres-container";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { afterAll, beforeAll } from "vitest";

export interface Server {
  sql(db: string, text: string): Promise<Record<string, unknown>[]>;
  /** As the server's superuser, or as `user`. */
  uriFor(db: string, user?: { name: string; password: string }): string;
}

/** The server, for all tests of a suite. */
export function useServer(major: number): Server {
  let container: StartedPostgreSqlContainer;
  beforeAll(async () => {
    container = await startPostgres(major);
  }, 180_000);
  afterAll(async () => {
    await container?.stop();
  });
  return {
    sql: (db, text) => serverIn(container).connector.withClient(db, async (client) => (await client.query(text)).rows),
    uriFor: (db, user) => serverIn(container, user).uriFor(db),
  };
}

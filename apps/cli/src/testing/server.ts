/**
 * A Postgres of its own for a suite: in Docker, or the one that BRANCHKIT_TEST_URL leads to, which CI has on a Mac. There the
 * databases of a suite stay.
 */
import { startPostgres } from "@branchkit/core/testing/postgres-container";
import { connectionStringForDb } from "@branchkit/node/pg-client";
import { connect } from "@branchkit/node/testing/merge-databases";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { afterAll, beforeAll } from "vitest";

export interface Server {
  sql(db: string, text: string): Promise<Record<string, unknown>[]>;
  /** As the server's superuser, or as `user`. */
  uriFor(db: string, user?: { name: string; password: string }): string;
}

/** The server, for all tests of a suite. */
export function useServer(major: number): Server {
  let container: StartedPostgreSqlContainer | undefined;
  let url = process.env.BRANCHKIT_TEST_URL ?? "";

  beforeAll(async () => {
    if (url !== "") {
      return;
    }

    container = await startPostgres(major);
    url = container.getConnectionUri();
  }, 180_000);

  afterAll(async () => {
    await container?.stop();
  });

  return {
    async sql(db, text) {
      const client = await connect(url, db);

      try {
        return (await client.query<Record<string, unknown>>(text)).rows;
      } finally {
        await client.end();
      }
    },
    uriFor(db, user) {
      const uri = new URL(connectionStringForDb(url, db));

      Object.assign(uri, user && { password: user.password, username: user.name });

      return uri.toString();
    },
  };
}

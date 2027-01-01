/** A real Postgres server for a test suite, in Docker. */
import { execFileSync } from "node:child_process";

import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Client } from "pg";
import { Wait } from "testcontainers";

import type { PgConnector, PgToolRunner, SqlClient } from "../pg-ports";
import { PLAIN_SESSION_SQL } from "../plain-session";

/** The oldest version that Branchkit works with. */
const OLDEST_MAJOR = 13;

/**
 * Settings that change what SQL means, or what the server answers. Any server or role can have them, so the runs on the oldest
 * version have all of them: a statement that counts on a default fails there.
 */
const UNUSUAL_SETTINGS = {
  DateStyle: "German",
  IntervalStyle: "sql_standard",
  array_nulls: "off",
  bytea_output: "escape",
  default_transaction_isolation: "serializable",
  extra_float_digits: "0",
  quote_all_identifiers: "on",
  standard_conforming_strings: "off",
  transform_null_equals: "on",
};

/**
 * Nothing in it has to survive a crash, so it keeps its data in memory and never waits for the disk.
 *
 * The health check of testcontainers starts a process in every server four times a second, until the server stops. This one
 * never runs. The image starts a server twice, the first time only to make the database, so the second message counts.
 */
export function startPostgres(major: number): Promise<StartedPostgreSqlContainer> {
  // From 18 on, the image has its volume one directory up.
  const volume = major >= 18 ? "/var/lib/postgresql" : "/var/lib/postgresql/data";

  const settings = Object.entries(major === OLDEST_MAJOR ? UNUSUAL_SETTINGS : {});

  return new PostgreSqlContainer(`postgres:${major}`)
    .withCommand(["postgres", "-c", "fsync=off", ...settings.flatMap(([name, value]) => ["-c", `${name}=${value}`])])
    .withTmpFs({ [volume]: "rw" })
    .withHealthCheck({ interval: 24 * 60 * 60 * 1000, test: ["CMD", "true"] })
    .withWaitStrategy(Wait.forAll([Wait.forLogMessage(/ready to accept connections/, 2), Wait.forListeningPorts()]))
    .start();
}

/** Whether a suite that needs {@link startPostgres} can run. Always in CI: skipping it there would pass without a word. */
export function hasDocker(): boolean {
  if (process.env.CI) {
    return true;
  }

  try {
    execFileSync("docker", ["info"], { stdio: "ignore", timeout: 8000 });

    return true;
  } catch {
    return false;
  }
}

/** What worktree-ops needs of the server in `container`, as its superuser or as `role`, which is none. */
export function serverIn(
  container: StartedPostgreSqlContainer,
  role?: { name: string; password: string }
): {
  connector: PgConnector;
  tools: PgToolRunner;
  uriFor(db: string): string;
} {
  const user = role?.name ?? container.getUsername();
  const pass = role?.password ?? container.getPassword();

  const uriFor = (db: string): string => {
    const url = new URL(container.getConnectionUri());

    url.pathname = `/${db}`;
    url.username = user;
    url.password = pass;

    return url.toString();
  };

  return {
    connector: {
      async withClient(database, fn) {
        const client = new Client({ connectionString: uriFor(database) });

        await client.connect();
        // As the real one does.
        await client.query(PLAIN_SESSION_SQL);

        try {
          const sql: SqlClient = { query: (text, values) => client.query(text, values) as unknown as Promise<{ rows: never[] }> };

          return await fn(sql);
        } finally {
          await client.end();
        }
      },
    },
    // pg_dump | pg_restore executed INSIDE the container (its own binaries match the
    // server), reaching Postgres over TCP with the container's credentials.
    tools: {
      async dumpRestore(fromDb, toDb, onEvent) {
        onEvent({ data: `pg_dump ${fromDb} | pg_restore ${toDb}`, type: "log" });
        const dump = `PGPASSWORD=${pass} pg_dump -h 127.0.0.1 -U ${user} -Fc -d ${fromDb}`;
        const restore = `PGPASSWORD=${pass} pg_restore -h 127.0.0.1 -U ${user} --no-owner --no-privileges -d ${toDb}`;
        const result = await container.exec(["bash", "-c", `set -o pipefail; ${dump} | ${restore}`]);

        if (result.exitCode !== 0) {
          throw new Error(`dumpRestore(${fromDb} -> ${toDb}) failed (exit ${result.exitCode}): ${result.output}`);
        }
      },
    },
    uriFor,
  };
}

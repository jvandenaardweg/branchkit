/**
 * One counter for all databases of a project. A branch is a copy, so on its own its counters would give out the same
 * numbers as those of the base and of other branches. Here a branch asks the base's counter for each number instead, over
 * a connection that Postgres makes to itself. So ids are what they would be if everybody worked in one database: 41, 42,
 * 43, whoever is first. None changes later, and none is reserved.
 *
 * It takes two triggers per counted column, in the branch only, and one function in the base. None of it is in a dump or in
 * `\d`, and no migration tool sees it.
 *
 * A row that a migration adds is the exception. The same migration runs on the base later, and has to give it the same
 * number there. So it gets the branch's own number, which is what the base gives as long as nobody added rows to that table.
 * Rows that are added here after it get the branch's own number too, until the base's counter moves.
 *
 * A statement never fails over this: when the base can't be asked, the branch's own number stays. A merge then sees that
 * the number is taken when another row has it, but not when the base gave it to a row that is gone.
 */
import { quoteIdent } from "@branchkit/core/data-diff";
import { messageOf } from "@branchkit/core/errors";
import { Client, type DatabaseError } from "pg";

import { APPLICATION_NAME, clientConfigFor } from "./pg-client";
import {
  ASKED_SQL,
  BASE_SQL,
  branchSql,
  type CounterRow,
  COUNTERS_SQL,
  FILLED_SQL,
  type Ledgers,
  LEDGERS_SQL,
  LINK_SQL,
  PASSWORD_SQL,
  QUIET_SQL,
  REMOVE_SQL,
  ROLE,
  SHARED_SQL,
} from "./shared-counters-sql";
import { queryRow } from "./snapshot-sync";

/** For a value in a connection string of libpq. */
const quoted = (value: string): string => `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;

async function withDatabases<T>(connectionString: string, names: string[], fn: (...clients: Client[]) => Promise<T>): Promise<T> {
  const clients = names.map((name) => new Client(clientConfigFor(connectionString, name)));

  for (const client of clients) {
    // The query that runs into a lost connection reports it; an idle one must not crash the process.
    client.on("error", () => {});
  }

  try {
    await Promise.all(clients.map((client) => client.connect()));
    // Not the project's own: we can be a superuser, and must not run a function or operator that somebody else put there.
    await Promise.all(clients.map((client) => client.query("SET search_path = pg_catalog, pg_temp")));

    return await fn(...clients);
  } finally {
    await Promise.all(clients.map((client) => client.end()));
  }
}

/** All of `queries` or nothing. */
async function runQuietly(client: Client, queries: string[]): Promise<void> {
  // One string of statements is one transaction.
  await client.query([QUIET_SQL, ...queries].join(";\n"));
}

const readAsked = (client: Client): Promise<{ isAsked: boolean; isCurrent: boolean }> => queryRow(client, ASKED_SQL);

/** Lets branches ask `client`'s database, a base. Writes there only when it has to: that looks as if it has newer rows than the snapshot. */
async function openBase(client: Client): Promise<void> {
  if (!(await readAsked(client)).isCurrent) {
    await runQuietly(client, BASE_SQL);
  }
}

const NOT_ALLOWED = "only a superuser can set that up";

const isSuperuser = async (client: Client): Promise<boolean> =>
  (await queryRow<{ rolsuper: boolean }>(client, "SELECT rolsuper FROM pg_roles WHERE rolname = current_user")).rolsuper;

/** How the server connects to itself, which can be another way than ours. Runs in a transaction that has {@link LINK_SQL}. */
async function findRoute(client: Client, base: string): Promise<string> {
  const { port, server, sockets } = await queryRow<{
    port: string;
    server: string;
    sockets: string;
  }>(
    client,
    `SELECT current_setting('port') AS port, current_setting('unix_socket_directories') AS sockets, system_identifier::text AS server FROM pg_control_system()`
  );

  const hosts = [...sockets.split(",").map((dir) => dir.trim()), "127.0.0.1", "::1"].filter(Boolean);
  let reason: unknown;

  for (const host of hosts) {
    const target = `host=${quoted(host)} port=${port} dbname=${quoted(base)} user=${ROLE} application_name=${APPLICATION_NAME} connect_timeout=2`;

    await client.query("SAVEPOINT route");

    try {
      await client.query(`SELECT pg_catalog.branchkit_connect('branchkit_try', $1 || ${PASSWORD_SQL})`, [target]);

      await client.query(
        `SELECT * FROM pg_catalog.branchkit_ask('branchkit_try', 'SELECT pg_catalog.branchkit_count(''here'', NULL, ${server})') AS t(n bigint)`
      );

      await client.query("SELECT pg_catalog.branchkit_disconnect('branchkit_try')");

      return target;
    } catch (error) {
      reason ??= error;
      await client.query("ROLLBACK TO route");
    }
  }

  // The first way is the likely one. Of a connection that fails, the detail says why.
  const { detail, message } = reason as DatabaseError;

  throw new Error([message, detail].filter(Boolean).join(": "));
}

/** Has the counters of `branch`, a new copy that nobody uses yet, follow those of `base`. Returns why that is not possible, and then nothing changed in it; else null. */
export async function shareCounters(connectionString: string, base: string, branch: string): Promise<string | null> {
  return withDatabases(connectionString, [base, branch], async (inBase, client) => {
    if (!(await isSuperuser(client))) {
      return NOT_ALLOWED;
    }

    const known = new Set(
      (await inBase.query<CounterRow>(COUNTERS_SQL)).rows.map(({ column, sequence, table }) => `${table} ${column} ${sequence}`)
    );

    await runQuietly(client, [REMOVE_SQL]);

    const counters = (await client.query<CounterRow>(COUNTERS_SQL)).rows.filter(({ column, sequence, table }) =>
      known.has(`${table} ${column} ${sequence}`)
    );

    if (counters.length === 0) {
      return null;
    }

    await client.query("BEGIN");

    try {
      await openBase(inBase);
      await client.query([QUIET_SQL, ...LINK_SQL].join(";\n"));
      const target = await findRoute(client, base);
      const ledgers = await queryRow<Ledgers>(client, LEDGERS_SQL);

      await client.query(branchSql(target, ledgers, counters).join(";\n"));
      await client.query("COMMIT");

      return null;
    } catch (error) {
      await client.query("ROLLBACK");

      return messageOf(error);
    }
  });
}

/**
 * Per column with a shared counter, as `"schema"."table"."column"`: the last number from before `client`'s database, a branch, began.
 * Past it no two databases give out the same.
 */
export async function readShared(client: Client): Promise<Map<string, string>> {
  const { rows } = await client.query<{ path: string[]; start: string }>(SHARED_SQL);

  return new Map(rows.map(({ path, start }) => [path.map(quoteIdent).join("."), start]));
}

/** Whether new rows in `database` get their ids from the base's counters; null when it has no counters. Asks the base, so it is what an app would find now. */
export async function isSharing(connectionString: string, database: string): Promise<boolean | null> {
  return withDatabases(connectionString, [database], async (client) => {
    if ((await readShared(client)).size === 0) {
      return (await client.query(COUNTERS_SQL)).rowCount === 0 ? null : false;
    }

    const { isAnswered } = await queryRow<{ isAnswered: boolean }>(
      client,
      `SELECT pg_catalog.branchkit_base('here', NULL, system_identifier) IS NOT NULL AS "isAnswered" FROM pg_control_system()`
    );

    return isAnswered;
  });
}

/** For a new base: moves its counters on to where those of the base it replaces are, as branches have numbers that one gave out, and lets them ask it. Returns why that is not possible, else null. */
export async function keepCounters(connectionString: string, from: string, to: string): Promise<string | null> {
  return withDatabases(connectionString, [from, to], async (old, next) => {
    if (!(await readAsked(old)).isAsked) {
      return null;
    }

    if (!(await isSuperuser(next))) {
      return NOT_ALLOWED;
    }

    await openBase(next);
    const { rows } = await old.query<CounterRow>(FILLED_SQL);

    await next.query("SELECT pg_catalog.branchkit_count('past', ARRAY[s], n) FROM unnest($1::text[], $2::bigint[]) AS u(s, n)", [
      rows.map(({ sequence }) => sequence),
      rows.map(({ last }) => last),
    ]);

    return null;
  });
}

/** Whether branches could ask `base` for their ids. */
export const isAskedBase = (connectionString: string, base: string): Promise<boolean> =>
  withDatabases(connectionString, [base], async (client) => (await readAsked(client)).isAsked);

/** A database on the server, other than `base`, that branches ask for ids; also one that does not let us look. Null without any. */
async function otherAskedBase(connectionString: string, client: Client, base: string): Promise<string | null> {
  const { rows } = await client.query<{ name: string }>(
    "SELECT datname AS name FROM pg_database WHERE datallowconn AND datname <> $1 ORDER BY datname",
    [base]
  );

  for (const { name } of rows) {
    if (await isAskedBase(connectionString, name).catch(() => true)) {
      return name;
    }
  }

  return null;
}

/**
 * Take out of `base` what {@link shareCounters} added there, once no branch asks it any more, and the role that they did that with
 * unless another project on the server needs that: together or not at all, so that a second try finds what is left. `left`: what
 * stays and why.
 */
export function removeCounters(connectionString: string, base: string): Promise<{ isRemoved: boolean; left: string | null }> {
  return withDatabases(connectionString, [base], async (client) => {
    if (!(await isSuperuser(client))) {
      return {
        isRemoved: false,
        left: `the function pg_catalog.branchkit_count in ${base} and the role ${ROLE}: only a superuser can remove those`,
      };
    }

    const other = await otherAskedBase(connectionString, client, base);

    await runQuietly(client, [REMOVE_SQL, ...(other === null ? [`DROP ROLE IF EXISTS ${ROLE}`] : [])]);

    return { isRemoved: true, left: other === null ? null : `the role ${ROLE} on the server: ${other} can still need it` };
  });
}

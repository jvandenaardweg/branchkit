/**
 * Brings the data a branch began with along with the migrations that were run since. Only then can a row
 * of it be compared with one of today, and does a migration not look like a change that somebody made.
 */
import type { MigrationAdapter } from "@branchkit/core/adapters/adapter";
import { quoteIdent } from "@branchkit/core/data-diff";
import { CodedError, RefusalError } from "@branchkit/core/errors";
import { runMigrateCommand } from "@branchkit/core/migration-runner";
import { splitSqlStatements } from "@branchkit/core/migration-sql";
import type { OnEvent, PgConnector } from "@branchkit/core/pg-ports";
import { missingFrom } from "@branchkit/core/worktree-migrations";
import { type MergeStart, step } from "@branchkit/core/worktree-ops";
import type { Client } from "pg";

import { connectionStringForDb } from "../pg-client";
import { copyRows, groupSql, inGroups, queryRow, writeSequences } from "../snapshot-sync";
import { type CatalogOptions, readCatalog, STATE_SCHEMA as S, type Table, UNDO_SCHEMA } from "./catalog";
import { createRows, keyColumns } from "./changes";
import { type BeforeRows, FEW_ROWS, followNumbers, keepOldRows, noteRows, readBeforeRows, sortOutRows } from "./migrated-rows";
import { columnList, queryRows, sameKey, sameValue, withClients } from "./session";
import { CREATE_STATE_SQL, readAddedColumns, readOwnColumns, writePoints } from "./state";
import { keepQuiet } from "./write";

interface StartMigrations {
  adapter: MigrationAdapter;
  connectionString: string;
  connector: PgConnector;
  /** The checkouts to look for migrations in; the first one is also where the project's own command is run. */
  dirs: string[];
  logs?: CatalogOptions["logs"];
  onEvent: OnEvent;
}

/** Runs `fn` on a new connection, with the settings that an app has: a migration means `public` when it says no schema. */
function withApp<T>(connectionString: string, database: string, fn: (client: Client) => Promise<T>): Promise<T> {
  return withClients(connectionString, [database], async (client) => {
    await client.query("RESET ALL");

    return fn(client);
  });
}

/** A column by numbers, which stay the same when it or its table gets another name. */
interface ColumnId {
  number: number;
  table: string;
}

const COLUMNS_SQL = `SELECT a.attrelid::text AS table, a.attnum AS number FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
  WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''`;

/** What a migration can change, and has to be known of later. */
interface Before extends BeforeRows {
  columns: ColumnId[];
}

const readBefore = async (client: Client): Promise<Before> => ({
  columns: await queryRows<ColumnId>(client, COLUMNS_SQL),
  ...(await readBeforeRows(client)),
});

/** Notes the rows that were added since `before`, by one migration or by `several`, and the columns that its tables got. */
async function noteMigrated(client: Client, before: Before, several: boolean): Promise<void> {
  await noteRows(client, before, several);
  const { columns } = before;
  const tables = new Set(columns.map(({ table }) => table));
  const known = new Set(columns.map(({ number, table }) => `${table}/${number}`));

  for (const { number, table } of await queryRows<ColumnId>(client, COLUMNS_SQL)) {
    if (tables.has(table) && !known.has(`${table}/${number}`)) {
      await client.query(`INSERT INTO ${S}.added_columns VALUES ($1, $2)`, [table, number]);
    }
  }
}

/** Notes what the tool's own command did. That can be a part of it: some migrations are there when it stops at a later one. */
async function noteCommand(client: Client, before: Before, several: boolean): Promise<void> {
  await client.query("BEGIN");
  await noteMigrated(client, before, several);
  await client.query(`TRUNCATE ${S}.halfway`);
  await client.query("COMMIT");
}

/** SQLSTATEs of what can't be in a transaction: a VACUUM, or a COMMIT inside a DO. */
const NEEDS_NO_TRANSACTION = new Set(["25001", "2D000"]);

/** Runs one migration, and notes that in the same transaction where that is possible. */
async function runMigration(client: Client, { schema }: MigrationAdapter, name: string, sql: string): Promise<void> {
  if (schema !== undefined) {
    await client.query("SELECT set_config('search_path', $1, false)", [quoteIdent(schema)]);
  }

  const before = await readBefore(client);
  // Without CONCURRENTLY, which can't be in a transaction: nobody else uses this copy.
  const script = sql.replace(/\bINDEX\s+CONCURRENTLY\b/gi, "INDEX");
  const hasOwnTransactions = splitSqlStatements(script).some((statement) => /^(BEGIN|START\s+TRANSACTION|COMMIT|END)\b/i.test(statement));
  let isOpen = !hasOwnTransactions;

  try {
    await client.query(isOpen ? `BEGIN;\n${script}` : script);
  } catch (error) {
    if (hasOwnTransactions) {
      throw error;
    }

    await client.query("ROLLBACK");
    await writeSequences(client, before.sequences);

    if (!NEEDS_NO_TRANSACTION.has(String((error as { code?: unknown }).code))) {
      throw error;
    }

    await client.query(script);
    isOpen = false;
  }

  if (!isOpen) {
    await client.query("BEGIN");
  }

  await client.query("RESET ROLE");
  await noteMigrated(client, before, false);
  await client.query(`INSERT INTO ${S}.migrations VALUES ($1)`, [name]);
  await client.query("COMMIT");
}

/** The SQL of `migrations`, in their order; null when the tool has none, and its own command must run them. */
async function readScripts({ adapter, dirs }: StartMigrations, migrations: string[]): Promise<{ name: string; sql: string }[] | null> {
  if (adapter.migrationsDir(dirs[0]) === null) {
    return null;
  }

  const scripts: { name: string; sql: string }[] = [];

  for (const name of migrations) {
    let sql: string | null = null;

    for (const dir of dirs) {
      sql ??= await adapter.readMigrationSql(dir, name);
    }

    if (sql === null) {
      throw new RefusalError(
        `the migration ${name} was run since the branch began, but its SQL is not in ${dirs.join(" or ")}. A merge needs it`,
        { code: "MIGRATIONS_UNREADABLE" }
      );
    }

    scripts.push({ name, sql });
  }

  return scripts;
}

/** Runs on the start what was run on both `databases` since the branch began, and returns the start as it is then. */
export async function migrateStart(
  migrations: StartMigrations,
  start: MergeStart,
  databases: { base: string; branch: string }
): Promise<MergeStart> {
  const { adapter, connectionString, connector, dirs, logs, onEvent } = migrations;

  const listApplied = async (database: string): Promise<string[]> => {
    const applied = await adapter.listAppliedMigrations(connector, database, dirs);

    if (applied === null) {
      throw new CodedError(`could not read which migrations were run on ${database}`, { code: "MIGRATIONS_UNREADABLE" });
    }

    return applied;
  };

  const applied = adapter.guardsPromote ? await listApplied(databases.branch) : [];
  const listMissing = async (): Promise<string[]> => missingFrom(await listApplied(start.dbName), applied);

  const migrated = await withApp(connectionString, start.dbName, async (client) => {
    // Not something for an event trigger of the project to see. The migrations are.
    await client.query(`SET session_replication_role = replica; ${CREATE_STATE_SQL} RESET session_replication_role`);

    if (applied.length === 0) {
      return start;
    }

    const [halfway] = await queryRows<{ before: Before }>(client, `SELECT before FROM ${S}.halfway`);

    if (halfway) {
      await noteCommand(client, halfway.before, true);
    }

    const known = await queryRows<{ name: string }>(client, `SELECT name FROM ${S}.migrations`);

    // An upgrade of the tool can have given one another name since. Each counts once: a later one can have the same words in its name.
    const missing = (await listMissing()).filter((name) => {
      const at = known.findIndex((before) => before.name === name || adapter.isRenamed?.(before.name, name));

      return at === -1 || known.splice(at, 1).length === 0;
    });

    if (missing.length === 0) {
      return start;
    }

    return step({ onEvent }, "migrate-start", `run ${missing.join(", ")} on the data the branch began with`, async () => {
      const scripts = await readScripts(migrations, missing);

      if (scripts === null) {
        const ahead = missingFrom(applied, await adapter.listOnDiskMigrations(dirs[0]));

        if (ahead.length > 0) {
          throw new RefusalError(
            `${databases.branch} lacks ${ahead.join(", ")}, which is in ${dirs[0]}, so \`${adapter.migrateCommand}\` would do more to the data the branch began with than was done to ${databases.branch}. Run \`branchkit run -- ${adapter.migrateCommand}\` in its checkout first`,
            { code: "MIGRATIONS_PENDING" }
          );
        }
      }

      await withClients(connectionString, [start.dbName, databases.base, databases.branch], (inStart, ...others) =>
        followNumbers(inStart, others)
      );

      // Its rows are of before this migration.
      await client.query(`DROP SCHEMA IF EXISTS ${UNDO_SCHEMA} CASCADE`);
      // A migration can give old rows other values than it gave them there, so from now on only comparing all rows tells what changed.
      await writePoints(client, { branch: databases.branch, start: start.dbName }, { base: null, branch: null });
      await keepOldRows(client);

      try {
        if (scripts !== null) {
          for (const { name, sql } of scripts) {
            // Each on its own connection: what one sets there is not for the next.
            await withApp(connectionString, start.dbName, (own) => runMigration(own, adapter, name, sql));
          }

          return { dbName: start.dbName };
        }

        const before = await readBefore(client);

        await client.query(`INSERT INTO ${S}.halfway VALUES ($1)`, [JSON.stringify(before)]);

        await runMigrateCommand({
          command: adapter.migrateCommand as string,
          connectionString: connectionStringForDb(connectionString, start.dbName),
          cwd: dirs[0],
          onEvent,
        });

        await noteCommand(client, before, missing.length > 1);
      } catch (error) {
        throw new RefusalError(
          `the migrations since the branch began can't be run on the data it began with (${(error as Error).message}), and a merge needs that. A promote works without`,
          { cause: error, code: "MIGRATIONS_FAILED" }
        );
      }

      const left = await listMissing();

      if (left.length > 0) {
        throw new RefusalError(
          `${adapter.migrateCommand} did not run ${left.join(", ")} on the data the branch began with, and a merge needs that`,
          { code: "MIGRATIONS_FAILED" }
        );
      }

      return { dbName: start.dbName };
    });
  });

  await withClients(connectionString, [start.dbName, databases.base, databases.branch], async (inStart, inBase, inBranch) => {
    await keepQuiet(inStart);
    await findOwnColumns(inStart, inBase, inBranch);
    await sortOutRows(inStart, inBase, inBranch, { logs, own: await readOwnColumns(inStart) });
  });

  return migrated;
}

/** Enough groups of a hundred rows to tell, out of a big table. */
const SAMPLE = Array.from({ length: 100 }, (_, group) => String(group));

/**
 * A migration can fill a new column with something else every time it runs: a random id, the time. When most of its values
 * differ between all three databases, they say nothing about who changed what, so they are left out of the comparison.
 */
async function findOwnColumns(inStart: Client, inBase: Client, inBranch: Client): Promise<void> {
  const added = (await readAddedColumns(inStart)).filter(({ own }) => own === null);

  if (added.length === 0) {
    return;
  }

  const [{ tables }, ...others] = [await readCatalog(inStart), await readCatalog(inBase), await readCatalog(inBranch)];

  for (const { column, number, table: name, tableId } of added) {
    const table = tables.get(name);

    if (table === undefined || !others.every((other) => other.tables.get(name)?.types.has(column))) {
      continue; // Somebody changed the tables by hand, and can change them back. Until then a merge is refused.
    }

    const own = table.key.length > 0 && !keyColumns(table).includes(column) && (await isOwn(table, column));

    await inStart.query(`UPDATE ${S}.added_columns SET own = $1 WHERE table_id = $2 AND number = $3`, [own, tableId, number]);
  }

  async function isOwn(table: Table, column: string): Promise<boolean> {
    const { rows } = await queryRow<{ rows: number }>(inStart, `SELECT count(*)::float8 AS rows FROM ${table.from}`);
    const isSampled = inGroups(groupSql(keyColumns(table), rows), SAMPLE);
    const read = { ...table, columns: [...keyColumns(table), column], generated: [] };
    const copies = ["pg_temp.in_base", "pg_temp.in_branch"];

    await createRows(inStart, read, copies);

    for (const [copy, database] of [
      [copies[0], inBase],
      [copies[1], inBranch],
    ] as const) {
      await copyRows(database, `SELECT ${columnList(read.columns)} FROM ${table.from} t WHERE ${isSampled}`, inStart, copy);
    }

    const differ = (one: string, other: string): string =>
      `count(*) FILTER (WHERE NOT (${sameValue(`${one}.${column}`, `${other}.${column}`)}))::float8`;

    // Without the rows that the migration left empty: what is in those now, people put there.
    const counts = await queryRow<{ base: number; both: number; branch: number; rows: number }>(
      inStart,
      `SELECT count(*)::float8 AS rows, ${differ("t", "a")} AS base, ${differ("t", "b")} AS branch, ${differ("a", "b")} AS both
          FROM ${table.from} t JOIN ${copies[0]} a ON ${sameKey("a", "t", table.key)} JOIN ${copies[1]} b ON ${sameKey("b", "t", table.key)}
          WHERE t.${column} IS NOT NULL`
    );

    await inStart.query(`DROP TABLE ${copies.join(", ")}`);

    return counts.rows >= FEW_ROWS && [counts.base, counts.branch, counts.both].every((different) => different * 2 > counts.rows);
  }
}

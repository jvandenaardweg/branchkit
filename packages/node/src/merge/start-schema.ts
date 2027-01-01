/**
 * Brings the data a branch began with along with the migrations that were run since. Only then can a row
 * of it be compared with one of today, and does a migration not look like a change that somebody made.
 */
import { join, posix } from "node:path";

import { byAge, type LocatedMigration, type MigrationAdapter, timeInName } from "@branchkit/core/adapters/adapter";
import { quoteIdent } from "@branchkit/core/data-diff";
import { CodedError, isRefusalError, RefusalError } from "@branchkit/core/errors";
import { runMigrateCommand } from "@branchkit/core/migration-runner";
import { splitSqlStatements } from "@branchkit/core/migration-sql";
import type { OnEvent, PgConnector } from "@branchkit/core/pg-ports";
import { missingFrom } from "@branchkit/core/worktree-migrations";
import { type MergeStart, step } from "@branchkit/core/worktree-ops";
import type { Client } from "pg";

import { commandDir, pipenvDir } from "../package-dir";
import { connectionStringForDb } from "../pg-client";
import { copyRows, groupSql, inGroups, queryRow, writeSequences } from "../snapshot-sync";
import { type CatalogOptions, readCatalog, STATE_SCHEMA as S, type Table, UNDO_SCHEMA } from "./catalog";
import { createRows, keyColumns } from "./changes";
import { type BeforeRows, FEW_ROWS, followNumbers, keepOldRows, noteRows, readBeforeRows, sortOutRows } from "./migrated-rows";
import { withPipenvFile } from "./pipenv";
import { columnList, queryRows, sameKey, sameValue, withClients } from "./session";
import { CREATE_STATE_SQL, readAddedColumns, readOwnColumns, writePoints } from "./state";
import { keepQuiet } from "./write";

/** What a migration tool ran on the databases of a project, by one of the tables in which it notes that. */
export interface MigrationHistory {
  adapter: MigrationAdapter;
  /** Whether the tool's own command does nothing good without being told which config to take. */
  needsConfig?: boolean;
  /** Its name. Not known, and not needed, when there is one history. */
  table?: string;
}

interface StartMigrations {
  /** The folder that the project is checked with. It was the only one of which something ran on the start before there could be several. */
  checkedFolder?: string | null;
  connectionString: string;
  connector: PgConnector;
  /** The checkouts to look for migrations in. A tool's own command runs in the first one, in the package with its config. */
  dirs: string[];
  /** The variables that lead a command in the folder `cwd`, which is in the first of `dirs`, to a database. */
  envOf?(database: string, cwd: string): Promise<Record<string, string>>;
  /** None in a project without migrations. */
  histories: MigrationHistory[];
  logs?: CatalogOptions["logs"];
  onEvent: OnEvent;
  /** Whether the project has more than one folder with migrations. */
  severalFolders?: boolean;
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

/** A migration that a tool ran on the branch since that began, and not on the start. */
interface Missing extends Omit<LocatedMigration, "folder"> {
  /** Whether it is of the folder that the project is checked with. */
  isChecked: boolean;
  /** All that the tool ran on the branch. */
  applied: string[];
  history: MigrationHistory;
  name: string;
}

/** A migration that was run on the start before. Only its name is known when the project had a single folder then. */
interface Note {
  madeAt?: string;
  name: string;
  table?: string;
}

const noteOf = ({ history: { table }, madeAt, name }: Missing): string =>
  table === undefined ? name : JSON.stringify([table, name, madeAt]);

function readNote(note: string): Note {
  const [table, name = note, madeAt]: string[] = note.startsWith("[") ? JSON.parse(note) : [];

  return { madeAt, name, table };
}

/** Runs one migration, and notes that in the same transaction where that is possible. */
async function runMigration(client: Client, migration: Missing): Promise<void> {
  const { schema } = migration.history.adapter;

  if (schema !== undefined) {
    // As the tool itself does.
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${quoteIdent(schema)}`);
    await client.query("SELECT set_config('search_path', $1, false)", [quoteIdent(schema)]);
  }

  const before = await readBefore(client);
  // Without CONCURRENTLY, which can't be in a transaction: nobody else uses this copy.
  const script = String(migration.sql).replace(/\bINDEX\s+CONCURRENTLY\b/gi, "INDEX");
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
  await client.query(`INSERT INTO ${S}.migrations VALUES ($1)`, [noteOf(migration)]);
  await client.query("COMMIT");
}

/**
 * `missing` without what was run on the start before. Each of the `notes` of that counts once: a later migration can have the same words in
 * its name.
 */
function withoutKnown(missing: Missing[], notes: Note[]): Missing[] {
  const tables = new Set(missing.map(({ history }) => history.table));
  const left = [...notes];
  const isOf = (note: Note, { history }: Missing): boolean => note.table === history.table;
  // One from before the project had several folders, or before the table got another name.
  const canBeOf = (note: Note, one: Missing): boolean => isOf(note, one) || note.table === undefined || !tables.has(note.table);
  // The folder before a name comes and goes with what other folders have.
  const isSame = (note: Note, { name }: Missing): boolean => posix.basename(note.name) === posix.basename(name);

  const isRenamed = (note: Note, { history, name }: Missing): boolean =>
    Boolean(history.adapter.isRenamed?.(posix.basename(note.name), posix.basename(name)));

  /** From before the project had several folders, and of the one that it had. */
  const isOfChecked = (note: Note, { isChecked }: Missing): boolean => note.table === undefined && isChecked;

  // The surest first.
  const ways = [
    (note: Note, one: Missing) => isOf(note, one) && note.name === one.name,
    (note: Note, one: Missing) => isOf(note, one) && isSame(note, one),
    (note: Note, one: Missing) => isOfChecked(note, one) && (isSame(note, one) || isRenamed(note, one)),
    (note: Note, one: Missing) => canBeOf(note, one) && isSame(note, one),
    (note: Note, one: Missing) => canBeOf(note, one) && isRenamed(note, one),
  ];

  return ways.reduce(
    (unknown, isIt) =>
      unknown.filter((one) => {
        const at = left.findIndex((note) => (note.madeAt ?? one.madeAt) === one.madeAt && isIt(note, one));

        return at === -1 || left.splice(at, 1).length === 0;
      }),
    missing
  );
}

/** Where the own command of a tool without SQL files runs in the checkout `dir`. */
const cwdOf = ({ commandTool, migrationsRelativePath }: MigrationAdapter, dir: string): string =>
  join(dir, commandDir(dir, migrationsRelativePath as string, commandTool).dir);

/** Refuses when the checkout has a migration that the branch's database lacks: the tool's own command would run that on the start too. */
async function assertNoneAhead({ applied, history: { adapter } }: Missing, dir: string, branch: string): Promise<void> {
  const ahead = missingFrom(applied, await adapter.listOnDiskMigrations(dir));

  if (ahead.length === 0) {
    return;
  }

  const cwd = cwdOf(adapter, dir);

  throw new RefusalError(
    `${branch} lacks ${ahead.join(", ")}, which is in ${dir}, so \`${adapter.migrateCommand}\` would do more to the data the branch began with than was done to ${branch}. Run \`branchkit run -- ${adapter.migrateCommand}\` in ${cwd === dir ? "its checkout" : cwd} first`,
    { code: "MIGRATIONS_PENDING" }
  );
}

/** Runs on the start what was run on both `databases` since the branch began, and returns the start as it is then. */
export async function migrateStart(
  migrations: StartMigrations,
  start: MergeStart,
  databases: { base: string; branch: string }
): Promise<MergeStart> {
  const { checkedFolder, connectionString, connector, dirs, envOf, histories, logs, onEvent, severalFolders } = migrations;

  /** What is left when a migration can't be run on the start. */
  const otherWay = severalFolders ? ". `branchkit diff` shows the rows, to bring them over by hand" : ". A promote works without";

  const listApplied = async (adapter: MigrationAdapter, database: string): Promise<string[]> => {
    const applied = await adapter.listAppliedMigrations(connector, database, dirs);

    if (applied === null) {
      throw new CodedError(`could not read which migrations were run on ${database}`, { code: "MIGRATIONS_UNREADABLE" });
    }

    return applied;
  };

  const onBranch = await Promise.all(
    histories.map(async (history) => ({ applied: await listApplied(history.adapter, databases.branch), history }))
  );

  /** What is missing on the start, without what was run on it before. The oldest first, as one can build on one of another folder. */
  const findMissing = async (client: Client): Promise<Missing[]> => {
    const notes = await queryRows<{ name: string }>(client, `SELECT name FROM ${S}.migrations`);

    const missing = onBranch.map(async ({ applied, history }) => {
      const { adapter } = history;
      const before = await listApplied(adapter, start.dbName);
      // The baseline of a tool that is new since the branch began says what was there already.
      const marked = applied.length > 0 && before.length === 0 ? await adapter.listMarkedMigrations?.(connector, databases.branch) : [];

      return Promise.all(
        missingFrom([...before, ...(marked ?? [])], applied).map(async (name) => {
          const { folder, madeAt = timeInName(name), sql = null } = (await adapter.locate?.(dirs, name)) ?? {};

          return { applied, history, isChecked: folder === checkedFolder, madeAt, name, sql };
        })
      );
    });

    return withoutKnown(
      byAge(await Promise.all(missing)),
      notes.map(({ name }) => readNote(name))
    );
  };

  /** Runs the tool's own command on the start. */
  const runCommand = async (client: Client, { applied, history: { adapter } }: Missing, several: boolean): Promise<void> => {
    const before = await readBefore(client);
    const ranBefore = await listApplied(adapter, start.dbName);

    await client.query(`INSERT INTO ${S}.halfway VALUES ($1)`, [JSON.stringify(before)]);

    const cwd = cwdOf(adapter, dirs[0]);

    const command = adapter.migrateCommand as string;
    const url = connectionStringForDb(connectionString, start.dbName);
    const given = { DATABASE_URL: url, ...(await envOf?.(start.dbName, cwd)) };

    await withPipenvFile(command, pipenvDir(dirs[0], cwd), given, (env) =>
      runMigrateCommand({ command, connectionString: url, cwd, env, onEvent })
    );

    await noteCommand(client, before, several);
    const ran = await listApplied(adapter, start.dbName);
    const left = missingFrom(ran, applied);
    // Such as those of a package that is newer in this checkout than what ran on the branch.
    const more = missingFrom([...applied, ...ranBefore], ran);

    if (left.length > 0) {
      throw new RefusalError(
        `${adapter.migrateCommand} did not run ${left.join(", ")} on the data the branch began with, and a merge needs that`,
        {
          code: "MIGRATIONS_FAILED",
        }
      );
    }

    if (more.length > 0) {
      throw new RefusalError(
        `${adapter.migrateCommand} also ran ${more.join(", ")} on the data the branch began with, which ${databases.branch} lacks. Run it there first, and on ${databases.base}`,
        { code: "MIGRATIONS_FAILED" }
      );
    }
  };

  const migrated = await withApp(connectionString, start.dbName, async (client) => {
    // Not something for an event trigger of the project to see. The migrations are.
    await client.query(`SET session_replication_role = replica; ${CREATE_STATE_SQL} RESET session_replication_role`);

    if (onBranch.every(({ applied }) => applied.length === 0)) {
      return start;
    }

    const [halfway] = await queryRows<{ before: Before }>(client, `SELECT before FROM ${S}.halfway`);

    if (halfway) {
      await noteCommand(client, halfway.before, true);
    }

    const missing = await findMissing(client);

    if (missing.length === 0) {
      return start;
    }

    const hasSql = ({ history }: Missing): boolean => history.adapter.migrationsDir(dirs[0]) !== null;
    const ofTool = ({ history }: Missing): Missing[] => missing.filter((one) => one.history === history);
    // The own command of a tool without SQL files runs all that it lacks at once.
    const tasks = missing.filter((one) => hasSql(one) || one === ofTool(one)[0]);
    const names = missing.map(({ name }) => name).join(", ");

    for (const task of tasks) {
      const { adapter, needsConfig } = task.history;

      if (needsConfig) {
        throw new RefusalError(
          `${task.name} was run since the branch began, and a merge can't run it on the data it began with: \`${adapter.migrateCommand}\` can take another one of the configs in ${cwdOf(adapter, dirs[0])}${otherWay}`,
          { code: "MIGRATIONS_FAILED" }
        );
      }

      if (!hasSql(task)) {
        await assertNoneAhead(task, dirs[0], databases.branch);
      } else if (task.sql === null) {
        throw new RefusalError(
          `the migration ${task.name} was run since the branch began, but its SQL is not in ${dirs.join(" or ")}. A merge needs it`,
          { code: "MIGRATIONS_UNREADABLE" }
        );
      }
    }

    return step({ onEvent }, "migrate-start", `run ${names} on the data the branch began with`, async () => {
      await withClients(connectionString, [start.dbName, databases.base, databases.branch], (inStart, ...others) =>
        followNumbers(inStart, others)
      );

      // Its rows are of before this migration.
      await client.query(`DROP SCHEMA IF EXISTS ${UNDO_SCHEMA} CASCADE`);
      // A migration can give old rows other values than it gave them there, so from now on only comparing all rows tells what changed.
      await writePoints(client, { branch: databases.branch, start: start.dbName }, { base: null, branch: null });
      await keepOldRows(client);

      try {
        for (const task of tasks) {
          // Each script on its own connection: what one sets there is not for the next.
          await (hasSql(task)
            ? withApp(connectionString, start.dbName, (own) => runMigration(own, task))
            : runCommand(client, task, ofTool(task).length > 1));
        }
      } catch (error) {
        if (isRefusalError(error)) {
          throw error;
        }

        throw new RefusalError(
          `the migrations since the branch began can't be run on the data it began with (${(error as Error).message}), and a merge needs that${otherWay}`,
          { cause: error, code: "MIGRATIONS_FAILED" }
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

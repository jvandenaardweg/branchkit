/**
 * One counter for all databases of a project. A branch is a copy, so on its own its counters would give out the same
 * numbers as those of the base and of other branches. Here a branch asks the base's counter for each number instead, over
 * a connection that Postgres makes to itself. So ids are what they would be if everybody worked in one database: 41, 42,
 * 43, whoever is first. None changes later, none is reserved, and the base itself is not touched.
 *
 * It takes two triggers per counted column, in the branch only. They are marked as Postgres' own, and their functions are
 * in pg_catalog, so neither is in a schema dump or in `\d`, and no migration tool sees them.
 *
 * A row that a migration adds is the exception. The same migration runs on the base later, and has to give it the same
 * number there. So it gets the branch's own number, which is what the base gives as long as nobody added rows to that table.
 * Rows that are added here after it get the branch's own number too, until the base's counter moves.
 *
 * A statement never fails over this: when the base can't be asked, the branch's own number stays. A merge then sees that
 * the number is taken, if it is, as it does without all this.
 */
import { messageOf } from "@branchkit/core/errors";
import { Client } from "pg";

import { pgConnectionParams } from "./pg-connection-url";
import { clientConfigFor } from "./pg-client";

/** What the functions and triggers are called. A trigger fires in the order of its name, and this has to be the first. */
const TRIGGER = " branchkit";
const PREFIX = "branchkit_";

interface CounterRow {
  attnum: number;
  column: string;
  /** What the sequence starts with, minus one step. */
  before: string;
  down: boolean;
  last: string | null;
  sequence: string;
  sequenceId: string;
  table: string;
  tableId: string;
}

// The columns that a sequence fills, by their default or as their identity. A partition gets its trigger from its parent.
const COUNTERS_SQL = `SELECT DISTINCT ON (c.oid, a.attnum) a.attnum, a.attname AS column, c.oid::text AS "tableId", format('%I.%I', n.nspname, c.relname) AS table,
    s.oid::text AS "sequenceId", format('%I.%I', sn.nspname, s.relname) AS sequence, q.seqincrement < 0 AS down,
    (q.seqstart - q.seqincrement)::text AS before, pg_sequence_last_value(s.oid)::text AS last
  FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_attrdef f ON f.adrelid = a.attrelid AND f.adnum = a.attnum
  JOIN pg_depend d ON (d.classid = 'pg_attrdef'::regclass AND d.objid = f.oid AND d.refclassid = 'pg_class'::regclass)
    OR (d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass AND d.refobjid = a.attrelid AND d.refobjsubid = a.attnum AND d.deptype = 'i')
  JOIN pg_sequence q ON q.seqrelid = CASE WHEN d.classid = 'pg_attrdef'::regclass THEN d.refobjid ELSE d.objid END
  JOIN pg_class s ON s.oid = q.seqrelid JOIN pg_namespace sn ON sn.oid = s.relnamespace
  WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition AND NOT a.attisdropped AND n.nspname !~ '^(pg_|information_schema$)' AND c.relname <> '__drizzle_migrations'
    AND a.atttypid IN ('int2'::regtype, 'int4'::regtype, 'int8'::regtype)
    AND NOT EXISTS (SELECT FROM pg_partitioned_table p WHERE p.partrelid = c.oid AND (a.attnum = ANY (p.partattrs::int2[]) OR 0 = ANY (p.partattrs::int2[])))
  ORDER BY c.oid, a.attnum`;

const literal = (value: string): string => `'${value.replaceAll("'", "''")}'`;
const ident = (name: string): string => `"${name.replaceAll('"', '""')}"`;
/** For a value in a connection string of libpq. */
const quoted = (value: string): string => `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;

/** Removes what {@link shareCounters} made. */
const REMOVE_SQL = `DO $$ DECLARE t record; f record; BEGIN
  UPDATE pg_trigger SET tgisinternal = false WHERE tgname LIKE '${TRIGGER} %' AND tgparentid = 0;
  FOR t IN SELECT tgname, tgrelid::regclass AS rel FROM pg_trigger WHERE tgname LIKE '${TRIGGER} %' AND tgparentid = 0 LOOP
    EXECUTE format('DROP TRIGGER %I ON %s', t.tgname, t.rel);
  END LOOP;
  DELETE FROM pg_depend WHERE classid = 'pg_event_trigger'::regclass AND deptype = 'e' AND objid IN (SELECT oid FROM pg_event_trigger WHERE evtname = '${PREFIX}ddl');
  DROP EVENT TRIGGER IF EXISTS ${PREFIX}ddl;
  SET LOCAL allow_system_table_mods = on;
  DROP TABLE IF EXISTS pg_catalog.${PREFIX}link;
  DELETE FROM pg_init_privs WHERE classoid = 'pg_proc'::regclass AND objoid IN (SELECT oid FROM pg_proc WHERE proname LIKE '${PREFIX.replaceAll("_", "\\_")}%');
  FOR f IN SELECT oid::regprocedure AS name FROM pg_proc WHERE proname LIKE '${PREFIX.replaceAll("_", "\\_")}%' AND pronamespace = 'pg_catalog'::regnamespace LOOP
    EXECUTE format('DROP FUNCTION %s', f.name);
  END LOOP;
END $$`;

/**
 * Only a superuser can call the functions. The triggers do so with their owner's rights, and another role could else use the
 * connection that they leave open. It is noted as how the functions came, or a schema dump would have it.
 */
const OWN_RIGHTS_SQL = `DO $$ DECLARE f record; BEGIN
  FOR f IN SELECT oid, oid::regprocedure AS name FROM pg_proc WHERE proname LIKE '${PREFIX.replaceAll("_", "\\_")}%' AND pronamespace = 'pg_catalog'::regnamespace LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.name);
    DELETE FROM pg_init_privs WHERE classoid = 'pg_proc'::regclass AND objoid = f.oid;
    INSERT INTO pg_init_privs SELECT f.oid, 'pg_proc'::regclass, 0, 'e', proacl FROM pg_proc WHERE oid = f.oid;
  END LOOP;
END $$`;

/** The functions of dblink, without the extension: that would be in a schema dump. */
const LINK_SQL = [
  ["connect(text, text) RETURNS text", "dblink_connect"],
  ["ask(text, text) RETURNS SETOF record", "dblink_record"],
  ["disconnect(text) RETURNS text", "dblink_disconnect"],
].map(([signature, symbol]) => `CREATE FUNCTION pg_catalog.${PREFIX}${signature} LANGUAGE c STRICT AS '$libdir/dblink', '${symbol}'`);

/**
 * Whether the statement is one of a migration. Prisma notes that it starts one. Drizzle runs them in the transaction that
 * follows on `CREATE TABLE IF NOT EXISTS` for its own table, which only an event trigger sees.
 */
const migratingSql = (ledgers: string[]): string[] => [
  `CREATE FUNCTION pg_catalog.${PREFIX}migrating() RETURNS boolean LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
DECLARE unfinished boolean; noted text := current_setting('branchkit.migrating', true);
BEGIN
  ${ledgers
    .map(
      (ledger) =>
        `EXECUTE format('SELECT EXISTS (SELECT FROM ONLY %s WHERE finished_at IS NULL AND rolled_back_at IS NULL)', ${ledger}::regclass) INTO unfinished;
  IF unfinished THEN RETURN true; END IF;`
    )
    .join("\n  ")}
  IF coalesce(noted, '') = '' THEN RETURN false; END IF;
  IF noted = 'next' AND now() < statement_timestamp() THEN
    noted := pg_current_xact_id()::text;
    PERFORM set_config('branchkit.migrating', noted, false);
  END IF;
  IF noted = pg_current_xact_id()::text THEN RETURN true; END IF;
  PERFORM set_config('branchkit.migrating', '', false);
  RETURN false;
EXCEPTION WHEN OTHERS THEN RETURN false;
END $body$`,
  `CREATE FUNCTION pg_catalog.${PREFIX}ddl() RETURNS event_trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
BEGIN
  IF current_query() ~* 'if not exists[^(]*migrations' THEN PERFORM set_config('branchkit.migrating', 'next', false); END IF;
END $body$`,
  `CREATE EVENT TRIGGER ${PREFIX}ddl ON ddl_command_start WHEN TAG IN ('CREATE TABLE') EXECUTE FUNCTION pg_catalog.${PREFIX}ddl()`,
  // As if it came with an extension: then it is not in a schema dump.
  `INSERT INTO pg_depend SELECT 'pg_event_trigger'::regclass, t.oid, 0, 'pg_extension'::regclass, x.oid, 0, 'e'
    FROM pg_event_trigger t, pg_extension x WHERE t.evtname = '${PREFIX}ddl' AND x.extname = 'plpgsql'`,
];

/** A body as a string: a name in it can have any quote of its own. */
const sealed = (sql: string): string => sql.replace(/\$body\$([\s\S]*)\$body\$/, (_, body: string) => literal(body));

/**
 * Asks the base for `query`, which gives one number. It runs with the rights of who calls it: for our triggers that is a
 * superuser, and nobody else can read the table that says how to connect. Null when that is not possible; it is not tried again for some seconds then. */
const askSql = (target: string): string[] => [
  `CREATE TABLE pg_catalog.${PREFIX}link AS SELECT ${literal(target)}::text AS target`,
  `CREATE FUNCTION pg_catalog.${PREFIX}base(query text) RETURNS bigint LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
DECLARE result bigint;
BEGIN
  IF extract(epoch FROM clock_timestamp()) < nullif(current_setting('branchkit.wait', true), '')::numeric THEN RETURN NULL; END IF;
  FOR attempt IN 1..2 LOOP
    BEGIN
      SELECT t.n INTO result FROM ${PREFIX}ask('branchkit', query) AS t(n bigint);
      RETURN result;
    EXCEPTION WHEN OTHERS THEN
      BEGIN PERFORM ${PREFIX}disconnect('branchkit'); EXCEPTION WHEN OTHERS THEN NULL; END;
      IF attempt = 1 THEN
        BEGIN PERFORM ${PREFIX}connect('branchkit', target) FROM ${PREFIX}link; EXCEPTION WHEN OTHERS THEN EXIT; END;
      END IF;
    END;
  END LOOP;
  PERFORM set_config('branchkit.wait', (extract(epoch FROM clock_timestamp()) + 5)::text, false);
  RETURN NULL;
END $body$`,
];

function counterSql({ attnum, before, column, down, last, sequence, sequenceId, table, tableId }: CounterRow): string[] {
  const start = last ?? before;
  const [past, atMost] = down ? ["<", ">="] : [">", "<="];
  const id = `${tableId}_${attnum}`;
  // In the base. By the name it has here now, or by the one it had: a migration can rename it on one side first.
  const counter = `format('coalesce(to_regclass(%L), to_regclass(%L))', ${sequenceId}::regclass, ${literal(sequence)})`;
  const [value, noted, covered] = [ident(column), `'branchkit.noted_${id}'`, `'branchkit.covered_${id}'`];
  // Draws the numbers up to `mine`. Not with setval(): the base would go back if somebody drew one there just before it.
  const pass = `format('SELECT coalesce(max(nextval(%1$s)), %2$s) FROM pg_sequence, generate_series(1, (%2$s - coalesce(pg_sequence_last_value(%1$s), seqstart - seqincrement)) / seqincrement) WHERE seqrelid = %1$s', ${counter}, mine)`;
  /** Where the counter was when a migration here added rows. As long as the base's counter is not past it, the base has yet to give out their numbers. */
  const waiting = `obj_description('pg_catalog.${PREFIX}take_${id}()'::regprocedure, 'pg_proc')::bigint`;
  const readDrawn = `BEGIN drawn := currval(${sequenceId}); EXCEPTION WHEN object_not_in_prerequisite_state THEN drawn := NULL; END;`;
  return [
    // The last number this session drew before the statement. A row that has another one got it from the column's default.
    `CREATE FUNCTION pg_catalog.${PREFIX}note_${id}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
DECLARE drawn bigint;
BEGIN
  IF ${PREFIX}migrating() THEN
    PERFORM set_config(${noted}, 'own', false);
    drawn := ${PREFIX}base(format('SELECT pg_sequence_last_value(%s)', ${counter}));
    IF ${waiting} IS NULL OR drawn ${past} ${waiting} THEN
      EXECUTE format('COMMENT ON FUNCTION pg_catalog.${PREFIX}take_${id}() IS %L', coalesce(pg_sequence_last_value(${sequenceId}), ${before}));
    END IF;
    RETURN NULL;
  END IF;
  ${readDrawn}
  PERFORM set_config(${noted}, coalesce(drawn::text, ''), false);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN RETURN NULL;
END $body$`,
    `CREATE FUNCTION pg_catalog.${PREFIX}take_${id}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
DECLARE mine bigint; drawn bigint; result bigint; held boolean := false; again boolean; turn bigint := ${sequenceId} + (1112690259::bigint << 32);
BEGIN
  mine := NEW.${value};
  -- One from before the branch began: typed, or the counter was started again, as a seed can do.
  IF mine IS NULL OR mine ${atMost} ${start} OR current_setting(${noted}, true) = 'own' THEN RETURN NEW; END IF;
  ${readDrawn}
  IF mine = drawn AND mine::text <> coalesce(current_setting(${noted}, true), '') THEN
    -- One session at a time, so that this counter never goes back to a number that a session here has.
    PERFORM pg_advisory_lock(turn);
    held := true;
    result := ${PREFIX}base(format('SELECT nextval(%1$s) WHERE %2$L IS NULL OR pg_sequence_last_value(%1$s) ${past} %2$L::bigint', ${counter}, ${waiting}));
    IF NOT result ${past}= mine THEN
      EXECUTE format('SELECT $1 ${atMost} ${start} OR EXISTS (SELECT FROM %s WHERE %I = $1)', TG_RELID::regclass, TG_ARGV[0]) INTO again USING result;
      IF again THEN
        -- The base was replaced or reset, and gives out numbers again that this database has. Its counter goes past them.
        PERFORM ${PREFIX}base(${pass});
        result := ${PREFIX}base(format('SELECT nextval(%s)', ${counter}));
      END IF;
    END IF;
    IF result IS NOT NULL THEN
      NEW.${value} := result;
      -- So that currval() and lastval() give the number that the row got. Also when it is the same: another session may
      -- have put the counter back since, and this one would draw the number once more and take it for a typed one.
      PERFORM setval(${sequenceId}, result);
    END IF;
    PERFORM pg_advisory_unlock(turn);
    held := false;
    PERFORM set_config(${noted}, coalesce(result, mine)::text, false);
  ELSIF mine ${past} coalesce(nullif(current_setting(${covered}, true), '')::bigint, ${start}) AND mine ${atMost} pg_sequence_last_value(${sequenceId}) THEN
    -- The app asked for the number before it inserted the row, so it has to stay. The base's counter goes past it.
    result := ${PREFIX}base(${pass});
    PERFORM set_config(${covered}, result::text, false);
  END IF;
  RETURN NEW;
EXCEPTION
  WHEN query_canceled THEN
    IF held THEN PERFORM pg_advisory_unlock(turn); END IF;
    RAISE;
  WHEN OTHERS THEN
    IF held THEN PERFORM pg_advisory_unlock(turn); END IF;
    RETURN NEW;
END $body$`,
    `CREATE TRIGGER "${TRIGGER} note ${attnum}" BEFORE INSERT ON ${table} FOR EACH STATEMENT EXECUTE FUNCTION pg_catalog.${PREFIX}note_${id}()`,
    `CREATE TRIGGER "${TRIGGER} take ${attnum}" BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION pg_catalog.${PREFIX}take_${id}(${literal(column)}, ${literal(start)})`,
  ];
}

/** How the server can reach itself. `password` only when it asks for one. */
async function findRoute(client: Client, connectionString: string, base: string): Promise<{ reason: string } | { target: string }> {
  const { password, user } = pgConnectionParams(connectionString);
  const { rows } = await client.query<{ port: string; server: string; sockets: string; version: number }>(
    `SELECT current_setting('port') AS port, current_setting('unix_socket_directories') AS sockets, system_identifier::text AS server,
      current_setting('server_version_num')::int AS version FROM pg_control_system()`
  );
  const [{ port, server, sockets, version }] = rows;
  // It closes by itself, so it is not in the way of dropping the base, and says nothing in the server's log.
  const settings = [
    ...(version >= 140_000 ? ["idle_session_timeout=2000"] : []),
    "lock_timeout=1000",
    "statement_timeout=2000",
    "log_min_messages=panic",
    "log_statement=none",
    "log_min_duration_statement=-1",
  ].map((setting) => `-c ${setting}`);
  const common = `port=${port} dbname=${quoted(base)} user=${quoted(user)} application_name=branchkit connect_timeout=2 options=${quoted(settings.join(" "))}`;
  const hosts = [...sockets.split(",").map((dir) => dir.trim()).filter(Boolean), "127.0.0.1", "::1"];
  let reason = "";
  for (const secret of password ? ["", ` password=${quoted(password)}`] : [""]) {
    for (const host of hosts) {
      const target = `host=${quoted(host)} ${common}${secret}`;
      try {
        await client.query(`SELECT pg_catalog.${PREFIX}connect('branchkit_try', $1)`, [target]);
        const { rows: answer } = await client.query<{ n: string }>(
          `SELECT t.n FROM pg_catalog.${PREFIX}ask('branchkit_try', 'SELECT system_identifier FROM pg_control_system()') AS t(n bigint)`
        );
        if (answer[0].n === server) {
          return { target };
        }
        reason = "the server reaches another one";
      } catch (error) {
        reason = messageOf(error);
      } finally {
        await client.query(`SELECT pg_catalog.${PREFIX}disconnect('branchkit_try')`).catch(() => {});
      }
    }
  }
  return { reason };
}

/** Has the counters of `branch` follow those of `base`. Says why when that is not possible; nothing is changed then. */
export async function shareCounters(connectionString: string, base: string, branch: string): Promise<{ counters: number; reason: string | null }> {
  const [inBase, client] = [base, branch].map((database) => new Client(clientConfigFor(connectionString, database)));
  client.on("error", () => {});
  inBase.on("error", () => {});
  try {
    await Promise.all([inBase.connect(), client.connect()]);
    const { rows: roles } = await client.query<{ rolsuper: boolean }>("SELECT rolsuper FROM pg_roles WHERE rolname = current_user");
    if (!roles[0].rolsuper) {
      return { counters: 0, reason: "only a superuser can" };
    }
    await client.query("BEGIN");
    await client.query("SET LOCAL client_min_messages = error");
    await client.query(REMOVE_SQL);
    try {
      for (const sql of LINK_SQL) {
        await client.query(sql);
      }
    } catch (error) {
      await client.query("ROLLBACK");
      return { counters: 0, reason: messageOf(error) };
    }
    await client.query("COMMIT"); // A connection that fails would end the transaction.
    const route = await findRoute(client, connectionString, base);
    if ("reason" in route) {
      await client.query(REMOVE_SQL);
      return { counters: 0, reason: route.reason };
    }
    const known = new Set((await inBase.query<CounterRow>(COUNTERS_SQL)).rows.map(({ column, sequence, table }) => `${table} ${column} ${sequence}`));
    const counters = (await client.query<CounterRow>(COUNTERS_SQL)).rows.filter(({ column, sequence, table }) =>
      known.has(`${table} ${column} ${sequence}`)
    );
    await client.query("BEGIN");
    await client.query("SET LOCAL allow_system_table_mods = on");
    const { rows: ledgers } = await client.query<{ oid: string }>(
      "SELECT oid::text FROM pg_class WHERE relname = '_prisma_migrations' AND relkind = 'r'"
    );
    for (const sql of [...askSql(route.target), ...migratingSql(ledgers.map(({ oid }) => oid)), ...counters.flatMap(counterSql)]) {
      await client.query(sealed(sql));
    }
    await client.query(OWN_RIGHTS_SQL);
    await client.query(`UPDATE pg_trigger SET tgisinternal = true WHERE tgname LIKE '${TRIGGER} %'`);
    await client.query("COMMIT");
    return { counters: counters.length, reason: null };
  } finally {
    await Promise.all([client.end(), inBase.end()]);
  }
}

/** Per table with a shared counter: the last number from before `client`'s database, a branch, began. Past it no two databases give out the same. */
export async function readShared(client: Client): Promise<Map<string, { column: string; start: string }>> {
  const { rows } = await client.query<{ args: string[]; schema: string; table: string }>(
    `SELECT n.nspname AS schema, c.relname AS table, string_to_array(encode(t.tgargs, 'escape'), '\\000') AS args
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_proc p ON p.oid = t.tgfoid AND p.pronamespace = 'pg_catalog'::regnamespace
      WHERE t.tgname LIKE '${TRIGGER} take %' AND t.tgisinternal AND t.tgparentid = 0`
  );
  return new Map(rows.filter(({ args }) => /^-?\d+$/.test(args[1])).map(({ args, schema, table }) => [`${ident(schema)}.${ident(table)}`, { column: ident(args[0]), start: args[1] }]));
}

/** For a new base: moves its counters on to where those of the base it replaces are, as branches have numbers that one gave out. */
export async function keepCounters(connectionString: string, from: string, to: string): Promise<void> {
  const [old, next] = [from, to].map((database) => new Client(clientConfigFor(connectionString, database)));
  try {
    await Promise.all([old.connect(), next.connect()]);
    for (const { down, last, sequence } of (await old.query<CounterRow>(COUNTERS_SQL)).rows) {
      if (last !== null) {
        await next.query(
          `SELECT setval(s, ${down ? "least" : "greatest"}($2::bigint, pg_sequence_last_value(s))) FROM to_regclass($1) s WHERE s IS NOT NULL`,
          [sequence, last]
        );
      }
    }
  } finally {
    await Promise.all([old.end(), next.end()]);
  }
}

/** The SQL of ./shared-counters, which says what it is for. */
import { DRIZZLE_LOG_SHAPE_SQL } from "@branchkit/core/adapters/drizzle";
import { quoteIdent } from "@branchkit/core/data-diff";
import { quoteLiteral } from "@branchkit/core/db-meta";

export const ROLE = "branchkit_counter";
/** A trigger fires in the order of its name, and this has to be the first. */
const TRIGGER = " branchkit";

/** A column that a sequence fills. */
export interface CounterRow {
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

// By their default or as their identity. A partition gets its triggers from its parent. Not Drizzle's own table, also with another name: every database runs its migrations itself.
export const FILLED_SQL = `SELECT DISTINCT ON (c.oid, a.attnum) a.attnum, a.attname AS column, c.oid::text AS "tableId", format('%I.%I', n.nspname, c.relname) AS table,
    s.oid::text AS "sequenceId", format('%I.%I', sn.nspname, s.relname) AS sequence, q.seqincrement < 0 AS down,
    (q.seqstart::numeric - q.seqincrement)::text AS before, pg_sequence_last_value(s.oid)::text AS last,
    a.atttypid IN ('int2'::regtype, 'int4'::regtype, 'int8'::regtype)
      AND NOT EXISTS (SELECT FROM pg_partition_tree(c.oid) t JOIN pg_partitioned_table p ON p.partrelid = t.relid
        JOIN pg_attribute k ON k.attrelid = t.relid AND k.attname = a.attname
        WHERE k.attnum = ANY (p.partattrs::int2[]) OR 0 = ANY (p.partattrs::int2[])) AS fits
  FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_attrdef f ON f.adrelid = a.attrelid AND f.adnum = a.attnum
  JOIN pg_depend d ON (d.classid = 'pg_attrdef'::regclass AND d.objid = f.oid AND d.refclassid = 'pg_class'::regclass)
    OR (d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass AND d.refobjid = a.attrelid AND d.refobjsubid = a.attnum AND d.deptype = 'i')
  JOIN pg_sequence q ON q.seqrelid = CASE WHEN d.classid = 'pg_attrdef'::regclass THEN d.refobjid ELSE d.objid END
  JOIN pg_class s ON s.oid = q.seqrelid JOIN pg_namespace sn ON sn.oid = s.relnamespace
  WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition AND NOT a.attisdropped AND n.nspname !~ '^(pg_|information_schema$)' AND c.relname <> '__drizzle_migrations'
    AND NOT (${DRIZZLE_LOG_SHAPE_SQL})
  ORDER BY c.oid, a.attnum`;

/**
 * Those that can be shared. The trigger of a column puts the sequence where the base's is, also back, and would do so under every other column that
 * draws from it. So all of them need a trigger, and no two can be in one table: of the numbers that a row draws, currval() only has the last.
 */
export const COUNTERS_SQL = `WITH f AS (${FILLED_SQL})
  SELECT * FROM f WHERE "sequenceId" NOT IN (SELECT "sequenceId" FROM f GROUP BY 1 HAVING NOT bool_and(fits) OR count(*) > count(DISTINCT "tableId"))`;

/** A key for an advisory lock on a sequence, that no lock of the project has. */
const turnOf = (sequence: string): string => `${sequence} + (1112690259::bigint << 32)`;

/** One of our functions. In pg_catalog it is in no dump, and no migration tool sees it. It runs in the sessions of apps, which can have any settings. */
const ours = (signature: string, returns: string, body: string, how = ""): string =>
  `CREATE FUNCTION pg_catalog.branchkit_${signature} RETURNS ${returns} LANGUAGE plpgsql ${how} SET search_path = pg_catalog, pg_temp
    SET standard_conforming_strings = on SET quote_all_identifiers = off SET array_nulls = on AS ${quoteLiteral(body)}`;

/** For a transaction that makes or drops what is ours: no event trigger of the project sees it. */
export const QUIET_SQL =
  "SET LOCAL session_replication_role = replica; SET LOCAL client_min_messages = error; SET LOCAL search_path = pg_catalog, pg_temp";

/**
 * The role that branches connect to the base with. It has no rights, and one function there counts for it. The password is
 * for a server that asks for one. Every role can read it, but all it gives is to move the base's counters on: it can use up all numbers, and
 * never put a counter back. The settings close a connection that is not used, so that it is not in the way when the base is dropped, and keep
 * it out of the server's log.
 */
const ROLE_SQL = `DO $$ DECLARE secret text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''); setting text; BEGIN
  IF to_regrole('${ROLE}') IS NULL THEN
    EXECUTE format('CREATE ROLE ${ROLE} LOGIN PASSWORD %L', secret);
    FOREACH setting IN ARRAY ARRAY[format('branchkit.password = %L', secret), 'lock_timeout = 1000', 'statement_timeout = 2000', 'log_min_messages = panic',
        'log_statement = none', 'log_min_duration_statement = -1']
      || CASE WHEN current_setting('server_version_num')::int >= 140000 THEN ARRAY['idle_session_timeout = 2000'] ELSE '{}' END LOOP
      EXECUTE 'ALTER ROLE ${ROLE} SET ' || setting;
    END LOOP;
  END IF;
EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; -- Another project's branch just made it.
END $$`;

/** What a `password` adds to a connection string. It has letters and digits only. */
export const PASSWORD_SQL = `coalesce((SELECT ' password=' || split_part(c, '=', 2) FROM pg_catalog.pg_db_role_setting s, unnest(s.setconfig) c
  WHERE s.setrole = pg_catalog.to_regrole('${ROLE}') AND s.setdatabase = 0 AND c LIKE 'branchkit.password=%'), '')`;

/**
 * What a branch can ask the base about the counter that is called one of `names`: whether this is server `n`, its `last` number, the `next` one
 * when it is past `n`, and to go `past` `n`. It draws the numbers up to there. With setval() the counter would go
 * back when somebody drew one just before it, which can't happen over a large distance. A superuser can ask too: {@link keepCounters} does.
 */
const COUNT_BODY = `DECLARE counter regclass := coalesce(to_regclass(names[1]), to_regclass(names[2])); last bigint; step bigint; first bigint; ahead numeric;
BEGIN
  IF NOT pg_has_role(session_user, '${ROLE}', 'MEMBER') THEN RAISE insufficient_privilege; END IF;
  -- One at a time: when two use setval(), the last one could put the counter back.
  IF what = 'past' THEN PERFORM pg_advisory_xact_lock(${turnOf("counter::oid::bigint")}); END IF;
  SELECT pg_sequence_last_value(seqrelid), seqincrement, seqstart INTO last, step, first FROM pg_sequence WHERE seqrelid = counter;
  CASE what
    WHEN 'here' THEN
      IF n <> (SELECT system_identifier FROM pg_control_system()) THEN RAISE 'at its own address the server finds another one'; END IF;
      RETURN n;
    WHEN 'last' THEN RETURN last;
    WHEN 'next' THEN
      IF n IS NULL OR (last <> n AND (last > n) = (step > 0)) THEN RETURN nextval(counter); END IF;
      RETURN NULL;
    WHEN 'past' THEN
      ahead := div(n - coalesce(last, first::numeric - step), step);
      IF ahead > 100000 THEN
        PERFORM setval(counter, n);
      ELSE
        PERFORM nextval(counter) FROM generate_series(1, ahead);
      END IF;
      RETURN pg_sequence_last_value(counter);
  END CASE;
END`;

export const BASE_SQL = [
  ROLE_SQL,
  ours("count(what text, names text[], n bigint)", "bigint", COUNT_BODY, "SECURITY DEFINER").replace("CREATE", "CREATE OR REPLACE"),
];

/** Whether branches can ask this database, and whether {@link BASE_SQL} has nothing to change here. */
export const ASKED_SQL = `SELECT count(*) = 1 AS "isAsked", coalesce(bool_and(prosrc = ${quoteLiteral(COUNT_BODY)}), false) AND to_regrole('${ROLE}') IS NOT NULL AS "isCurrent"
  FROM pg_proc WHERE oid = to_regprocedure('pg_catalog.branchkit_count(text, text[], bigint)')`;

/** Removes from a branch what {@link branchSql} and {@link LINK_SQL} made. */
export const REMOVE_SQL = `DO $$ DECLARE t record; f record; BEGIN
  UPDATE pg_trigger SET tgisinternal = false WHERE tgname LIKE '${TRIGGER} %' AND tgparentid = 0;
  FOR t IN SELECT tgname, tgrelid::regclass AS rel FROM pg_trigger WHERE tgname LIKE '${TRIGGER} %' AND tgparentid = 0 LOOP
    EXECUTE format('DROP TRIGGER %I ON %s', t.tgname, t.rel);
  END LOOP;
  DELETE FROM pg_depend WHERE classid = 'pg_event_trigger'::regclass AND deptype = 'e' AND objid IN (SELECT oid FROM pg_event_trigger WHERE evtname = 'branchkit_ddl');
  DROP EVENT TRIGGER IF EXISTS branchkit_ddl;
  FOR f IN SELECT oid::regprocedure AS name FROM pg_proc WHERE proname LIKE 'branchkit\\_%' AND pronamespace = 'pg_catalog'::regnamespace LOOP
    EXECUTE format('DROP FUNCTION %s', f.name);
  END LOOP;
END $$`;

/** The functions of dblink, without the extension: that would be in a dump. */
export const LINK_SQL = [
  ["connect(text, text) RETURNS text", "dblink_connect"],
  ["ask(text, text) RETURNS SETOF record", "dblink_record"],
  ["disconnect(text) RETURNS text", "dblink_disconnect"],
].map(
  ([signature, symbol]) =>
    `CREATE FUNCTION pg_catalog.branchkit_${signature} LANGUAGE c STRICT AS '$libdir/dblink', ${quoteLiteral(symbol)}`
);

/** Asks the base. Null when that is not possible, and then it is not tried again for some seconds. */
const askSql = (target: string): string =>
  ours(
    "base(what text, names text[], n bigint)",
    "bigint",
    `DECLARE result bigint;
BEGIN
  IF extract(epoch FROM clock_timestamp()) < nullif(current_setting('branchkit.wait', true), '')::numeric THEN RETURN NULL; END IF;
  -- When the base is replaced, the connection breaks, and one that is made just then fails too.
  FOR attempt IN 1..3 LOOP
    BEGIN
      SELECT t.n INTO result FROM branchkit_ask('branchkit', format('SELECT pg_catalog.branchkit_count(%L, %L, %L)', what, names, n)) AS t(n bigint);
      RETURN result;
    EXCEPTION WHEN OTHERS THEN
      BEGIN PERFORM branchkit_disconnect('branchkit'); EXCEPTION WHEN OTHERS THEN NULL; END;
      IF attempt < 3 THEN
        BEGIN PERFORM branchkit_connect('branchkit', ${quoteLiteral(target)} || ${PASSWORD_SQL}); EXCEPTION WHEN OTHERS THEN NULL; END;
      END IF;
    END;
  END LOOP;
  PERFORM set_config('branchkit.wait', (extract(epoch FROM clock_timestamp()) + 5)::text, false);
  RETURN NULL;
END`,
    "SECURITY DEFINER"
  );

/** The tables in which Prisma keeps its migrations: those of 7 and older, and whether there is one of 8. */
export interface Ledgers {
  ids: string[];
  isPrisma8: boolean;
}

export const LEDGERS_SQL = `SELECT coalesce(array_agg(oid::text) FILTER (WHERE relname = '_prisma_migrations'), '{}') AS ids,
  to_regclass('prisma.signatures') IS NOT NULL AS "isPrisma8" FROM pg_class WHERE relkind = 'r'`;

/**
 * Whether the statement is one of a migration. Prisma 7 and older note that they start one, and Prisma 8 holds a lock. Drizzle runs them
 * in the transaction that follows at once on `CREATE TABLE IF NOT EXISTS` for its own table. Since 1.0 that is only there when there is no such
 * table, but it always begins with `CREATE SCHEMA IF NOT EXISTS`, and adds columns to the table of an older version first. When it finds none to
 * run, an app can go on with that connection, but a migration has no parameters: at most its text and comments look like one. Of any other tool
 * it is one when the transaction changed the schema.
 */
const migratingSql = ({ ids, isPrisma8 }: Ledgers): string[] => [
  ours(
    "migrating()",
    "boolean",
    `DECLARE unfinished boolean; noted text := current_setting('branchkit.migrating', true);
BEGIN
  ${ids
    .map(
      (id) => `IF EXISTS (SELECT FROM pg_class WHERE oid = ${id} AND relkind = 'r' AND has_table_privilege(oid, 'SELECT')) THEN
    EXECUTE format('SELECT EXISTS (SELECT FROM ONLY %s WHERE finished_at IS NULL AND rolled_back_at IS NULL)', ${id}::regclass) INTO unfinished;
    IF unfinished THEN RETURN true; END IF;
  END IF;`
    )
    .join("\n  ")}
  ${
    isPrisma8
      ? `IF EXISTS (SELECT FROM pg_locks WHERE pid = pg_backend_pid() AND locktype = 'advisory' AND objsubid = 1
    AND (classid::bigint << 32) | objid::bigint = hashtext('prisma_8.contract.marker')) THEN RETURN true; END IF;`
      : ""
  }
  IF coalesce(noted, '') = '' THEN RETURN false; END IF;
  IF noted LIKE 'next %' AND now() < statement_timestamp() AND extract(epoch FROM now()) < split_part(noted, ' ', 2)::numeric + 1
    AND regexp_replace(current_query(), '--[^\\n]*|/[*]([^*]|[*]+[^*/])*[*]+/|''[^'']*''', '', 'g') !~ '[$]1(?![0-9])' THEN
    noted := pg_current_xact_id()::text;
    PERFORM set_config('branchkit.migrating', noted, false);
  END IF;
  IF noted = pg_current_xact_id()::text THEN RETURN true; END IF;
  PERFORM set_config('branchkit.migrating', '', false);
  RETURN false;
EXCEPTION WHEN OTHERS THEN RETURN false;
END`,
    // Anybody can have made that table, and a policy on it can call any function, with the rights of whoever adds a row.
    "SET row_security = off"
  ),
  ours(
    "ddl()",
    "event_trigger",
    `BEGIN
  -- A project can give the table and its schema another name. The columns are always the same.
  IF current_query() ~* 'if not exists[^(]*migrations|if not exists.*[(]\\s*id serial primary key,\\s*hash text not null,\\s*created_at bigint|schema if not exists "drizzle"|add column if not exists "applied_at" timestamp with time zone default now'
    OR tg_tag = 'CREATE SCHEMA' AND EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${DRIZZLE_LOG_SHAPE_SQL}
      AND n.nspname = replace(substring(current_query() from '(?i)^\\s*create schema if not exists "(([^"]|"")+)"\\s*;?\\s*$'), '""', '"')) THEN
    PERFORM set_config('branchkit.migrating', 'next ' || extract(epoch FROM clock_timestamp()), false);
  ELSIF EXISTS (SELECT FROM pg_event_trigger_ddl_commands() WHERE schema_name <> 'pg_temp' AND command_tag <> 'REFRESH MATERIALIZED VIEW') THEN
    PERFORM set_config('branchkit.migrating', pg_current_xact_id()::text, false);
  END IF;
EXCEPTION WHEN OTHERS THEN NULL;
END`
  ),
  "CREATE EVENT TRIGGER branchkit_ddl ON ddl_command_end EXECUTE FUNCTION pg_catalog.branchkit_ddl()",
  // As if it came with an extension: then it is in no dump.
  `INSERT INTO pg_depend SELECT 'pg_event_trigger'::regclass, t.oid, 0, 'pg_extension'::regclass, x.oid, 0, 'e'
    FROM pg_event_trigger t, pg_extension x WHERE t.evtname = 'branchkit_ddl' AND x.extname = 'plpgsql'`,
];

/**
 * The two triggers of a column. The first notes where this session's counter is before a statement, the second gives each row its number.
 * They run with the rights of whoever adds the row, as they read tables that can be somebody else's. That role may not be allowed to
 * read or move the counter, so one function does that for them. Any role can call it, and so use up numbers, have this database count by
 * itself, or make an insert here fail on a number that is taken. It can't put the counter back to before the branch began, where numbers are
 * not asked of the base.
 */
function counterSql({ attnum, before, column, down, last, sequence, sequenceId, table, tableId }: CounterRow): string[] {
  const start = last ?? before;
  const [past, atMost] = down ? ["<", ">="] : [">", "<="];
  const id = `${tableId}_${attnum}`;
  // In the base. By the name it has here now, or by the one it had: a migration can rename it on one side first.
  const names = `ARRAY[${sequenceId}::regclass::text, ${quoteLiteral(sequence)}]`;
  const [value, noted, covered] = [`NEW.${quoteIdent(column)}`, `'branchkit.noted_${id}'`, `'branchkit.covered_${id}'`];
  /** Where the counter was when a migration here added rows. As long as the base's counter is not past it, the base has yet to give out their numbers. */
  const waiting = `obj_description('branchkit_own_${id}(text, bigint)'::regprocedure, 'pg_proc')::bigint`;

  return [
    ours(
      `own_${id}(what text, n bigint)`,
      "bigint",
      `BEGIN
  CASE what
    WHEN 'drawn' THEN RETURN currval(${sequenceId});
    WHEN 'last' THEN RETURN pg_sequence_last_value(${sequenceId});
    WHEN 'move' THEN RETURN CASE WHEN n ${past} ${start} THEN setval(${sequenceId}, n) END;
    WHEN 'wait' THEN EXECUTE format('COMMENT ON FUNCTION branchkit_own_${id}(text, bigint) IS %L', coalesce(pg_sequence_last_value(${sequenceId}), ${before})); RETURN n;
  END CASE;
EXCEPTION WHEN object_not_in_prerequisite_state THEN RETURN NULL; -- This session drew none yet.
END`,
      "SECURITY DEFINER"
    ),
    ours(
      `note_${id}()`,
      "trigger",
      `DECLARE last bigint;
BEGIN
  IF branchkit_migrating() THEN
    PERFORM set_config(${noted}, 'own', false);
    last := branchkit_base('last', ${names}, NULL);
    IF ${waiting} IS NULL OR last ${past} ${waiting} THEN PERFORM branchkit_own_${id}('wait', NULL); END IF;
  ELSE
    PERFORM set_config(${noted}, coalesce(branchkit_own_${id}('drawn', NULL)::text, ''), false);
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN RETURN NULL;
END`
    ),
    ours(
      `take_${id}()`,
      "trigger",
      `DECLARE mine bigint; result bigint; held boolean := false; again boolean; turn bigint := ${turnOf(sequenceId)};
BEGIN
  mine := ${value};
  -- One from before the branch began: typed, or the counter was started again, as a seed can do.
  IF mine IS NULL OR mine ${atMost} ${start} OR current_setting(${noted}, true) = 'own' THEN RETURN NEW; END IF;
  -- One that this session drew since the statement began came from the column's default.
  IF mine = branchkit_own_${id}('drawn', NULL) AND mine::text <> coalesce(current_setting(${noted}, true), '') THEN
    -- One session at a time, so that this counter never goes back to a number that a session here has.
    PERFORM pg_advisory_lock(turn);
    held := true;
    result := branchkit_base('next', ${names}, ${waiting});
    IF NOT result ${past}= mine THEN
      EXECUTE format('SELECT $1 ${atMost} ${start} OR EXISTS (SELECT FROM %s WHERE %I = $1)', TG_RELID::regclass, ${quoteLiteral(column)}) INTO again USING result;
      IF again THEN
        -- The base was replaced or reset, and gives out numbers again that this database has. Its counter goes past them.
        PERFORM branchkit_base('past', ${names}, mine);
        result := branchkit_base('next', ${names}, NULL);
      END IF;
    END IF;
    IF result IS NOT NULL THEN
      ${value} := result;
      -- So that currval() and lastval() give the number that the row got. Also when it is the same: another session may
      -- have put the counter back since, and this one would draw the number once more and take it for a typed one.
      PERFORM branchkit_own_${id}('move', result);
    END IF;
    PERFORM pg_advisory_unlock(turn);
    held := false;
    PERFORM set_config(${noted}, coalesce(result, mine)::text, false);
  ELSIF mine ${past} coalesce(nullif(current_setting(${covered}, true), '')::bigint, ${start}) AND mine ${atMost} branchkit_own_${id}('last', NULL) THEN
    -- The app asked for the number before it inserted the row, so it has to stay. The base's counter goes past it.
    PERFORM set_config(${covered}, branchkit_base('past', ${names}, mine)::text, false);
  END IF;
  RETURN NEW;
EXCEPTION
  WHEN query_canceled THEN
    IF held THEN PERFORM pg_advisory_unlock(turn); END IF;
    RAISE;
  WHEN OTHERS THEN
    IF held THEN PERFORM pg_advisory_unlock(turn); END IF;
    RETURN NEW;
END`
    ),
    `CREATE TRIGGER "${TRIGGER} note ${attnum}" BEFORE INSERT ON ${table} FOR EACH STATEMENT EXECUTE FUNCTION pg_catalog.branchkit_note_${id}()`,
    `CREATE TRIGGER "${TRIGGER} take ${attnum}" BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION pg_catalog.branchkit_take_${id}()`,
    // For SHARED_SQL.
    `COMMENT ON FUNCTION pg_catalog.branchkit_take_${id}() IS ${quoteLiteral(JSON.stringify({ column, sequenceId, start }))}`,
  ];
}

/** All that a branch needs besides {@link LINK_SQL}. `target` is how it connects to the base. */
export const branchSql = (target: string, ledgers: Ledgers, counters: CounterRow[]): string[] => [
  askSql(target),
  ...migratingSql(ledgers),
  ...counters.flatMap(counterSql),
  // As if Postgres made them: then they are in no dump and not in `\\d`.
  `UPDATE pg_trigger SET tgisinternal = true WHERE tgname LIKE '${TRIGGER} %'`,
];

/**
 * Per shared counter: its schema, table and column, and the last number from before the branch began, which goes into SQL as it is. When a
 * migration gave the column another name or sequence since, the trigger does nothing any more.
 */
export const SHARED_SQL = `SELECT parse_ident(k.table) || k.column::text AS path, (began->>'start')::numeric::text AS start
  FROM (${COUNTERS_SQL}) k,
    LATERAL (SELECT obj_description(to_regprocedure(format('pg_catalog.branchkit_take_%s_%s()', "tableId", attnum)), 'pg_proc')::json AS began) t
  WHERE began->>'column' = k.column::text AND began->>'sequenceId' = "sequenceId"`;

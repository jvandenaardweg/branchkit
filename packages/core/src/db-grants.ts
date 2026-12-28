/**
 * Who owns what in a database, and who may use it: for a promote, which keeps what base has, as the branch can be from before
 * its latest `GRANT`, and for a dump, which is restored without all of it.
 */
import { quoteIdent } from "./data-diff";
import { CodedError, messageOf } from "./errors";
import type { PgConnector, SqlClient } from "./pg-ports";

/** What `role`, quoted or PUBLIC, may do, and whether it may pass that on. */
type Grant = [role: string, privilege: string, isGrantable: boolean];

/** Something that has an owner, or privileges, or both. */
interface Owned {
  /** Quoted, for the privileges on one column of the table `name`; else null. */
  col: string | null;
  grants: Grant[];
  /** False for what has the owner of something else, like the sequence of a serial column. */
  hasOwner: boolean;
  /** What a GRANT calls it, such as `TABLE`; of default privileges what they are for, such as `TABLES`. */
  kind: string;
  /** Quoted, with its schema; of default privileges `FOR ROLE … IN SCHEMA …`. */
  name: string;
  /** Of default privileges in one schema: that schema. */
  nsp: string | null;
  owner: string;
  /** A SECURITY DEFINER function, read by a superuser: with that one as its owner, whoever calls it can do anything. */
  runsAsOwner: boolean;
  /** What anything of its kind starts with, before a GRANT or REVOKE. */
  usual: Grant[];
}

const grantsSql = (acl: string): string =>
  `(SELECT coalesce(jsonb_agg(jsonb_build_array(CASE grantee WHEN 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(grantee)) END,
      privilege_type, is_grantable)), '[]') FROM aclexplode(${acl}))`;

/** All but what Postgres made itself. Columns only when they have privileges, or are in $1 as `schema.table.column`. */
const OBJECTS_SQL = `WITH mine AS (
  SELECT oid AS nspoid, nspname, nspowner, nspacl FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'
), o (rank, kind, name, col, nsp, owner, owned, acl, usual, class, id, sub) AS (
  SELECT 1, 'SCHEMA', quote_ident(nspname), NULL, NULL, nspowner, true, nspacl, acldefault('n', nspowner), 'pg_namespace'::regclass, nspoid, 0
    FROM mine
  UNION ALL
  SELECT 2, CASE relkind WHEN 'S' THEN 'SEQUENCE' ELSE 'TABLE' END, format('%I.%I', nspname, relname), NULL, NULL, relowner,
         relkind <> 'S' OR NOT EXISTS (SELECT FROM pg_depend WHERE classid = 'pg_class'::regclass AND objid = pg_class.oid
                                          AND refclassid = 'pg_class'::regclass AND refobjsubid > 0 AND deptype IN ('a', 'i')),
         relacl, acldefault(CASE relkind WHEN 'S' THEN 's' ELSE 'r' END::"char", relowner), 'pg_class'::regclass, pg_class.oid, 0
    FROM pg_class JOIN mine ON nspoid = relnamespace WHERE relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
  UNION ALL
  SELECT 3, 'TABLE', format('%I.%I', nspname, relname), quote_ident(attname), NULL, relowner, false,
         attacl, acldefault('c', relowner), 'pg_class'::regclass, attrelid, attnum
    FROM pg_attribute JOIN pg_class ON pg_class.oid = attrelid JOIN mine ON nspoid = relnamespace
   WHERE attnum > 0 AND NOT attisdropped AND (attacl IS NOT NULL OR format('%I.%I.%I', nspname, relname, attname) = ANY($1))
  UNION ALL
  SELECT 4, 'ROUTINE', pg_proc.oid::regprocedure::text, NULL, NULL, proowner, true,
         proacl, acldefault('f', proowner), 'pg_proc'::regclass, pg_proc.oid, 0
    FROM pg_proc JOIN mine ON nspoid = pronamespace
  UNION ALL
  SELECT 5, 'TYPE', format('%I.%I', nspname, typname), NULL, NULL, typowner, true,
         typacl, acldefault('T', typowner), 'pg_type'::regclass, pg_type.oid, 0
    FROM pg_type JOIN mine ON nspoid = typnamespace LEFT JOIN pg_class ON pg_class.oid = typrelid
   WHERE typtype IN ('d', 'e', 'r') OR (typtype = 'c' AND relkind = 'c')
  UNION ALL
  -- The ones for all schemas take the place of the usual privileges, the ones for one schema come on top of those.
  SELECT 6, CASE defaclobjtype WHEN 'r' THEN 'TABLES' WHEN 'S' THEN 'SEQUENCES' WHEN 'f' THEN 'FUNCTIONS' WHEN 'T' THEN 'TYPES'
                               WHEN 'n' THEN 'SCHEMAS' ELSE 'LARGE OBJECTS' END,
         'FOR ROLE ' || quote_ident(pg_get_userbyid(defaclrole)) || coalesce(' IN SCHEMA ' || quote_ident(nspname), ''), NULL,
         quote_ident(nspname), defaclrole, false, defaclacl,
         acldefault(CASE WHEN defaclnamespace <> 0 THEN 'c' WHEN defaclobjtype = 'S' THEN 's' ELSE defaclobjtype END::"char", defaclrole),
         'pg_default_acl'::regclass, pg_default_acl.oid, 0
    FROM pg_default_acl LEFT JOIN mine ON nspoid = defaclnamespace WHERE defaclnamespace = 0 OR nspoid IS NOT NULL
)
SELECT kind, name, col, nsp, quote_ident(pg_get_userbyid(owner)) AS owner,
       owned AND NOT EXISTS (SELECT FROM pg_depend WHERE classid = class AND objid = id AND deptype = 'e') AS "hasOwner",
       kind = 'ROUTINE' AND current_setting('is_superuser')::bool AND (SELECT prosecdef FROM pg_proc WHERE oid = id) AS "runsAsOwner",
       ${grantsSql("coalesce(acl, usual)")} AS grants,
       ${grantsSql("coalesce((SELECT initprivs FROM pg_init_privs WHERE objoid = id AND classoid = class AND objsubid = sub), usual)")} AS usual
  FROM o ORDER BY rank, name, col`;

const DATABASE_SQL = `SELECT 'DATABASE' AS kind, quote_ident(datname) AS name, quote_ident(pg_get_userbyid(datdba)) AS owner, true AS "hasOwner", false AS "runsAsOwner",
       ${grantsSql("coalesce(datacl, acldefault('d', datdba))")} AS grants, '[]'::jsonb AS usual, NULL AS col, NULL AS nsp
  FROM pg_database WHERE datname = $1`;

/** Names as SQL can use them, whatever the search_path of the database or the role is. */
async function readObjects(client: SqlClient, columns: string[]): Promise<Owned[]> {
  await client.query("SET search_path = ''");

  return (await client.query<Owned & Record<string, unknown>>(OBJECTS_SQL, [columns])).rows;
}

const keyOf = ({ col, kind, name }: Owned): string => `${kind} ${name} ${col ?? ""}`;

/** Whether it says what a role's later objects will get, and is no object itself. */
const isDefault = ({ name }: Owned): boolean => name.startsWith("FOR ROLE ");

/** The statements that take `grants` on `on` away, or give them. */
function grantSql(verb: "GRANT" | "REVOKE", object: Owned, grants: Grant[]): string[] {
  const { col, kind, name } = object;
  const [before, on] = isDefault(object) ? [`ALTER DEFAULT PRIVILEGES ${name} `, kind] : ["", `${kind} ${name}`];

  return grants.map(([role, privilege, isGrantable]) => {
    const what = `${before}${verb} ${privilege}${col === null ? "" : ` (${col})`} ON ${on}`;
    const whom = verb === "GRANT" ? ` TO ${role}${isGrantable ? " WITH GRANT OPTION" : ""}` : ` FROM ${role} CASCADE`;

    return `${what}${whom};`;
  });
}

const without = (grants: Grant[], others: Grant[]): Grant[] => {
  const all = new Set(others.map(String));

  return grants.filter((grant) => !all.has(String(grant)));
};

/**
 * Give what `client` is connected to the owners of `wanted`, and its privileges, where `read` finds the same thing. What was
 * granted there beyond its `usual` ones stays. Returns what the role may not do, and why.
 */
async function settle(client: SqlClient, wanted: Owned[], read: () => Promise<Map<string, Owned>>): Promise<string[]> {
  const lost: string[] = [];

  const lose = (what: string, { kind, name, runsAsOwner }: Owned, why: string): unknown => {
    if (runsAsOwner) {
      throw new CodedError(`could not set the ${what} of ${kind} ${name} in the copy, which runs with the rights of its owner: ${why}`, {
        code: "COPY_FAILED",
      });
    }

    return lost.push(`the ${what} of ${kind === "DATABASE" ? "the database" : `${kind} ${name}`} (${why})`);
  };

  const before = await read();

  for (const object of wanted) {
    const found = before.get(keyOf(object));

    if (object.hasOwner && found?.hasOwner && found.owner !== object.owner) {
      await client
        .query(`ALTER ${object.kind} ${object.name} OWNER TO ${object.owner};`)
        .catch((error: unknown) => lose("owner", object, messageOf(error)));
    }
  }

  // Read again: the privileges of an owner go along to the next one.
  const after = await read();
  const changed: { grants: Grant[]; object: Owned; revoked: Grant[] }[] = [];

  for (const object of wanted) {
    const found = after.get(keyOf(object));

    if (!found) {
      continue;
    }

    const both = [...object.grants, ...without(without(found.grants, found.usual), object.grants)];

    // One that may be passed on says it all.
    const grants = without(
      both,
      both.flatMap(([role, privilege, isGrantable]): Grant[] => (isGrantable ? [[role, privilege, false]] : []))
    );

    // An owner that had to stay needs its own to go on.
    const revoked = without(found.grants, grants).filter(([role]) => found.owner === object.owner || role !== found.owner);
    // A REVOKE can take more along than what it names: one on a table also those on its columns.
    const granted = revoked.length > 0 || object.col !== null ? grants : without(grants, found.grants);

    if (revoked.length + granted.length > 0) {
      await client.query([...grantSql("REVOKE", object, revoked), ...grantSql("GRANT", object, granted)].join("\n")).then(
        () => changed.push({ grants, object, revoked }),
        (error: unknown) => lose("permissions", object, messageOf(error))
      );
    }
  }

  // Postgres only warns when a role may use something, but not let others use it.
  const result = await read();

  for (const { grants, object, revoked } of changed) {
    const { grants: now } = result.get(keyOf(object)) as Owned;

    if (without(grants, now).length > 0 || without(revoked, now).length < revoked.length) {
      lose("permissions", object, "only its owner can change them");
    }
  }

  return lost;
}

const SHOWN = 3;

function report(fromDb: string, lost: string[], warn: (message: string) => void): void {
  if (lost.length === 0) {
    return;
  }

  const more = lost.length > SHOWN ? `, and ${lost.length - SHOWN} more` : "";

  warn(`could not keep all owners and permissions of ${fromDb}: ${lost.slice(0, SHOWN).join(", ")}${more}. A superuser can set them`);
}

/**
 * Give what is in both databases the owners and privileges it has in `fromDb`. `toDb` is a copy of a branch: what that was
 * granted beyond what it began with, in `startDb` if known, stays, as does all that only the branch has. What can't be set goes to `warn`.
 */
export async function keepGrants(
  connector: PgConnector,
  { fromDb, startDb, toDb }: { fromDb: string; startDb: string | null; toDb: string },
  warn: (message: string) => void
): Promise<void> {
  const wanted = await connector.withClient(fromDb, (client) => readObjects(client, []));
  const started = startDb === null ? [] : await connector.withClient(startDb, (client) => readObjects(client, []));
  const start = new Map(started.map((object) => [keyOf(object), object.grants]));

  await connector.withClient(toDb, async (client) => {
    // The project's event triggers are not for this: one can log what changes, or refuse it. Only a superuser may leave them out.
    await client.query("SET session_replication_role = replica").catch(() => {});

    // Those are not listed where nothing was granted, like in a base that took it back.
    const unlisted = [
      ...started.filter((object) => object.col !== null || isDefault(object)),
      ...(await readObjects(client, [])).filter(({ col }) => col !== null),
    ];

    const known = new Set(wanted.map(keyOf));

    for (const object of unlisted) {
      if (!known.has(keyOf(object))) {
        known.add(keyOf(object));
        wanted.push({ ...object, grants: object.usual });
      }
    }

    const columns = wanted.flatMap(({ col, name }) => (col === null ? [] : [`${name}.${col}`]));

    const read = async (): Promise<Map<string, Owned>> => {
      const found = new Map((await readObjects(client, columns)).map((object) => [keyOf(object), object]));

      for (const object of wanted) {
        // Default privileges that are not there are the usual ones, unless the branch dropped their schema.
        if (isDefault(object) && !found.has(keyOf(object)) && (object.nsp === null || found.has(`SCHEMA ${object.nsp} `))) {
          found.set(keyOf(object), { ...object, grants: object.usual });
        }
      }

      for (const [key, object] of found) {
        object.usual = [...object.usual, ...(start.get(key) ?? [])];
      }

      return found;
    };

    const isSchema = ({ kind }: Owned): boolean => kind === "SCHEMA";
    const lost = await settle(client, wanted.filter(isSchema), read);

    // Only a role that may create things in a schema can become the owner of what is in it.
    lost.push(
      ...(await settle(
        client,
        wanted.filter((object) => !isSchema(object)),
        read
      ))
    );

    report(fromDb, lost, warn);
  });
}

/** Give the database `toDb` itself the owner and privileges of `fromDb`, and no others. Neither a dump nor TEMPLATE copies them. */
export async function keepDatabaseGrants(
  connector: PgConnector,
  fromDb: string,
  toDb: string,
  warn: (message: string) => void
): Promise<void> {
  await connector.withClient("postgres", async (client) => {
    const readDatabase = async (dbName: string): Promise<Owned[]> =>
      (await client.query<Owned & Record<string, unknown>>(DATABASE_SQL, [dbName])).rows;

    const wanted = (await readDatabase(fromDb)).map((base) => ({ ...base, name: quoteIdent(toDb) }));

    const read = async (): Promise<Map<string, Owned>> =>
      new Map((await readDatabase(toDb)).map((copy) => [keyOf({ ...copy, name: quoteIdent(toDb) }), { ...copy, usual: copy.grants }]));

    report(fromDb, await settle(client, wanted, read), warn);
  });
}

/**
 * What `ALTER DATABASE … SET` put on a database, for every role or for one: `search_path`, `TimeZone`, an `app.…` of the
 * project's own. Postgres keeps these beside the database, so neither a TEMPLATE copy nor a dump takes them along.
 */
import { quoteIdent } from "./data-diff";
import { messageOf } from "./errors";
import type { PgConnector } from "./pg-ports";

const LIST_SQL = `SELECT r.rolname AS role, split_part(item, '=', 1) AS name, substr(item, strpos(item, '=') + 1) AS value
  FROM pg_db_role_setting s
  JOIN pg_database d ON d.oid = s.setdatabase
  LEFT JOIN pg_roles r ON r.oid = s.setrole
 CROSS JOIN LATERAL unnest(s.setconfig) AS item
 WHERE d.datname = $1`;

/** Give `toDb` the settings of `fromDb`, beside the ones it has. One that can't be set, as some only a superuser can, goes to `warn`. */
export async function copyDbSettings(connector: PgConnector, fromDb: string, toDb: string, warn: (message: string) => void): Promise<void> {
  await connector.withClient("postgres", async (client) => {
    const { rows } = await client.query<{ name: string; role: string | null; value: string }>(LIST_SQL, [fromDb]);

    for (const { name, role, value } of rows) {
      const scope = `${role === null ? "" : `ROLE ${quoteIdent(role)} IN `}DATABASE ${quoteIdent(toDb)}`;

      try {
        // By way of the session: the value is then read as Postgres wrote it, also a list like that of search_path.
        await client.query("BEGIN");
        await client.query("SELECT set_config($1, $2, true)", [name, value]);
        await client.query(`ALTER ${scope} SET ${quoteIdent(name)} FROM CURRENT`);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        const whose = role === null ? "" : ` of role ${role}`;

        warn(`${toDb} does not have the setting ${name}${whose} that ${fromDb} has: ${messageOf(error)}`);
      }
    }
  });
}

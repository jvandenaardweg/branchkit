/** That {@link loadChange} finds what changed on a real Postgres, and reads no more rows for it than it must. */
import type { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { hasServer, MergeDatabases, startServer } from "../testing/merge-databases";
import { findTable, readCatalog } from "./catalog";
import { changeOf, createRows, loadChange } from "./changes";
import { withClients } from "./session";
import { changedSince } from "./undo";
import { replaceRows } from "./write";

const suite = hasServer() ? describe : describe.skip;
vi.setConfig({ testTimeout: 60_000 });

const ROWS = 10_000;
/** What the rows that were written since have, and no other. */
const FRESH = "t.xmin::text::bigint >= ";

suite("loading what changed", () => {
  let server: Awaited<ReturnType<typeof startServer>>;
  let db: MergeDatabases;

  beforeAll(async () => {
    server = await startServer();
    db = await MergeDatabases.create(
      server.url,
      `changes_${process.pid}`,
      `CREATE TABLE thing (id int PRIMARY KEY, name text); CREATE TABLE line (name text);
       INSERT INTO thing SELECT g, 'thing ' || g FROM generate_series(1, ${ROWS}) g;
       INSERT INTO line SELECT 'line ' || g FROM generate_series(1, ${ROWS}) g;`,
    );
  }, 120_000);

  let since: string;
  beforeEach(async () => {
    [{ since }] = (await db.run("branch", "SELECT pg_current_xact_id()::xid::text AS since")) as {
      since: string;
    }[];
  });

  afterEach(async () => {
    await db.reset();
  }, 60_000);

  afterAll(async () => {
    await db?.drop();
    await server?.stop();
  }, 120_000);

  const inserted = async (client: Client, rows: string): Promise<number> => {
    const { rows: found } = await client.query(
      "SELECT pg_stat_get_xact_tuples_inserted(to_regclass($1))::int AS count",
      [rows],
    );
    return found[0].count ?? 0;
  };

  /** What it found, by id or name, and how many rows it read from both sides for that. */
  async function load(name: "line" | "thing", isFresh: string | null) {
    return withClients(
      server.url,
      [db.names.start, db.names.branch, db.names.base],
      async (start, source, target) => {
        const catalog = await readCatalog(target);
        const change = changeOf(findTable(catalog, name), 0);
        await start.query("BEGIN");
        await target.query("BEGIN");
        const found = await loadChange({ source, start, target }, change, isFresh);
        const read = [await inserted(target, change.before), await inserted(target, change.after)];
        const rowsOf = async (rows: string): Promise<string[]> =>
          found
            ? (
                await target.query<{ name: string }>(`SELECT name FROM ${rows} ORDER BY 1`)
              ).rows.map((row) => row.name)
            : [];
        return {
          after: await rowsOf(change.after),
          before: await rowsOf(change.before),
          found,
          read,
        };
      },
    );
  }

  it("reads nothing when nothing was written", async () => {
    expect(await load("thing", FRESH + since)).toEqual({
      after: [],
      before: [],
      found: false,
      read: [0, 0],
    });
    expect(await load("thing", null)).toEqual({
      after: [],
      before: [],
      found: false,
      read: [0, 0],
    });
  });

  it("reads only the rows that were written since", async () => {
    await db.run(
      "branch",
      "UPDATE thing SET name = 'other' WHERE id = 5; INSERT INTO thing VALUES (0, 'new')",
    );
    // Written, and the same as it was.
    await db.run("branch", "UPDATE thing SET name = name WHERE id = 6");
    expect(await load("thing", FRESH + since)).toEqual({
      after: ["new", "other"],
      before: ["thing 5"],
      found: true,
      read: [2, 3],
    });
  });

  it("says that nothing changed when what was written is the same", async () => {
    await db.run("branch", "UPDATE thing SET name = name WHERE id = 6");
    expect(await load("thing", FRESH + since)).toEqual({
      after: [],
      before: [],
      found: false,
      read: [1, 1],
    });
  });

  it("finds the rows that were deleted without reading the others", async () => {
    await db.run(
      "branch",
      "DELETE FROM thing WHERE id IN (5, 9000); UPDATE thing SET name = 'other' WHERE id = 7",
    );
    expect(await load("thing", FRESH + since)).toEqual({
      after: ["other"],
      before: ["thing 5", "thing 7", "thing 9000"],
      found: true,
      read: [3, 1],
    });
  });

  it("finds a row that was deleted when another one was added, so that both have as many", async () => {
    await db.run("branch", "DELETE FROM thing WHERE id = 5; INSERT INTO thing VALUES (0, 'new')");
    expect(await load("thing", FRESH + since)).toEqual({
      after: ["new"],
      before: ["thing 5"],
      found: true,
      read: [1, 1],
    });
  });

  it.each([
    ["half of them were written", ROWS / 2, [ROWS, ROWS]],
    ["fewer were", ROWS / 2 - 1, [ROWS / 2 - 1, ROWS / 2 - 1]],
  ])("reads all rows once %s or more", async (_title, written, read) => {
    await db.run("branch", `UPDATE thing SET name = 'other' WHERE id <= ${written}`);
    const { after, before, ...rest } = await load("thing", FRESH + since);
    expect(rest).toEqual({ found: true, read });
    expect([after.length, before.length]).toEqual([written, written]);
  });

  it.each([
    ["has one more row", "DELETE FROM thing WHERE id = 5", ""],
    [
      "has one more, and two others are gone",
      "DELETE FROM thing WHERE id = 5",
      "DELETE FROM thing WHERE id >= 9999",
    ],
  ])(
    "compares all rows when a side %s that is older, whatever is said of when it was written",
    async (_title, inStart, inBranch) => {
      await db.run("start", inStart);
      await db.run("branch", `UPDATE thing SET name = 'other' WHERE id = 7; ${inBranch}`);
      const { after, before, found } = await load("thing", FRESH + since);
      expect(found).toBe(true);
      expect(after).toEqual(["other", "thing 5"]);
      expect(before).toEqual([
        ...(inBranch ? ["thing 10000"] : []),
        "thing 7",
        ...(inBranch ? ["thing 9999"] : []),
      ]);
    },
  );

  it("takes a merge back by reading each row a few times, however many there are", async () => {
    await withClients(server.url, [db.names.base], async (client) => {
      const change = changeOf(findTable(await readCatalog(client), "thing"), 0);
      const { added, gone, table } = change;
      const half = ROWS / 2;
      await createRows(client, table, [gone, added]);
      await client.query(`INSERT INTO ${gone} (id, name) SELECT id, name FROM public.thing WHERE id <= ${half};
        INSERT INTO ${added} (id, name) SELECT id, 'before' FROM public.thing WHERE id > ${half}; ANALYZE ${gone}; ANALYZE ${added}`);
      // As if there are many more rows than it has memory for.
      await client.query("SET work_mem = 64");
      await client.query("BEGIN");
      // Somebody wrote to none of the first half.
      expect(await changedSince(client, change)).toHaveLength(half);
      expect(await replaceRows(client, table, [gone, added], added)).toEqual({
        added: half,
        gone: ROWS,
      });
      const { rows } = await client.query<{ read: number }>(
        "SELECT sum(pg_stat_get_xact_tuples_returned(name::regclass))::int AS read FROM unnest($1::text[]) name",
        [[added, gone, "public.thing"]],
      );
      expect(rows[0].read).toBeLessThan(15 * ROWS);
      await client.query("ROLLBACK");
    });
  });

  it("says what went wrong first when a table can't be read", async () => {
    await db.run(
      "branch",
      "UPDATE thing SET name = 'other' WHERE id = 5; ALTER TABLE thing RENAME TO moved",
    );
    await expect(load("thing", FRESH + since)).rejects.toThrow(
      'relation "public.thing" does not exist',
    );
    await db.run("branch", "ALTER TABLE moved RENAME TO thing");
    await db.run("start", "ALTER TABLE thing RENAME COLUMN name TO title");
    await expect(load("thing", FRESH + since)).rejects.toThrow('column "name" does not exist');
  });

  it("reads only the groups of rows that differ when it can't tell when they were written", async () => {
    await db.run(
      "branch",
      "DELETE FROM thing WHERE id = 5; UPDATE thing SET name = 'other' WHERE id = 9000",
    );
    const { read, ...rest } = await load("thing", null);
    expect(rest).toEqual({ after: ["other"], before: ["thing 5", "thing 9000"], found: true });
    expect(Math.max(...read)).toBeLessThan(ROWS / 10);
    expect(Math.min(...read)).toBeGreaterThan(0);
  });

  it("finds a group of which nothing is left, or that was not there", async () => {
    await db.run("branch", "DELETE FROM thing WHERE id > 5");
    await db.run("start", "DELETE FROM thing WHERE id < 5");
    expect(await load("thing", null)).toMatchObject({
      after: ["thing 1", "thing 2", "thing 3", "thing 4"],
      found: true,
    });
    await db.run("branch", "TRUNCATE thing");
    expect((await load("thing", null)).before).toHaveLength(ROWS - 4);
  });

  it("compares the rows of a table without a key by how many there are of each", async () => {
    await db.run(
      "branch",
      "INSERT INTO line VALUES ('line 5'), ('new'); DELETE FROM line WHERE name = 'line 7'",
    );
    expect(await load("line", FRESH + since)).toEqual({
      after: ["line 5", "line 5", "new"],
      before: ["line 5", "line 7"],
      found: true,
      read: [ROWS, ROWS + 1],
    });
  });
});

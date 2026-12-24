import { describe, expect, it, vi } from "vitest";

import {
  bucketRowHashes,
  computeDataDiff,
  DATA_DIFF_CANCELLED,
  type DataDiffProgress,
  type DataDiffTableRef,
  fetchRowDiffPage,
  fingerprintSql,
  keysetPageSql,
  pinSession,
  quoteIdent,
  rollupTotals,
  rowPageSql,
  sameKey,
  sharedColumns,
  type TableDataDiff,
  tableKey,
} from "./data-diff";
import type { PgConnector, SqlClient } from "./pg-ports";
import { dataDiffSummaryLine } from "./promote-presentation";
import { listDifferingRows, readRow } from "./table-rows";
import { interceptQueries } from "./testing/fake-pg";

// ---------------------------------------------------------------------------
// Fake: a two-database server that answers exactly the SQL the engine emits.
// ---------------------------------------------------------------------------

interface FakeTable {
  columns: string[];
  /** What a column's default gave the rows that were there when it was added, as text. */
  given?: Record<string, string>;
  /** The columns with JSON in them. */
  json?: string[];
  pk: string[];
  ref: DataDiffTableRef;
  /** Column → text value (null for SQL NULL). */
  rows: Array<Record<string, string | null>>;
}

function djb2(text: string): number {
  let hash = 5381;
  for (let i = 0; i < text.length; i++) {
    hash = ((hash << 5) + hash + (text.codePointAt(i) ?? 0)) >>> 0;
  }
  return hash;
}

function pkOf(table: FakeTable, row: Record<string, string | null>): string[] {
  return table.pk.map((column) => String(row[column]));
}

function pkGreater(a: string[], b: string[]): boolean {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return a[i] > b[i];
    }
  }
  return false;
}

class FakeDataPg implements PgConnector {
  dbs = new Map<string, FakeTable[]>();
  sqlLog: Array<{ db: string; sql: string }> = [];

  addTable(db: string, table: FakeTable): void {
    const tables = this.dbs.get(db) ?? [];
    tables.push(table);
    this.dbs.set(db, tables);
  }

  withClient<T>(database: string, fn: (client: SqlClient) => Promise<T>): Promise<T> {
    if (!this.dbs.has(database)) {
      this.dbs.set(database, []);
    }
    const client: SqlClient = {
      query: <R extends Record<string, unknown>>(text: string, values?: unknown[]) =>
        Promise.resolve(this.run(database, text, values) as { rows: R[] }),
    };
    return fn(client);
  }

  private table(db: string, sql: string): FakeTable {
    const match = sql.match(/FROM "([^"]+)"\."([^"]+)"/);
    if (!match) {
      throw new Error(`fake: no table in: ${sql}`);
    }
    const table = this.dbs.get(db)?.find((t) => t.ref.schema === match[1] && t.ref.table === match[2]);
    if (!table) {
      throw new Error(`fake: unknown table ${match[1]}.${match[2]} in ${db}`);
    }
    return table;
  }

  /** Hashes a row as `sql` does: by its columns, and by whether it has a value of its own in one of the new ones. */
  private rowHasher(sql: string): ((row: Record<string, string | null>) => string) | null {
    const [, list] = sql.match(/ROW\((.*?)\)::text\)(?:,| AS)/) ?? [];
    if (list === undefined) {
      return null;
    }
    const [plain, tests = ""] = list.split(", CASE WHEN ");
    const columns = [...plain.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
    const hasOwn = (row: Record<string, string | null>) =>
      tests.split(" OR ").some((test) => test !== "" && this.isOwnValue(row, test)) || null;
    return (row) => String(djb2(JSON.stringify([...columns.map((column) => row[column]), hasOwn(row)])));
  }

  private isOwnValue(row: Record<string, string | null>, test: string): boolean {
    const [, column, given] = test.match(/"([^"]+)"::text IS DISTINCT FROM (?:NULL|'([^']*)'::text)/) ?? [];
    return row[column] !== (given ?? null);
  }

  private run(db: string, sql: string, values?: unknown[]): { rows: Record<string, unknown>[] } {
    this.sqlLog.push({ db, sql });

    if (sql.startsWith("SET ")) {
      return { rows: [] };
    }
    if (sql.startsWith("SELECT n.nspname AS schema, c.relname AS name")) {
      const tables = this.dbs.get(db) ?? [];
      return { rows: tables.map((t) => ({ name: t.ref.table, schema: t.ref.schema })) };
    }
    if (sql.includes("a.attmissingval")) {
      const columns = (this.dbs.get(db) ?? []).flatMap(({ ref, columns: names, given = {} }) =>
        names.map((name) => ({ given: name in given ? `'${given[name]}'::text` : null, name, schema: ref.schema, tbl: ref.table }))
      );
      return { rows: columns };
    }
    if (sql.startsWith("SELECT n.nspname AS schema, c.relname AS tbl")) {
      const tables = this.dbs.get(db) ?? [];
      const columns = (t: FakeTable) => (sql.includes("'jsonb'::regtype") ? (t.json ?? []) : t.columns);
      const names = sql.includes("FROM pg_index") ? (t: FakeTable) => t.pk : columns;
      return { rows: tables.flatMap((t) => names(t).map((name) => ({ name, schema: t.ref.schema, tbl: t.ref.table }))) };
    }
    if (sql.startsWith("SELECT count(*)::text AS n")) {
      const table = this.table(db, sql);
      const hash = this.rowHasher(sql);
      const fp = hash === null ? "0" : String(table.rows.reduce((sum, row) => sum + djb2(hash(row)), 0));
      return { rows: [{ fp, n: String(table.rows.length) }] };
    }
    if (sql.includes(" AS h FROM ")) {
      const table = this.table(db, sql);
      const hash = this.rowHasher(sql);
      const limit = Number(sql.match(/LIMIT (\d+)\)/)?.[1]);
      const cursor = sql.includes("WHERE") ? (values as string[]) : null;
      const sorted = [...table.rows].sort((a, b) => (pkGreater(pkOf(table, a), pkOf(table, b)) ? 1 : -1));
      const page = sorted.filter((row) => cursor === null || pkGreater(pkOf(table, row), cursor)).slice(0, limit);
      return {
        rows: page.map((row) => ({
          ...Object.fromEntries(pkOf(table, row).map((value, i) => [`k${i}`, value])),
          h: hash?.(row),
        })),
      };
    }
    if (sql.includes(") IN (")) {
      const table = this.table(db, sql);
      const wanted = new Set<string>();
      const flat = values as string[];
      for (let i = 0; i < flat.length; i += table.pk.length) {
        wanted.add(JSON.stringify(flat.slice(i, i + table.pk.length)));
      }
      const valueColumns = [...sql.matchAll(/(?:CASE WHEN )?"([^"]+)"::text[^,]*? AS v\d+/g)];
      const rows = table.rows
        .filter((row) => wanted.has(JSON.stringify(pkOf(table, row))))
        .map((row) => ({
          ...Object.fromEntries(pkOf(table, row).map((value, i) => [`k${i}`, value])),
          ...Object.fromEntries(
            valueColumns.map(([read, column], i) => [
              `v${i}`,
              read.startsWith("CASE") ? (this.isOwnValue(row, read) ? "own" : null) : (row[column] ?? null),
            ])
          ),
        }));
      return { rows };
    }
    throw new Error(`fake: unhandled SQL: ${sql}`);
  }
}

const REF = { schema: "public", table: "users" };

function usersTable(rows: Array<Record<string, string | null>>, overrides: Partial<FakeTable> = {}): FakeTable {
  return { columns: ["id", "email", "name"], pk: ["id"], ref: REF, rows, ...overrides };
}

function userRow(id: string, email: string, name: string | null): Record<string, string | null> {
  return { email, id, name };
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

describe("quoteIdent", () => {
  it("double-quotes and escapes embedded quotes", () => {
    expect(quoteIdent("users")).toBe('"users"');
    expect(quoteIdent('we"ird')).toBe('"we""ird"');
  });
});

describe("sharedColumns", () => {
  it("intersects by name in base order", () => {
    expect(sharedColumns(["a", "b", "c"], ["c", "a", "x"])).toEqual(["a", "c"]);
    expect(sharedColumns(["a"], [])).toEqual([]);
  });
});

describe("SQL builders", () => {
  it("fingerprintSql hashes the values, order-independently", () => {
    expect(fingerprintSql(REF, ['"id"', '"email"'])).toBe(
      'SELECT count(*)::text AS n, coalesce(sum((\'x\' || substr(md5(ROW("id", "email")::text), 1, 16))::bit(64)::bigint), 0)::text AS fp' +
        ' FROM "public"."users"'
    );
  });

  it("fingerprintSql with no values degrades to a bare count", () => {
    expect(fingerprintSql(REF, [])).toBe(`SELECT count(*)::text AS n, '0' AS fp FROM "public"."users"`);
  });

  it("keysetPageSql pages by composite PK with a row-wise cursor, and hashes the rows of the page only", () => {
    expect(keysetPageSql(REF, ["a", "b"], ['"a"', '"b"', '"v"'], true, 100)).toBe(
      'SELECT "a"::text AS k0, "b"::text AS k1, md5(ROW("a", "b", "v")::text) AS h FROM' +
        ' (SELECT * FROM "public"."users" WHERE ("a", "b") > ($1, $2) ORDER BY "a", "b" LIMIT 100) AS page ORDER BY "a", "b"'
    );
    expect(keysetPageSql(REF, ["id"], ['"id"'], false, 5)).toBe(
      'SELECT "id"::text AS k0, md5(ROW("id")::text) AS h FROM (SELECT * FROM "public"."users" ORDER BY "id" LIMIT 5) AS page ORDER BY "id"'
    );
  });

  it("rowPageSql parameterizes every PK tuple", () => {
    expect(rowPageSql(REF, ["a", "b"], ["v"], 2)).toBe(
      'SELECT "a"::text AS k0, "b"::text AS k1, "v"::text AS v0 FROM "public"."users"' +
        ' WHERE ("a", "b") IN (($1, $2), ($3, $4)) ORDER BY "a", "b"'
    );
    expect(rowPageSql(REF, ["id"], ["v"], 1, (column) => `length("${column}")`)).toContain('length("v") AS v0');
  });
});

describe("bucketRowHashes", () => {
  it("buckets added / changed / removed", () => {
    const base = new Map([
      ["[1]", "h1"],
      ["[2]", "h2"],
    ]);
    const worktree = new Map([
      ["[2]", "h2-changed"],
      ["[3]", "h3"],
    ]);
    expect(bucketRowHashes(base, worktree)).toEqual({ added: ["[3]"], changed: ["[2]"], removed: ["[1]"] });
  });

  it("handles empty sides", () => {
    expect(bucketRowHashes(new Map(), new Map())).toEqual({ added: [], changed: [], removed: [] });
  });
});

describe("rollupTotals", () => {
  const table = (overrides: Partial<TableDataDiff>): TableDataDiff => ({
    columnsOnlyInBase: [],
    columnsOnlyInWorktree: [],
    counts: null,
    mode: "counts-only",
    pk: null,
    ref: REF,
    rowCount: { base: 0, worktree: 0 },
    status: "identical",
    truncated: false,
    ...overrides,
  });

  it("sums buckets and counts a dropped table's rows as lost", () => {
    const totals = rollupTotals([
      table({ counts: { added: 5, changed: 2, removed: 3 }, mode: "rows", status: "differs" }),
      table({ counts: { added: 7, changed: 0, removed: 0 }, status: "new" }),
      table({ rowCount: { base: 40, worktree: null }, status: "dropped" }),
      table({ rowCount: { base: null, worktree: null }, status: "dropped" }),
      // Not compared row by row, so nothing says that they are lost.
      table({ mode: "too-large", rowCount: { base: 1000, worktree: 900 }, status: "differs" }),
      table({}),
    ]);
    expect(totals).toEqual({ addedRows: 12, baseRowsLost: 43, changedRows: 2, removedRows: 3, tablesDiffering: 5 });
  });
});

describe("sameKey", () => {
  it("wants the same columns in the same order, and at least one", () => {
    expect(sameKey(["org", "user"], ["org", "user"])).toBe(true);
    expect(sameKey(["org", "user"], ["org", "id"])).toBe(false);
    expect(sameKey(["org", "user"], ["user", "org"])).toBe(false);
    expect(sameKey(["org"], ["org", "user"])).toBe(false);
    expect(sameKey(["org", "user"], ["org"])).toBe(false);
    expect(sameKey([], [])).toBe(false);
  });
});

describe("dataDiffSummaryLine", () => {
  const diff = (tablesDiffering: number, baseRowsLost: number) => ({
    computedAt: "2026-01-01T00:00:00.000Z",
    tables: [],
    totals: { addedRows: 0, baseRowsLost, changedRows: 0, removedRows: 0, tablesDiffering },
  });

  it("reads green / amber / red by severity", () => {
    expect(dataDiffSummaryLine(diff(0, 0))).toEqual({ text: "Data: identical to base", tone: "green" });
    expect(dataDiffSummaryLine(diff(1, 0))).toEqual({ text: "Data: 1 table differs", tone: "amber" });
    expect(dataDiffSummaryLine(diff(5, 300))).toEqual({
      text: "Data: 5 tables differ · 300 base rows will be lost",
      tone: "red",
    });
    expect(dataDiffSummaryLine(diff(2, 1)).text).toBe("Data: 2 tables differ · 1 base row will be lost");
    expect(dataDiffSummaryLine(diff(2, 1234)).text).toBe("Data: 2 tables differ · 1,234 base rows will be lost");
  });

  it("counts the rows of the base that get other values, which is no loss for sure", () => {
    const changed = (tablesDiffering: number, baseRowsLost: number, changedRows: number) => {
      const { totals, ...rest } = diff(tablesDiffering, baseRowsLost);
      return dataDiffSummaryLine({ ...rest, totals: { ...totals, changedRows } });
    };
    expect(changed(1, 0, 1)).toEqual({ text: "Data: 1 table differs · 1 base row will be overwritten", tone: "amber" });
    expect(changed(2, 3, 1200)).toEqual({
      text: "Data: 2 tables differ · 1,200 base rows will be overwritten · 3 base rows will be lost",
      tone: "red",
    });
  });

  const table = (name: string, fields: Partial<TableDataDiff>): TableDataDiff => ({
    columnsOnlyInBase: [],
    columnsOnlyInWorktree: [],
    counts: null,
    mode: "counts-only",
    pk: null,
    ref: { schema: "public", table: name },
    rowCount: { base: 2, worktree: 2 },
    status: "identical",
    truncated: false,
    ...fields,
  });

  it("never calls the data identical when the base has a column the worktree lacks", () => {
    expect(dataDiffSummaryLine({ ...diff(0, 0), tables: [table("users", { columnsOnlyInBase: ["legacy"] })] })).toEqual({
      text: "Data: rows match in the columns both have · base columns lost: users.legacy",
      tone: "red",
    });
  });

  it("names the tables whose rows could not be counted, instead of calling them safe", () => {
    const tables = [
      table("events", { ref: { schema: "log", table: "events" }, status: "differs" }),
      table("visits", { status: "differs" }),
      table("users", { counts: { added: 1, changed: 0, removed: 0 }, status: "differs" }),
    ];
    expect(dataDiffSummaryLine({ ...diff(2, 0), tables })).toEqual({
      text: "Data: 2 tables differ · not counted: rows of log.events, visits",
      tone: "red",
    });
  });
});

// ---------------------------------------------------------------------------
// Engine orchestration against the fake
// ---------------------------------------------------------------------------

describe("computeDataDiff", () => {
  it("short-circuits identical tables without scanning rows", async () => {
    const pg = new FakeDataPg();
    const rows = [userRow("1", "a@x.com", "A"), userRow("2", "b@x.com", "B")];
    pg.addTable("base", usersTable(rows));
    pg.addTable("wt", usersTable(rows.map((r) => ({ ...r }))));

    const { detail, summary } = await computeDataDiff(pg, "base", "wt");
    expect(summary.tables).toHaveLength(1);
    expect(summary.tables[0]).toMatchObject({ mode: "counts-only", status: "identical" });
    expect(summary.totals.tablesDiffering).toBe(0);
    expect(detail).toEqual({});
    expect(pg.sqlLog.some((entry) => entry.sql.includes(" AS h FROM "))).toBe(false);
  });

  it("does not hash a table twice when the number of rows already differs", async () => {
    const pg = new FakeDataPg();
    pg.addTable("base", usersTable([userRow("1", "a@x.com", "A"), userRow("2", "b@x.com", "B")]));
    pg.addTable("wt", usersTable([userRow("1", "a@x.com", "A")]));

    const { summary } = await computeDataDiff(pg, "base", "wt");
    expect(summary.tables[0]).toMatchObject({ counts: { added: 0, changed: 0, removed: 1 }, rowCount: { base: 2, worktree: 1 } });
    const hashing = pg.sqlLog.filter(({ sql }) => sql.includes("md5("));
    expect(hashing).toHaveLength(2);
    expect(hashing.every(({ sql }) => sql.includes(" AS h FROM "))).toBe(true);
  });

  it("hashes a JSON column by itself, on both sides also when only one has JSON in it", async () => {
    const pg = new FakeDataPg();
    pg.addTable("base", usersTable([userRow("1", "a@x.com", "{}")]));
    pg.addTable("wt", usersTable([userRow("1", "a@x.com", "[]")], { json: ["name"] }));

    const { summary } = await computeDataDiff(pg, "base", "wt");
    expect(summary.tables[0].counts).toEqual({ added: 0, changed: 1, removed: 0 });
    const hashing = pg.sqlLog.filter(({ sql }) => sql.includes("md5("));
    expect(hashing).toHaveLength(4);
    expect(hashing.every(({ sql }) => sql.includes('ROW("id", "email", md5("name"::text))::text'))).toBe(true);
  });

  it("buckets added, changed, and removed rows with drill-down detail", async () => {
    const pg = new FakeDataPg();
    pg.addTable("base", usersTable([userRow("1", "a@x.com", "A"), userRow("2", "b@x.com", "Bob"), userRow("3", "c@x.com", "C")]));
    pg.addTable("wt", usersTable([userRow("1", "a@x.com", "A"), userRow("2", "b@x.com", "Robert"), userRow("4", "d@x.com", "D")]));

    const { detail, summary } = await computeDataDiff(pg, "base", "wt");
    const users = summary.tables[0];
    expect(users).toMatchObject({
      counts: { added: 1, changed: 1, removed: 1 },
      mode: "rows",
      pk: ["id"],
      rowCount: { base: 3, worktree: 3 },
      status: "differs",
      truncated: false,
    });
    expect(summary.totals).toEqual({ addedRows: 1, baseRowsLost: 1, changedRows: 1, removedRows: 1, tablesDiffering: 1 });
    expect(detail[tableKey(REF)]).toMatchObject({ added: [["4"]], changed: [["2"]], removed: [["3"]] });
  });

  it("falls back to counts-only when there is no usable primary key", async () => {
    const pg = new FakeDataPg();
    pg.addTable("base", usersTable([userRow("1", "a@x.com", "A")], { pk: [] }));
    pg.addTable("wt", usersTable([userRow("1", "a@x.com", "Changed")], { pk: [] }));

    const { detail, summary } = await computeDataDiff(pg, "base", "wt");
    expect(summary.tables[0]).toMatchObject({ counts: null, mode: "counts-only", pk: null, status: "differs" });
    expect(detail).toEqual({});
  });

  it("reports new and dropped tables and counts dropped rows as lost", async () => {
    const pg = new FakeDataPg();
    pg.addTable("base", { columns: ["id"], pk: ["id"], ref: { schema: "public", table: "audit_log" }, rows: [{ id: "1" }, { id: "2" }] });
    pg.addTable("wt", { columns: ["id"], pk: ["id"], ref: { schema: "public", table: "avatars" }, rows: [{ id: "1" }] });

    const { summary } = await computeDataDiff(pg, "base", "wt");
    const byTable = Object.fromEntries(summary.tables.map((t) => [t.ref.table, t]));
    expect(byTable.avatars).toMatchObject({
      counts: { added: 1, changed: 0, removed: 0 },
      rowCount: { base: null, worktree: 1 },
      status: "new",
    });
    expect(byTable.audit_log).toMatchObject({ counts: null, rowCount: { base: 2, worktree: null }, status: "dropped" });
    expect(summary.totals.baseRowsLost).toBe(2);
    expect(summary.totals.addedRows).toBe(1);
  });

  it("excludes migration bookkeeping tables in any schema", async () => {
    const pg = new FakeDataPg();
    pg.addTable("base", { columns: ["id"], pk: ["id"], ref: { schema: "public", table: "_prisma_migrations" }, rows: [{ id: "1" }] });
    pg.addTable("base", { columns: ["id"], pk: ["id"], ref: { schema: "drizzle", table: "__drizzle_migrations" }, rows: [] });
    pg.addTable("wt", { columns: ["id"], pk: ["id"], ref: { schema: "public", table: "_prisma_migrations" }, rows: [] });

    const { summary } = await computeDataDiff(pg, "base", "wt");
    expect(summary.tables).toEqual([]);
  });

  it("excludes Prisma 8's own tables, but not one of yours with such a name", async () => {
    const pg = new FakeDataPg();
    for (const ref of [
      { schema: "prisma", table: "config" },
      { schema: "prisma", table: "contract" },
      { schema: "prisma", table: "ledger" },
      { schema: "prisma", table: "signatures" },
      { schema: "public", table: "ledger" },
    ]) {
      pg.addTable("wt", usersTable([], { ref }));
    }
    const { summary } = await computeDataDiff(pg, "base", "wt");
    expect(summary.tables.map((table) => table.ref)).toEqual([{ schema: "public", table: "ledger" }]);
  });

  it("compares one table when asked for one", async () => {
    const pg = new FakeDataPg();
    const orders = { schema: "public", table: "orders" };
    for (const db of ["base", "wt"]) {
      pg.addTable(db, usersTable([userRow("1", `${db}@x.com`, "A")]));
      pg.addTable(db, usersTable([userRow("1", `${db}@x.com`, "A")], { ref: orders }));
    }
    const { summary } = await computeDataDiff(pg, "base", "wt", { only: orders });
    expect(summary.tables.map((table) => table.ref)).toEqual([orders]);
    expect(pg.sqlLog.some((entry) => entry.sql.includes('"users"'))).toBe(false);
  });

  it("hashes only shared columns and reports column drift", async () => {
    const pg = new FakeDataPg();
    pg.addTable("base", usersTable([userRow("1", "a@x.com", "A")]));
    // The worktree added a nullable column (pending migration) — same shared content.
    pg.addTable("wt", {
      columns: ["id", "email", "name", "avatar_id"],
      pk: ["id"],
      ref: REF,
      rows: [{ ...userRow("1", "a@x.com", "A"), avatar_id: null }],
    });

    const { summary } = await computeDataDiff(pg, "base", "wt");
    expect(summary.tables[0]).toMatchObject({ columnsOnlyInBase: [], columnsOnlyInWorktree: ["avatar_id"], status: "identical" });
  });

  it("counts a row as changed by the value it has in a column only the worktree has", async () => {
    const pg = new FakeDataPg();
    const rows = ["1", "2", "3", "4"].map((id) => userRow(id, `${id}@x.com`, "A"));
    pg.addTable("base", usersTable(rows));
    pg.addTable("wt", {
      ...usersTable(rows.map((row, i) => ({ ...row, coupon: i === 0 ? "SAVE10" : null, paid: ["f", "t", null, "f"][i] }))),
      columns: ["id", "email", "name", "coupon", "paid"],
      // Every row got this when the column was added: only the second and the third have something else since.
      given: { paid: "f" },
    });

    const { detail, summary } = await computeDataDiff(pg, "base", "wt");
    expect(summary.tables[0]).toMatchObject({ counts: { added: 0, changed: 3, removed: 0 }, mode: "rows", status: "differs" });
    expect(summary.totals).toMatchObject({ changedRows: 3, tablesDiffering: 1 });
    expect(detail[tableKey(REF)].changed).toEqual([["1"], ["2"], ["3"]]);
    expect(await listDifferingRows(pg, "base", "wt", summary.tables[0], { detail, limit: 10 })).toEqual([
      { change: "changed", columns: ["coupon"], pk: { id: "1" } },
      { change: "changed", columns: ["paid"], pk: { id: "2" } },
      { change: "changed", columns: ["paid"], pk: { id: "3" } },
    ]);
  });

  it("tells columns apart on a table that has none on one side, or on both", async () => {
    const pg = new FakeDataPg();
    for (const [db, columns] of [
      ["base", []],
      ["wt", ["id"]],
    ] as const) {
      pg.addTable(db, { columns: [], pk: [], ref: { schema: "public", table: "bare" }, rows: [] });
      pg.addTable(db, { columns: [...columns], pk: [], ref: REF, rows: [] });
    }
    const { summary } = await computeDataDiff(pg, "base", "wt");
    expect(summary.tables.map(({ columnsOnlyInWorktree, ref }) => [ref.table, columnsOnlyInWorktree])).toEqual([
      ["bare", []],
      ["users", ["id"]],
    ]);
  });

  it("skips the row diff above the row cap", async () => {
    const pg = new FakeDataPg();
    pg.addTable("base", usersTable([userRow("1", "a@x.com", "A"), userRow("2", "b@x.com", "B")]));
    pg.addTable("wt", usersTable([userRow("1", "a@x.com", "A")]));

    const { detail, summary } = await computeDataDiff(pg, "base", "wt", { rowDiffCap: 1 });
    expect(summary.tables[0]).toMatchObject({ counts: null, mode: "too-large", status: "differs" });
    expect(detail).toEqual({});
    // Whichever side is the larger one, and not at the cap itself.
    expect((await computeDataDiff(pg, "wt", "base", { rowDiffCap: 1 })).summary.tables[0].mode).toBe("too-large");
    expect((await computeDataDiff(pg, "base", "wt", { rowDiffCap: 2 })).summary.tables[0].mode).toBe("rows");
    expect((await computeDataDiff(pg, "wt", "base", { rowDiffCap: 2 })).summary.tables[0].mode).toBe("rows");
  });

  it("never calls tables without a common column identical, or matches their rows", async () => {
    const pg = new FakeDataPg();
    pg.addTable("base", { columns: ["a"], pk: [], ref: REF, rows: [{ a: "1" }] });
    pg.addTable("wt", { columns: ["b"], pk: [], ref: REF, rows: [{ b: "1" }] });
    // Postgres also has tables without any column.
    const bare = { ...REF, table: "zz_bare" };
    pg.addTable("base", { columns: [], pk: [], ref: bare, rows: [{}] });
    pg.addTable("wt", { columns: [], pk: [], ref: bare, rows: [{}] });
    const { detail, summary } = await computeDataDiff(pg, "base", "wt");
    expect(summary.tables).toMatchObject([
      { columnsOnlyInBase: ["a"], columnsOnlyInWorktree: ["b"], mode: "counts-only", ref: REF, status: "differs" },
      { columnsOnlyInBase: [], columnsOnlyInWorktree: [], mode: "counts-only", ref: bare, status: "differs" },
    ]);
    expect(detail).toEqual({});
  });

  it("caps drill-down PK lists and flags truncation while counts stay exact", async () => {
    const pg = new FakeDataPg();
    pg.addTable("base", usersTable([]));
    pg.addTable("wt", usersTable([userRow("1", "a@x.com", "A"), userRow("2", "b@x.com", "B"), userRow("3", "c@x.com", "C")]));

    const { detail, summary } = await computeDataDiff(pg, "base", "wt", { pkListCap: 2 });
    expect(summary.tables[0]).toMatchObject({ counts: { added: 3, changed: 0, removed: 0 }, truncated: true });
    expect(detail[tableKey(REF)]?.added).toEqual([["1"], ["2"]]);
    // A list that just fits is whole, and each of the three can be cut.
    expect((await computeDataDiff(pg, "base", "wt", { pkListCap: 3 })).summary.tables[0].truncated).toBe(false);
    expect((await computeDataDiff(pg, "wt", "base", { pkListCap: 2 })).summary.tables[0].truncated).toBe(true);
    expect((await computeDataDiff(pg, "wt", "base", { pkListCap: 3 })).summary.tables[0].truncated).toBe(false);
    const [table] = pg.dbs.get("wt") as FakeTable[];
    pg.addTable("renamed", { ...table, rows: table.rows.map((row) => ({ ...row, name: "Z" })) });
    expect((await computeDataDiff(pg, "wt", "renamed", { pkListCap: 2 })).summary.tables[0].truncated).toBe(true);
    expect((await computeDataDiff(pg, "wt", "renamed", { pkListCap: 3 })).summary.tables[0].truncated).toBe(false);
  });

  it("paginates the row-hash scan across keyset batches", async () => {
    const pg = new FakeDataPg();
    const rows = [userRow("1", "a@x.com", "A"), userRow("2", "b@x.com", "B"), userRow("3", "c@x.com", "C")];
    pg.addTable("base", usersTable(rows));
    pg.addTable("wt", usersTable([rows[0], { ...rows[1], name: "B2" }, rows[2]]));

    const { summary } = await computeDataDiff(pg, "base", "wt", { batchSize: 1 });
    expect(summary.tables[0].counts).toEqual({ added: 0, changed: 1, removed: 0 });
    // 4 pages per side (3 full + 1 short) — the scan really paged.
    expect(pg.sqlLog.filter((entry) => entry.sql.includes(" AS h FROM ")).length).toBeGreaterThanOrEqual(8);
  });

  it("aborts between steps with the cancellation error", async () => {
    const pg = new FakeDataPg();
    pg.addTable("base", usersTable([userRow("1", "a@x.com", "A")]));
    pg.addTable("wt", usersTable([userRow("1", "a@x.com", "B")]));
    const controller = new AbortController();
    controller.abort();

    await expect(computeDataDiff(pg, "base", "wt", { signal: controller.signal })).rejects.toThrow(DATA_DIFF_CANCELLED);
  });

  it("stops at the next table or page once it is aborted", async () => {
    const run = async (abortAt: (sql: string) => boolean): Promise<string[]> => {
      const pg = new FakeDataPg();
      const rows = ["1", "2", "3"].map((id) => userRow(id, "a@x.com", "A"));
      pg.addTable("base", usersTable(rows));
      pg.addTable("wt", usersTable(rows.map((row) => ({ ...row, name: "B" }))));
      for (const table of ["new_1", "new_2"]) {
        pg.addTable("wt", { columns: ["id"], pk: ["id"], ref: { schema: "public", table }, rows: [] });
      }
      const controller = new AbortController();
      const connector = interceptQueries(pg, async (query, text, values) => {
        const result = await query(text, values);
        if (abortAt(text)) {
          controller.abort();
        }
        return result;
      });
      await expect(computeDataDiff(connector, "base", "wt", { batchSize: 1, signal: controller.signal })).rejects.toThrow(
        DATA_DIFF_CANCELLED
      );
      return pg.sqlLog.map(({ sql }) => sql).filter((sql) => !sql.startsWith("SET ") && !sql.includes("pg_class"));
    };
    expect(await run((sql) => sql.includes('"new_1"'))).toHaveLength(1);
    expect((await run((sql) => sql.includes('"new_2"'))).some((sql) => sql.includes('"users"'))).toBe(false);
    // Of the three pages of each side only the first is read.
    expect((await run((sql) => sql.includes(" AS h FROM "))).filter((sql) => sql.includes(" AS h FROM ")).length).toBeLessThanOrEqual(3);
  });

  it("counts the tables as it goes, and lists the ones that differ first, by name", async () => {
    const pg = new FakeDataPg();
    const table = (name: string, rows: string[], schema = "public"): FakeTable => ({
      columns: ["id"],
      pk: [],
      ref: { schema, table: name },
      rows: rows.map((id) => ({ id })),
    });
    pg.addTable("base", table("zebra", ["1"]));
    pg.addTable("base", table("lost", ["1"]));
    pg.addTable("base", table("apple", ["1"]));
    pg.addTable("base", table("same", ["1"], "audit"));
    pg.addTable("wt", table("zebra", ["1"]));
    pg.addTable("wt", table("added", ["1"], "sales"));
    pg.addTable("wt", table("apple", ["2"]));
    pg.addTable("wt", table("same", ["1"], "audit"));
    const progress: DataDiffProgress[] = [];
    const { summary } = await computeDataDiff(pg, "base", "wt", { onProgress: (event) => progress.push(event) });
    expect(progress).toEqual([
      { phase: "enumerate", tablesDone: 0, tablesTotal: 0 },
      ...["added", "lost", "zebra", "apple", "same"].map((name, i) => ({
        phase: "fingerprint",
        table: name,
        tablesDone: i,
        tablesTotal: 5,
      })),
    ]);
    expect(summary.tables.map(({ ref, status }) => `${ref.schema}.${ref.table} ${status}`)).toEqual([
      "public.apple differs",
      "public.lost dropped",
      "sales.added new",
      "audit.same identical",
      "public.zebra identical",
    ]);
    expect(summary.tables.map(({ truncated }) => truncated)).toEqual([false, false, false, false, false]);
  });

  it("rejects unsafe database names before touching the server", async () => {
    const pg = new FakeDataPg();
    await expect(computeDataDiff(pg, 'bad"db', "wt")).rejects.toThrow(/invalid baseDbName/);
    await expect(computeDataDiff(pg, "base", "wt;drop")).rejects.toThrow(/invalid worktreeDbName/);
    expect(pg.sqlLog).toEqual([]);
  });

  it("reports progress through the phases", async () => {
    const pg = new FakeDataPg();
    pg.addTable("base", usersTable([userRow("1", "a@x.com", "A")]));
    pg.addTable("wt", usersTable([userRow("1", "a@x.com", "B")]));
    const phases: DataDiffProgress["phase"][] = [];

    await computeDataDiff(pg, "base", "wt", { onProgress: (progress) => phases.push(progress.phase) });
    expect(phases).toEqual(["enumerate", "fingerprint", "rows"]);
  });

  it("goes on when the server can't tell whether its client is still there", async () => {
    const query = vi.fn((sql: string) =>
      sql.includes("client_connection_check_interval") ? Promise.reject(new Error("must be set to 0")) : Promise.resolve({ rows: [] })
    );
    await expect(pinSession({ query })).resolves.toBeUndefined();
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("pins each session in one round trip and batches catalog metadata per side", async () => {
    const pg = new FakeDataPg();
    pg.addTable("base", usersTable([userRow("1", "a@x.com", "A")]));
    pg.addTable("wt", usersTable([userRow("1", "a@x.com", "A")]));

    await computeDataDiff(pg, "base", "wt");
    const pins = pg.sqlLog.filter((entry) => entry.sql.includes("; SET "));
    expect(pins).toHaveLength(2);
    // 4 catalog queries per side (tables, all columns, all PKs, JSON columns) — none per table.
    const catalog = pg.sqlLog.filter((entry) => entry.sql.startsWith("SELECT n.nspname AS schema"));
    expect(catalog).toHaveLength(8);
  });
});

const AVATARS = { schema: "public", table: "avatars" };
const AUDIT = { schema: "public", table: "audit_log" };

/** Two databases with a table that differs, and one that only one of them has each. */
function seededRows(): FakeDataPg {
  const pg = new FakeDataPg();
  const users = usersTable([]);
  pg.addTable("base", { ...users, rows: ["1", "2", "3", "4"].map((id) => userRow(id, `${id}@x.com`, "A")) });
  pg.addTable("wt", {
    ...users,
    columns: [...users.columns, "status"],
    rows: [
      { ...userRow("1", "1@x.com", "B"), status: "paid" },
      { ...userRow("2", "new@x.com", "B"), status: null },
      { ...userRow("9", "9@x.com", null), status: "open" },
    ],
  });
  const avatars = ["1", "2"].map((id) => ({ id, url: `u${id}` }));
  pg.addTable("wt", { columns: ["url", "id"], pk: ["id"], ref: AVATARS, rows: avatars });
  pg.addTable("base", { columns: ["note"], pk: [], ref: AUDIT, rows: [{ note: "n1" }] });
  return pg;
}

describe("listDifferingRows", () => {
  const list = async (pg: PgConnector, limit: number, ref = REF) => {
    const { detail, summary } = await computeDataDiff(pg, "base", "wt");
    const entry = summary.tables.find((table) => tableKey(table.ref) === tableKey(ref)) as TableDataDiff;
    return listDifferingRows(pg, "base", "wt", entry, { detail, limit });
  };

  it("lists the changed, the new and the lost rows, with the columns that differ and no values", async () => {
    expect(await list(seededRows(), 10)).toEqual([
      { change: "changed", columns: ["name", "status"], pk: { id: "1" } },
      { change: "changed", columns: ["email", "name"], pk: { id: "2" } },
      { change: "added", columns: [], pk: { id: "9" } },
      { change: "removed", columns: [], pk: { id: "3" } },
      { change: "removed", columns: [], pk: { id: "4" } },
    ]);
    expect((await list(seededRows(), 1)).map(({ pk }) => pk.id)).toEqual(["1", "9", "3"]);
  });

  it("lists the rows of a table only one side has, when it has a key to tell them by", async () => {
    expect(await list(seededRows(), 1, AVATARS)).toEqual([{ change: "added", columns: [], pk: { id: "1" } }]);
    expect(await list(seededRows(), 1, AUDIT)).toEqual([]);

    const pg = new FakeDataPg();
    pg.addTable("base", { columns: ["id"], pk: ["id"], ref: AUDIT, rows: [{ id: "1" }] });
    expect(await list(pg, 5, AUDIT)).toEqual([{ change: "removed", columns: [], pk: { id: "1" } }]);
  });

  it("lists none of a table whose rows could not be matched", async () => {
    const pg = new FakeDataPg();
    pg.addTable("base", usersTable([userRow("1", "a@x.com", "A")], { pk: [] }));
    pg.addTable("wt", usersTable([]));
    expect(await list(pg, 10)).toEqual([]);

    // Too large to compare by row: its key says which rows there are, not which differ.
    const large = seededRows();
    const { detail, summary } = await computeDataDiff(large, "base", "wt", { rowDiffCap: 1 });
    const users = summary.tables.find(({ ref }) => ref.table === "users") as TableDataDiff;
    expect(await listDifferingRows(large, "base", "wt", users, { detail, limit: 10 })).toEqual([]);
  });

  it("refuses unsafe database names, as reading a row does", async () => {
    const pg = seededRows();
    const { detail, summary } = await computeDataDiff(pg, "base", "wt");
    for (const [base, worktree, label] of [
      ['bad"db', "wt", "baseDbName"],
      ["base", "wt;drop", "worktreeDbName"],
    ]) {
      expect(() => listDifferingRows(pg, base, worktree, summary.tables[0], { detail, limit: 1 })).toThrow(`invalid ${label}`);
      expect(() => readRow(pg, base, worktree, REF, ["1"])).toThrow(`invalid ${label}`);
      await expect(
        fetchRowDiffPage(pg, base, worktree, {
          bucket: "added",
          newColumns: [],
          pkColumns: ["id"],
          pks: [["1"]],
          ref: REF,
          sharedColumns: ["id"],
        })
      ).rejects.toThrow(`invalid ${label}`);
    }
  });

  it("leaves out a row that was deleted since the comparison", async () => {
    const pg = seededRows();
    const { detail, summary } = await computeDataDiff(pg, "base", "wt");
    const users = pg.dbs.get("wt")?.find(({ ref }) => ref.table === "users");
    users?.rows.shift();
    const entry = summary.tables.find(({ ref }) => ref.table === "users") as TableDataDiff;
    const rows = await listDifferingRows(pg, "base", "wt", entry, { detail, limit: 10 });
    expect(rows.filter(({ change }) => change === "changed").map(({ pk }) => pk.id)).toEqual(["2"]);
  });

  it("opens one session per database, and reads the changed rows a page at a time", async () => {
    const pg = new FakeDataPg();
    const ref = { schema: "public", table: "members" };
    const rows = (role: string) => Array.from({ length: 250 }, (_, i) => ({ org: "1", role, user: String(i).padStart(3, "0") }));
    pg.addTable("base", { columns: ["org", "user", "role"], pk: ["org", "user"], ref, rows: rows("x") });
    pg.addTable("wt", { columns: ["org", "user", "role"], pk: ["org", "user"], ref, rows: rows("y") });
    const { detail, summary } = await computeDataDiff(pg, "base", "wt");
    const opened: string[] = [];
    const counting: PgConnector = {
      withClient: (database, fn) => {
        opened.push(database);
        return pg.withClient(database, fn);
      },
    };
    pg.sqlLog = [];
    expect(await listDifferingRows(counting, "base", "wt", summary.tables[0], { detail, limit: 1000 })).toHaveLength(250);
    expect(opened).toEqual(["base", "wt"]);
    expect(pg.sqlLog.filter(({ sql }) => sql.includes(" IN ("))).toHaveLength(6);
    pg.sqlLog = [];
    expect(await listDifferingRows(pg, "base", "wt", summary.tables[0], { detail, limit: 200 })).toHaveLength(200);
    expect(pg.sqlLog.filter(({ sql }) => sql.includes(" IN ("))).toHaveLength(4);
    pg.sqlLog = [];
    await listDifferingRows(pg, "base", "wt", summary.tables[0], { detail, limit: 1 });
    // The values have to read the same as in every other comparison.
    expect(pg.sqlLog[0].sql).toContain("SET TimeZone = 'UTC'");
  });
});

describe("readRow", () => {
  const read = (pk: string[], ref = REF, pg: PgConnector = seededRows()) => readRow(pg, "base", "wt", ref, pk);

  it("reads a row as each side has it, with every column that side has", async () => {
    expect(await read(["1"])).toEqual({
      pkColumns: ["id"],
      row: {
        base: { email: "1@x.com", name: "A" },
        pk: { id: "1" },
        worktree: { email: "1@x.com", name: "B", status: "paid" },
      },
    });
    expect((await read(["9"])).row).toEqual({
      base: null,
      pk: { id: "9" },
      worktree: { email: "9@x.com", name: null, status: "open" },
    });
    expect((await read(["3"])).row).toEqual({ base: { email: "3@x.com", name: "A" }, pk: { id: "3" }, worktree: null });
    expect((await read(["2"], AVATARS)).row).toEqual({ base: null, pk: { id: "2" }, worktree: { url: "u2" } });
  });

  it("has none for a key that neither side has, or that is no key of this table", async () => {
    expect(await read(["77"])).toEqual({ pkColumns: ["id"], row: null });
    expect(await read(["1", "2"])).toEqual({ pkColumns: ["id"], row: null });
    expect(await read(["1"], AUDIT)).toEqual({ pkColumns: [], row: null });
    expect(await read(["1"], { schema: "public", table: "nope" })).toEqual({ pkColumns: [], row: null });
  });

  it("has no key to find rows by when the two sides have different ones", async () => {
    const pg = new FakeDataPg();
    pg.addTable("base", usersTable([]));
    pg.addTable("wt", usersTable([], { pk: ["email"] }));
    expect((await read(["1"], REF, pg)).pkColumns).toEqual([]);
  });

  it("takes a value that the key can't have for a row that is not there, and passes on any other failure", async () => {
    const failing = (code: string): PgConnector =>
      interceptQueries(seededRows(), (run, text, values) =>
        text.includes(") IN (") ? Promise.reject(Object.assign(new Error("no such luck"), { code })) : run(text, values)
      );
    expect((await read(["abc"], REF, failing("22P02"))).row).toBeNull();
    await expect(read(["1"], REF, failing("57014"))).rejects.toThrow("no such luck");
  });
});

describe("fetchRowDiffPage", () => {
  function seeded(): FakeDataPg {
    const pg = new FakeDataPg();
    pg.addTable("base", usersTable([userRow("1", "a@x.com", "Bob"), userRow("3", "c@x.com", "C")]));
    pg.addTable("wt", usersTable([userRow("1", "a@x.com", "Robert"), userRow("2", "b@x.com", "B")]));
    return pg;
  }
  const request = { newColumns: [], pkColumns: ["id"], ref: REF, sharedColumns: ["id", "email", "name"] };

  it("added rows read only the worktree", async () => {
    const page = await fetchRowDiffPage(seeded(), "base", "wt", { ...request, bucket: "added", pks: [["2"]] });
    expect(page.rows).toEqual([{ base: null, pk: { id: "2" }, worktree: { email: "b@x.com", name: "B" } }]);
  });

  it("removed rows read only base", async () => {
    const page = await fetchRowDiffPage(seeded(), "base", "wt", { ...request, bucket: "removed", pks: [["3"]] });
    expect(page.rows).toEqual([{ base: { email: "c@x.com", name: "C" }, pk: { id: "3" }, worktree: null }]);
  });

  it("changed rows read both sides matched by PK", async () => {
    const page = await fetchRowDiffPage(seeded(), "base", "wt", { ...request, bucket: "changed", pks: [["1"]] });
    expect(page.rows).toEqual([
      { base: { email: "a@x.com", name: "Bob" }, pk: { id: "1" }, worktree: { email: "a@x.com", name: "Robert" } },
    ]);
  });

  it("has the columns only the worktree has on that side", async () => {
    const page = (bucket: "added" | "changed" | "removed", id: string) =>
      fetchRowDiffPage(seededRows(), "base", "wt", { ...request, bucket, newColumns: ["status"], pks: [[id]] });
    expect((await page("changed", "1")).rows).toEqual([
      { base: { email: "1@x.com", name: "A" }, pk: { id: "1" }, worktree: { email: "1@x.com", name: "B", status: "paid" } },
    ]);
    expect((await page("added", "9")).rows[0].worktree).toEqual({ email: "9@x.com", name: null, status: "open" });
    expect((await page("removed", "3")).rows[0].base).toEqual({ email: "3@x.com", name: "A" });
  });

  it("returns nothing for an empty page and skips vanished rows, still reporting the PKs consumed", async () => {
    const idle = seeded();
    const empty = await fetchRowDiffPage(idle, "base", "wt", { ...request, bucket: "added", pks: [] });
    expect(empty).toEqual({ pksInPage: 0, rows: [] });
    expect(idle.sqlLog).toEqual([]);
    // A vanished row shrinks `rows` but NOT pksInPage — pagination advances by PKs,
    // so a short page never masks the rest of the bucket.
    const vanished = await fetchRowDiffPage(seeded(), "base", "wt", { ...request, bucket: "added", pks: [["99"], ["2"]] });
    expect(vanished.pksInPage).toBe(2);
    expect(vanished.rows).toHaveLength(1);
    // Deleted on one side since: there is nothing left to compare it with.
    const halfGone = await fetchRowDiffPage(seeded(), "base", "wt", { ...request, bucket: "changed", pks: [["1"], ["2"], ["3"]] });
    expect(halfGone.rows.map((row) => row.pk)).toEqual([{ id: "1" }]);
  });
});

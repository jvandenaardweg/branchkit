/** The comparison over a fake catalog. What Postgres itself puts in it is covered in ./schema-diff.integration.test.ts. */
import { describe, expect, it } from "vitest";

import type { PgConnector } from "./pg-ports";
import { computeSchemaDiff } from "./schema-diff";

interface FakeSchema {
  /** `table.column` → type, with ` not null` and `= default` after it. */
  columns?: Record<string, string>;
  constraints?: Array<[table: string, definition: string, columns: string[]]>;
  enums?: Record<string, string[]>;
  indexes?: Array<[table: string, definition: string, unique: boolean]>;
  largeObjects?: boolean;
  materializedViews?: boolean;
}

const place = (name: string): { schema: string; table: string } => {
  const [table, schema = "public"] = name.split(".").toReversed();

  return { schema, table };
};

function rowsFor(sql: string, fake: FakeSchema): Array<Record<string, unknown>> {
  const { columns = {}, constraints = [], enums = {}, indexes = [] } = fake;

  if (sql.startsWith("SET ")) {
    return [];
  }

  if (sql.includes("pg_largeobject_metadata")) {
    return [{ large_objects: fake.largeObjects ?? false, materialized_views: fake.materializedViews ?? false }];
  }

  if (sql.includes("pg_attrdef")) {
    return Object.entries(columns).map(([path, shape]) => {
      const { schema, table: name } = place(path.slice(path.lastIndexOf(".") + 1));
      const { schema: tableSchema, table } = place(path.slice(0, path.lastIndexOf(".")));
      const [, type, notNull, value = null] = /^(.*?)( not null)?(?: = (.*))?$/.exec(shape) ?? [];

      return { name, not_null: notNull !== undefined, schema: schema === "public" ? tableSchema : schema, tbl: table, type, value };
    });
  }

  if (sql.includes("pg_get_constraintdef")) {
    return constraints.map(([name, definition, on]) => ({ columns: on, definition, schema: place(name).schema, tbl: place(name).table }));
  }

  if (sql.includes("pg_get_indexdef")) {
    return indexes.map(([name, definition, unique]) => ({
      definition,
      is_unique: unique,
      schema: place(name).schema,
      tbl: place(name).table,
    }));
  }

  return Object.entries(enums).map(([name, values]) => ({ name: place(name).table, schema: place(name).schema, values }));
}

const compare = (base: FakeSchema, branch: FakeSchema) => {
  const connector: PgConnector = {
    withClient: (database, fn) =>
      fn({ query: (sql) => Promise.resolve({ rows: rowsFor(sql, database === "shop_development" ? base : branch) as never[] }) }),
  };

  return computeSchemaDiff(connector, "shop_development", "shop_dev_coupons");
};

const column = (type: string, notNull = false, value: string | null = null) => ({ default: value, notNull, type });

describe("computeSchemaDiff", () => {
  it("lists the columns, constraints and indexes that only one side has or that differ", async () => {
    const { diff, tables } = await compare(
      {
        columns: { "orders.id": "integer not null", "orders.legacy": "text", "orders.note": "text", "orders.status": "text = 'new'" },
        constraints: [
          ["orders", "PRIMARY KEY (id)", ["id"]],
          ["orders", "CHECK ((note <> ''::text))", ["note"]],
        ],
        indexes: [["orders", "btree (status)", false]],
      },
      {
        columns: {
          "orders.id": "integer not null",
          "orders.coupon": "integer",
          "orders.note": "text not null",
          "orders.status": "text = 'open'",
        },
        constraints: [
          ["orders", "PRIMARY KEY (id)", ["id"]],
          ["orders", "UNIQUE (coupon)", ["coupon"]],
        ],
        // The same index, but unique: another one.
        indexes: [["orders", "btree (status)", true]],
      }
    );

    expect(tables).toEqual([{ schema: "public", table: "orders" }]);

    expect(diff).toEqual({
      enums: [],
      tables: [
        {
          change: "changed",
          columns: [
            { base: null, branch: column("integer"), change: "added", name: "coupon" },
            { base: column("text"), branch: column("text", true), change: "changed", name: "note" },
            { base: column("text", false, "'new'"), branch: column("text", false, "'open'"), change: "changed", name: "status" },
            { base: column("text"), branch: null, change: "removed", name: "legacy" },
          ],
          constraints: [
            { change: "added", columns: ["coupon"], definition: "UNIQUE (coupon)" },
            { change: "removed", columns: ["note"], definition: "CHECK ((note <> ''::text))" },
          ],
          indexes: [
            { change: "added", definition: "btree (status)", unique: true },
            { change: "removed", definition: "btree (status)", unique: false },
          ],
          ref: { schema: "public", table: "orders" },
        },
      ],
    });
  });

  it("has every column of a table that only one side has, and leaves out the ones that are the same", async () => {
    const { diff, tables } = await compare(
      { columns: { "audit.id": "integer", "users.id": "integer" } },
      { columns: { "log.events.id": "integer", "users.id": "integer" } }
    );

    expect(tables.map(({ schema, table }) => `${schema}.${table}`).sort()).toEqual(["log.events", "public.audit", "public.users"]);

    expect(diff.tables).toEqual([
      {
        change: "added",
        columns: [{ base: null, branch: column("integer"), change: "added", name: "id" }],
        constraints: [],
        indexes: [],
        ref: { schema: "log", table: "events" },
      },
      {
        change: "removed",
        columns: [{ base: column("integer"), branch: null, change: "removed", name: "id" }],
        constraints: [],
        indexes: [],
        ref: { schema: "public", table: "audit" },
      },
    ]);
  });

  it("sees a table of which only one thing differs, or one of each kind", async () => {
    const plain = { "a.id": "integer = 1" };
    const constraint: FakeSchema["constraints"] = [["a", "PRIMARY KEY (id)", ["id"]]];
    const index: FakeSchema["indexes"] = [["a", "CREATE INDEX i", false]];
    const differs = async (branch: FakeSchema) => (await compare({ columns: plain }, branch)).diff.tables.length;

    expect(await differs({ columns: plain })).toBe(0);
    expect(await differs({ columns: { "a.id": "bigint = 1" } })).toBe(1);
    expect(await differs({ columns: plain, constraints: constraint })).toBe(1);
    expect(await differs({ columns: plain, constraints: constraint, indexes: index })).toBe(1);
    expect(await differs({ columns: { "a.id": "bigint = 1" }, constraints: constraint })).toBe(1);
  });

  it("compares the values of enums, whatever their order", async () => {
    const { diff } = await compare(
      { enums: { color: ["red", "blue"], old: ["x"], status: ["open", "void"] } },
      { enums: { "app.kind": ["a"], color: ["blue", "red"], status: ["open", "paid"] } }
    );

    expect(diff).toEqual({
      enums: [
        { change: "added", name: "kind", schema: "app", valuesOnlyInBase: [], valuesOnlyInBranch: ["a"] },
        { change: "removed", name: "old", schema: "public", valuesOnlyInBase: ["x"], valuesOnlyInBranch: [] },
        { change: "changed", name: "status", schema: "public", valuesOnlyInBase: ["void"], valuesOnlyInBranch: ["paid"] },
      ],
      tables: [],
    });
  });

  it("leaves out the tables migration tools keep for themselves", async () => {
    const { diff, tables } = await compare(
      {},
      {
        columns: {
          "_prisma_migrations.id": "text",
          "drizzle.__drizzle_migrations.id": "integer",
          "prisma.ledger.id": "text",
          "prisma.signatures.id": "text",
        },
        constraints: [["_prisma_migrations", "PRIMARY KEY (id)", ["id"]]],
        indexes: [["prisma.ledger", "btree (id)", false]],
      }
    );

    expect({ diff, tables }).toEqual({ diff: { enums: [], tables: [] }, tables: [] });
  });

  it("says which of large objects and materialized views one of the two has", async () => {
    expect((await compare({}, {})).uncompared).toEqual({ largeObjects: false, materializedViews: false });

    expect((await compare({ largeObjects: true }, { materializedViews: true })).uncompared).toEqual({
      largeObjects: true,
      materializedViews: true,
    });
  });

  it("rejects unsafe database names before touching the server", async () => {
    const connector: PgConnector = { withClient: () => Promise.reject(new Error("touched")) };

    await expect(computeSchemaDiff(connector, 'shop"', "shop_dev_x")).rejects.toThrow(/baseDbName/);
    await expect(computeSchemaDiff(connector, "shop", "shop dev")).rejects.toThrow(/branchDbName/);
  });
});

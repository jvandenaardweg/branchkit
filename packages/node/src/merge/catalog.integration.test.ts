/** What {@link readCatalog} makes of a schema on a real Postgres: how rows are told apart, and what links to what. */
import { RefusalError } from "@branchkit/core/errors";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { connect, hasServer, startServer } from "../testing/merge-databases";
import { type Catalog, catalogDifferences, findTable, readCatalog } from "./catalog";

const suite = hasServer() ? describe : describe.skip;
vi.setConfig({ testTimeout: 60_000 });

suite("what the tables are like", () => {
  let server: Awaited<ReturnType<typeof startServer>>;
  let client: Client;

  /** The catalog of a database with nothing but `schema`. */
  async function catalogOf(schema: string, own?: Map<string, string[]>): Promise<Catalog> {
    await client.query("BEGIN");
    try {
      await client.query(schema);
      return await readCatalog(client, own);
    } finally {
      await client.query("ROLLBACK");
    }
  }
  /** Of its only table. */
  const tableOf = async (schema: string): Promise<ReturnType<typeof findTable>> => {
    const { tables } = await catalogOf(schema);
    expect(tables.size).toBe(1);
    return [...tables.values()][0];
  };
  const names = (columns: { name: string }[]): string[] => columns.map(({ name }) => name);

  beforeAll(async () => {
    server = await startServer();
    client = await connect(server.url, "postgres");
  }, 120_000);

  afterAll(async () => {
    await client?.end();
    await server?.stop();
  }, 120_000);

  it.each([
    ["the primary key", "id int PRIMARY KEY, email text UNIQUE NOT NULL", ['"id"'], [['"email"']]],
    ["a primary key of two columns", "a int, b int, PRIMARY KEY (b, a)", ['"b"', '"a"'], []],
    [
      "a unique column that is never empty",
      "email text UNIQUE NOT NULL, name text",
      ['"email"'],
      [],
    ],
    [
      "the shortest of two such rules",
      "a int NOT NULL, b int NOT NULL, c int NOT NULL, UNIQUE (a, b), UNIQUE (c)",
      ['"c"'],
      [['"a"', '"b"']],
    ],
    ["nothing, when a unique column can be empty", "email text UNIQUE", [], [['"email"']]],
    [
      "nothing, when one of two can be empty",
      "a int NOT NULL, b int, UNIQUE (a, b)",
      [],
      [['"a"', '"b"']],
    ],
    [
      "nothing, when Postgres computes one of two",
      "a int NOT NULL, b int NOT NULL GENERATED ALWAYS AS (a * 2) STORED, UNIQUE (a, b)",
      [],
      [['"a"', '"b"']],
    ],
    [
      "nothing, when an index is about a part of the rows",
      "a int NOT NULL, b int, EXCLUDE USING btree (a WITH =)",
      [],
      [],
    ],
  ])("tells rows apart by %s", async (_title, columns, key, uniques) => {
    const table = await tableOf(`CREATE TABLE thing (${columns})`);
    expect(names(table.key)).toEqual(key);
    expect(table.uniques.map(names)).toEqual(uniques);
  });

  it.each([
    [
      "the counted column in the key",
      "number serial UNIQUE NOT NULL, id serial PRIMARY KEY",
      '"id"',
    ],
    [
      "one that is unique by itself, beside a key that does not count",
      "id uuid PRIMARY KEY, line serial, number serial UNIQUE",
      '"number"',
    ],
    [
      "none that is only unique with another",
      "id uuid PRIMARY KEY, shop int NOT NULL, number serial, UNIQUE (number, shop)",
      undefined,
    ],
    ["none that is a value like any other", "id uuid PRIMARY KEY, position serial", undefined],
    [
      "none that holds the number of another row",
      "id serial PRIMARY KEY REFERENCES thing",
      undefined,
    ],
  ])("knows a row by its number: %s", async (_title, columns, counted) => {
    expect((await tableOf(`CREATE TABLE thing (${columns})`)).counted?.column).toBe(counted);
  });

  it.each([
    ["updated_at timestamptz", true],
    ["updated timestamp", true],
    ['"updatedAt" timestamptz(3)', true],
    ["modified_on date", true],
    ["last_modified timestamptz", true],
    ['"lastModifiedDate" timestamptz', true],
    ["changed_time timestamptz", true],
    ["updated_at text", false],
    ["updated_at_utc timestamptz", false],
    ["price_updated_at timestamptz", false],
    ["created_at timestamptz", false],
    ["updated_date int", false],
  ])("takes %s for the time of the last change: %s", async (column, isTouched) => {
    expect(
      (await tableOf(`CREATE TABLE thing (id int PRIMARY KEY, ${column})`)).touched,
    ).toHaveLength(isTouched ? 1 : 0);
  });

  it("leaves the migration tool's own tables out, and what links to those", async () => {
    const { foreignKeys, tables } = await catalogOf(`
      CREATE TABLE _prisma_migrations (id varchar(36) PRIMARY KEY);
      CREATE TABLE kind (id int PRIMARY KEY);
      CREATE TABLE thing (id int PRIMARY KEY, kind_id int REFERENCES kind, migration varchar(36) REFERENCES _prisma_migrations);
      CREATE TABLE empty ()`);
    expect([...tables.keys()]).toEqual(['"public"."kind"', '"public"."thing"']);
    expect(
      foreignKeys.map(({ child, childColumns, parent, parentColumns }) => [
        child,
        childColumns,
        parent,
        parentColumns,
      ]),
    ).toEqual([['"public"."thing"', ['"kind_id"'], '"public"."kind"', ['"id"']]]);
  });

  it("compares all columns that can be written, except those that have other values everywhere", async () => {
    const { tables } = await catalogOf(
      "CREATE TABLE thing (id int PRIMARY KEY, a int, b int, twice int GENERATED ALWAYS AS (a * 2) STORED); CREATE TABLE other (b int)",
      new Map([['"public"."thing"', ['"b"']]]),
    );
    const [thing, other] = [...tables.values()];
    expect(thing).toMatchObject({
      columns: ['"id"', '"a"', '"b"'],
      compared: ['"id"', '"a"'],
      generated: ['"twice"'],
    });
    expect(other.compared).toEqual(['"b"']);
  });

  it("finds a table by its name, with or without its schema, and by one with a dot in it", async () => {
    const catalog = await catalogOf(
      `CREATE SCHEMA shop; CREATE TABLE thing (a int); CREATE TABLE shop.thing (a int); CREATE TABLE "a.b" (a int)`,
    );
    const found = (typed: string): string => findTable(catalog, typed).name;
    expect(found("thing")).toBe('"public"."thing"');
    expect(found("public.thing")).toBe('"public"."thing"');
    expect(found("shop.thing")).toBe('"shop"."thing"');
    expect(found("public.a.b")).toBe('"public"."a.b"');
    expect(() => found("things")).toThrow(new RefusalError("there is no table things to merge"));
  });

  it("says once what differs between two databases, from which side one looks", async () => {
    const one = await catalogOf(
      "CREATE TABLE thing (id int PRIMARY KEY, a int, b int); CREATE TABLE mine (a int)",
    );
    const other = await catalogOf(
      "CREATE TABLE thing (id int, a text NOT NULL UNIQUE, c int); CREATE TABLE yours (a int)",
    );
    expect(
      catalogDifferences({ catalog: one, name: "one" }, { catalog: other, name: "other" }),
    ).toEqual([
      "thing.a is integer in one, and text in other",
      "thing.b is only in one",
      "the key of thing is (id) in one, and (a) in other",
      "table mine is only in one",
      "thing.c is only in other",
      "table yours is only in other",
    ]);
    expect(
      catalogDifferences({ catalog: one, name: "one" }, { catalog: one, name: "same" }),
    ).toEqual([]);
  });
});

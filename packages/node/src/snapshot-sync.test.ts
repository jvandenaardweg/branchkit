/** The pure parts of {@link ./snapshot-sync}; what it does to databases is in snapshot-sync.integration.test.ts. */
import { describe, expect, it } from "vitest";

import { assertSyncable, type Changed, freshSql, schemaHash } from "./snapshot-sync";

describe("freshSql", () => {
  it("compares 32-bit transaction ids, also after they wrapped around", () => {
    expect(freshSql("t.xmin", 700n, 900n)).toBe("t.xmin::text::bigint BETWEEN 700 AND 900");
    expect(freshSql("t.xmin", 2n ** 32n + 700n, 2n ** 32n + 900n)).toBe("t.xmin::text::bigint BETWEEN 700 AND 900");

    expect(freshSql("t.xmin", 2n ** 32n - 5n, 2n ** 32n + 900n)).toBe(
      "(t.xmin::text::bigint >= 4294967291 OR t.xmin::text::bigint <= 900)"
    );
  });
});

describe("schemaHash", () => {
  const dump = (token: string, version: string, attver: string, column = "id integer"): string =>
    [
      `\\restrict ${token}`,
      `-- Dumped by pg_dump version ${version}`,
      `CREATE TABLE public.t (${column});`,
      `ALTER TABLE ONLY public.t ALTER COLUMN id SET (pg_attver=${attver});`,
      `\\unrestrict ${token}`,
    ].join("\n");

  it("ignores what differs between two dumps of one schema, and nothing else", () => {
    expect(schemaHash(dump("a", "18.4", "1"))).toBe(schemaHash(dump("b", "18.7", "2")));
    expect(schemaHash(dump("a", "18.4", "1"))).not.toBe(schemaHash(dump("a", "18.4", "1", "id bigint")));
  });
});

describe("assertSyncable", () => {
  const table = (fields: Partial<Changed>): Changed => ({
    altered: false,
    columns: ["id"],
    fresh: 1,
    inSnapshot: 1000,
    key: ["id"],
    kind: "table",
    name: "public.t",
    referenced: false,
    size: 300_000_000,
    total: 1000,
    triggers: false,
    ...fields,
  });

  it("allows small changes, and copying a small database whole", () => {
    expect(() => assertSyncable([table({})], [table({})])).not.toThrow();
    const small = table({ key: [], size: 50_000_000 });

    expect(() => assertSyncable([small], [small])).not.toThrow();
  });

  it("refuses when copying the changes takes longer than copying everything", () => {
    const other = table({ name: "public.other" });
    const manyRows = table({ fresh: 400 });

    expect(() => assertSyncable([manyRows], [manyRows])).toThrow("more than a third of the data changed");
    const noKey = table({ key: [] });

    expect(() => assertSyncable([noKey, other], [noKey])).toThrow("more than a third of the data changed");
    expect(() => assertSyncable([noKey, other, other, other], [noKey])).not.toThrow();
  });
});

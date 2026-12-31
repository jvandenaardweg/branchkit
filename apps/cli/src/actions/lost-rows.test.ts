import type { TableDataDiff } from "@branchkit/core/data-diff";
import * as pgClient from "@branchkit/node/pg-client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CliContext } from "../context";
import { lostText, notInBase, notInCheckpoint } from "./lost-rows";

vi.mock("@branchkit/node/pg-client", { spy: true });

const entry = (table: string, over: Partial<TableDataDiff> = {}): TableDataDiff => ({
  columnsOnlyInBase: [],
  columnsOnlyInWorktree: [],
  counts: { added: 1, changed: 0, removed: 0 },
  mode: "rows",
  pk: ["id"],
  ref: { schema: "public", table },
  rowCount: { base: 1, worktree: 2 },
  status: "differs",
  truncated: false,
  ...over,
});

const said = (...tables: TableDataDiff[]): string | null => lostText({ tables }, "shop_dev_add_sale", "shop_dev");

describe("lostText", () => {
  it("counts the new and the changed rows of each table", () => {
    const orders = entry("orders", { counts: { added: 0, changed: 3, removed: 0 }, ref: { schema: "sales", table: "orders" } });

    expect(said(entry("products", { counts: { added: 2, changed: 1, removed: 4 } }), orders)).toBe(
      "only in shop_dev_add_sale, compared with shop_dev: 2 new rows and 1 changed row in products, 3 changed rows in sales.orders"
    );
  });

  it("is silent about rows that only the other one has", () => {
    const uncounted = { counts: null, mode: "counts-only" } as const;

    expect(said(entry("products", { counts: { added: 0, changed: 0, removed: 4 } }))).toBeNull();
    expect(said(entry("gone", { ...uncounted, rowCount: { base: 4, worktree: null }, status: "dropped" }))).toBeNull();
    expect(said(entry("clicks", { ...uncounted, rowCount: { base: 4, worktree: 0 } }))).toBeNull();
    expect(said()).toBeNull();
  });

  it("does not call it lost when it is not known which side has the rows", () => {
    const clicks = entry("clicks", { counts: null, mode: "counts-only" });

    expect(said(clicks)).toBe("not known whether shop_dev_add_sale has rows of its own in: clicks");
    expect(said(entry("products"), clicks)).toMatch(/: 1 new row in products; not known whether .* in: clicks$/);
  });

  it("is shorter with a label", () => {
    const clicks = entry("clicks", { counts: null, mode: "counts-only" });

    expect(lostText({ tables: [entry("products"), clicks] }, "shop_dev_add_sale", "shop_dev", "add-sale")).toBe(
      "only in add-sale: 1 new row in products; not known whether add-sale has rows of its own in: clicks"
    );
  });

  it("names five tables at most", () => {
    const tables = Array.from({ length: 7 }, (_, index) => entry(`t${index}`));

    expect(said(...tables)).toMatch(/1 new row in t4, and 2 more$/);
  });
});

describe("before a database is dropped or replaced", () => {
  const context = {
    ctx: { connector: { withClient: () => Promise.reject(new Error("connection lost")) }, onEvent: () => {} },
    naming: { baseDbName: "shop_dev" },
  } as unknown as CliContext;

  const look = (): Promise<string | null> => notInCheckpoint(context, "shop_dev_add_sale", "ckpt_before", "before");

  afterEach(() => {
    vi.mocked(pgClient.databaseSizeBytes).mockReset();
  });

  it("does not read a large database unasked, on either side", async () => {
    vi.mocked(pgClient.databaseSizeBytes)
      .mockResolvedValueOnce(1000)
      .mockResolvedValueOnce(4 * 1024 ** 3);

    expect(await look()).toBe('note: shop_dev_add_sale was not compared with checkpoint "before", as that takes too long at 4.0 GB');
  });

  it("says both in short with a label", async () => {
    vi.mocked(pgClient.databaseSizeBytes).mockResolvedValue(4 * 1024 ** 3);
    expect(await notInBase(context, "shop_dev_add_sale", null, "add-sale")).toBe("add-sale is too large to compare with shop_dev");
    vi.mocked(pgClient.databaseSizeBytes).mockResolvedValue(null);
    expect(await notInBase(context, "shop_dev_add_sale", null, "add-sale")).toBe("could not compare add-sale with shop_dev");
  });

  it("says that it is not known what is lost when the comparison fails", async () => {
    vi.mocked(pgClient.databaseSizeBytes).mockResolvedValue(null);

    expect(await look()).toBe(
      'warning: could not compare shop_dev_add_sale with checkpoint "before", so what is lost is not known: connection lost'
    );
  });
});

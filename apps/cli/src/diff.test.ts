import { describe, expect, it, vi } from "vitest";

import type { CliContext } from "./context";
import { compareData, compareWithBase, findTable } from "./diff";

describe("findTable", () => {
  const ref = (schema: string, table: string) => ({ schema, table });
  const tables = [ref("public", "User"), ref("public", "events"), ref("log", "events"), ref("log", "visits")];

  it.each([
    ["User", ref("public", "User")],
    ["user", ref("public", "User")],
    ["public.user", ref("public", "User")],
    // `public` is the one meant when a name is in more schemas.
    ["events", ref("public", "events")],
    ["log.events", ref("log", "events")],
    ["visits", ref("log", "visits")],
    ["EVENTS", undefined],
    ["orders", undefined],
  ])("%s", (typed, found) => {
    expect(findTable(tables, typed)).toEqual(found);
  });
});

/** After these fail, a promote goes on and asks: no moving line may be left to run through its question. */
describe("a comparison that fails", () => {
  const failing = (): Promise<never> => Promise.reject(new Error("permission denied"));

  const contextOf = (parts: Partial<Record<"listAppliedMigrations" | "query", () => Promise<unknown>>>) => {
    const { listAppliedMigrations, query = () => Promise.resolve({ rows: [] }) } = parts;
    const onEvent = vi.fn();
    const connector = { withClient: (_: string, work: (client: object) => unknown) => work({ query }) };
    const ctx = { connector, migrations: { guardsPromote: true, listAppliedMigrations }, onEvent };

    return { context: { ctx, naming: { baseDbName: "shop_development" } } as unknown as CliContext, onEvent };
  };

  it("does not start on the rows after the schemas", async () => {
    const { context, onEvent } = contextOf({ listAppliedMigrations: failing });

    await expect(compareWithBase(context, "shop_dev_coupons", null)).rejects.toThrow("permission denied");
    expect(onEvent).not.toHaveBeenCalled();
  });

  it("ends its step", async () => {
    const { context, onEvent } = contextOf({ query: failing });

    await expect(compareData(context, "shop_dev_coupons")).rejects.toThrow("permission denied");
    const data = "compare shop_dev_coupons with shop_development";

    expect(onEvent.mock.calls).toEqual([[{ data, type: "step:start" }], [{ data, type: "step:done" }]]);
  });
});

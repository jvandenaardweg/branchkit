import type { MigrationAdapter } from "@branchkit/core/adapters/adapter";
import { describe, expect, it, vi } from "vitest";

import type { CliContext } from "./context";
import { compareData, compareHistories, compareWithBase, findTable } from "./diff";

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

describe("compareHistories", () => {
  it.each(["base", "branch"])("says nothing when those of the %s can't be read", async (unread) => {
    const listAppliedMigrations = (_: unknown, db: string) => Promise.resolve(db === unread ? null : ["0000_init"]);
    const adapter = { listAppliedMigrations } as unknown as MigrationAdapter;

    expect(await compareHistories({ ctx: {}, naming: { baseDbName: "base" } } as CliContext, "branch", [], [{ adapter }])).toBeNull();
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

    const migration = { migrationsPath: "prisma/migrations", type: "prisma" };
    const context = { ctx, mainWorktreeRoot: "/nowhere", migration, naming: { baseDbName: "shop_development" } };

    return { context: context as unknown as CliContext, onEvent };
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

import { describe, expect, it } from "vitest";

import { parseRefs, parseTake, takeName } from "./merge";

describe("--take", () => {
  const read = (...typed: string[]): unknown => {
    const { all, named } = parseTake(typed);
    return { all, named: Object.fromEntries(named) };
  };

  it("says who wins: everywhere, in a table, or in a row", () => {
    expect(read()).toEqual({ all: null, named: {} });
    expect(read("base")).toEqual({ all: "base", named: {} });
    expect(read("base,orders=branch", "orders:1=base")).toEqual({ all: "base", named: { orders: "branch", "orders:1": "base" } });
  });

  it("reads a key of more columns, and one with a comma or a = in it", () => {
    expect(read("order_items:9/2=branch,settings:a,b=c=base,base")).toEqual({
      all: "base",
      named: { "order_items:9/2": "branch", "settings:a,b=c": "base" },
    });
  });

  it("reads what it is told to give for a row, whatever is in its key", () => {
    for (const key of [["x,base,y"], ["a", "b,branch"], ["/about"], ["it's = 1,base"]]) {
      const name = takeName({ key, table: "prices" });
      expect(read(`base,${name}=branch,orders=base`)).toEqual({ all: "base", named: { [name]: "branch", orders: "base" } });
    }
    expect(takeName({ key: ["/about"], table: "pages" })).toBe("pages:/about");
    // Two rows never share a name.
    expect(takeName({ key: ["a/b", "c"], table: "prices" })).not.toBe(takeName({ key: ["a", "b/c"], table: "prices" }));
  });

  it.each(["", "orders", "orders=mine", "=base", "orders:1"])("refuses %j, which names no side or nothing to take", (typed) => {
    expect(() => parseTake([typed])).toThrow(/does not say which side wins/);
  });
});

describe("--ref", () => {
  it("reads which column points at which table", () => {
    expect(parseRefs(["activity.order_id=orders,crm.notes.customer=crm.customers"])).toEqual({
      "activity.order_id": "orders",
      "crm.notes.customer": "crm.customers",
    });
  });

  it.each(["", "activity=orders", "activity.order_id", "activity.order_id=", "a.b=c=d"])("refuses %j", (typed) => {
    expect(() => parseRefs([typed])).toThrow(/does not say what points where/);
  });
});

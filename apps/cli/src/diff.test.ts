import { describe, expect, it } from "vitest";

import { findTable } from "./diff";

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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { findTable, showingProgress } from "./diff";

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

describe("showingProgress", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("shows the table it is at once there is one, and takes the line away at the end", async () => {
    const shown: Array<string | null> = [];
    const result = showingProgress(
      (line) => shown.push(line),
      async (onProgress) => {
        await vi.advanceTimersByTimeAsync(5000);
        expect(shown).toEqual([]);
        onProgress({ phase: "fingerprint", table: "orders", tablesDone: 1, tablesTotal: 3 });
        await vi.advanceTimersByTimeAsync(2000);
        expect(shown.at(-1)).toMatch(/^. table 2 of 3: orders {2}· {2}2s$/u);
        return "done";
      }
    );
    expect(await result).toBe("done");
    expect(shown.at(-1)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("takes the line away when the comparison fails", async () => {
    const shown: Array<string | null> = [];
    await expect(
      showingProgress(
        (line) => shown.push(line),
        () => Promise.reject(new Error("no such luck"))
      )
    ).rejects.toThrow("no such luck");
    expect(shown).toEqual([null]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

import { describe, expect, it } from "vitest";

import { unfinishedCount, unfinishedLines } from "./unfinished-lines";

describe("unfinishedLines", () => {
  it("names each unfinished copy with its size, when that is known", () => {
    expect(unfinishedLines([])).toEqual([]);

    expect(
      unfinishedLines([
        { name: "shop_snapshot_next", sizeBytes: 733 * 1024 ** 2 },
        { name: "shop_snapshot_next_bak", sizeBytes: null },
      ])
    ).toEqual(["2 unfinished copies, left by a stopped command:", "", "  shop_snapshot_next", "    733 MB", "  shop_snapshot_next_bak"]);
  });

  it("counts them", () => {
    expect([unfinishedCount([1]), unfinishedCount([1, 2])]).toEqual(["1 unfinished copy", "2 unfinished copies"]);
  });
});

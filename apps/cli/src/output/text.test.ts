import { describe, expect, it } from "vitest";

import { formatAge } from "./text";

const NOW = Date.parse("2026-12-15T12:00:00Z");

describe("formatAge", () => {
  it.each([
    [0, "just now"],
    [59, "59m ago"],
    [60, "1h ago"],
    [47 * 60, "47h ago"],
    [48 * 60, "2d ago"],
  ])("%d minutes → %s", (minutes, text) => expect(formatAge(new Date(NOW - minutes * 60_000).toISOString(), NOW)).toBe(text));

  it("survives a hand-edited timestamp", () => expect(formatAge("nonsense", NOW)).toBe("at an unknown time"));
});

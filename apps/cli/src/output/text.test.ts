import { describe, expect, it } from "vitest";

import { formatAge, keycap } from "./text";

const NOW = Date.parse("2026-12-15T12:00:00Z");

describe("keycap", () => {
  it("is as wide in colour as without, and dim while the key does nothing", () => {
    expect(keycap("d", false)).toBe("[d]");
    expect(keycap("d", true)).toBe("\u001B[7m d \u001B[27m");
    expect(keycap("d", true, true)).toBe("\u001B[2m d \u001B[22m");
  });
});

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

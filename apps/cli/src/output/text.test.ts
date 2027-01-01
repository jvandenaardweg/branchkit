import { describe, expect, it } from "vitest";

import { copyOfText, formatAge, inDoubleQuotes, keycap, otherUseText } from "./text";

const NOW = Date.parse("2026-12-15T12:00:00Z");

describe("keycap", () => {
  it("is as wide in colour as without", () => {
    expect(keycap("d", false)).toBe("[d]");
    expect(keycap("d", true)).toBe("\u001B[7m d \u001B[27m");
  });
});

describe("inDoubleQuotes", () => {
  it("keeps the shell from reading anything in it", () => {
    expect(inDoubleQuotes('INSERT INTO "a$b"."`c`\\d"')).toBe('INSERT INTO \\"a\\$b\\".\\"\\`c\\`\\\\d\\"');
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

describe("copyOfText", () => {
  it("says how old the copied data is, when the snapshot has the moment it was taken", () => {
    expect(copyOfText("shop_dev", new Date(NOW - 6 * 60_000).toISOString(), NOW)).toBe("a copy of shop_dev as of 6m ago");
    expect(copyOfText("shop_dev", null, NOW)).toBe("a copy of shop_dev");
    expect(copyOfText("shop_dev", undefined, NOW)).toBe("a copy of shop_dev");
  });
});

it("otherUseText says where another clone uses a database, as far as that is known", () => {
  const use = (branch: string | null) => otherUseText("shop_dev_a", { branch, path: "/me/shop-2" }, "/me");

  expect(use("a")).toBe("another clone of this repository still uses shop_dev_a: ~/shop-2 (a)");
  expect(use(null)).toBe("another clone of this repository still uses shop_dev_a: ~/shop-2");
  expect(otherUseText("shop_dev_a", "unsure", "/me")).toBe("another clone of this repository may still use shop_dev_a");
  expect(otherUseText("shop_dev_a", null, "/me")).toBeNull();
});

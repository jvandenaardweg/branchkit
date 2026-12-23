import { describe, expect, it } from "vitest";

import { clip, shorten, wrap } from "./text";
import { padEnd, takeEnd, takeStart, textWidth } from "./text-width";

const FAMILY = "👨‍👩‍👧";

describe("text measured in columns", () => {
  it("counts wide characters and emoji as two, colour codes as none", () => {
    expect(textWidth("データ")).toBe(6);
    expect(textWidth("🚀")).toBe(2);
    expect(textWidth(FAMILY)).toBe(2);
    expect(textWidth("\u001B[31mred\u001B[39m")).toBe(3);
    // Every symbol the views draw themselves.
    expect(textWidth("●◇◌◆○▲✓·✕├─│└…❯⌂←↑↓✗⠼")).toBe(21);
  });

  it("cuts from either end without splitting a character", () => {
    expect(takeStart("データ", 5)).toBe("デー");
    expect(takeEnd("データ", 5)).toBe("ータ");
    expect(takeStart(`${FAMILY}x`, 1)).toBe("");
    expect(takeStart("abc", 0)).toBe("");
    expect(takeEnd("abc", 0)).toBe("");
  });

  it("pads, shortens and wraps to columns", () => {
    expect(padEnd("データ", 8)).toBe("データ  ");
    expect(textWidth(shorten("~/プロジェクト/データベース/🚀-launch", 20))).toBeLessThanOrEqual(20);
    expect(shorten("~/a/データ", 10)).toBe("~/a/データ");
    expect(wrap("データ ベース", 8)).toEqual(["データ", "ベース"]);
  });

  it("clips a coloured line to columns, and puts nothing after the cut", () => {
    expect(clip("\u001B[31mデータ\u001B[39mab", 5)).toBe("\u001B[31mデー\u001B[39m");
    expect(clip("\u001B[31mab\u001B[39mcd", 3)).toBe("\u001B[31mab\u001B[39mc");
  });
});

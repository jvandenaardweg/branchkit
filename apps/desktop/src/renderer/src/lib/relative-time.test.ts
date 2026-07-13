import { describe, expect, it } from "vitest";

import { relativeTime, relativeTimeFromEpochSeconds, relativeTimeFromIso } from "./relative-time";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);

describe("relativeTime", () => {
  it.each([
    [0, "just now"],
    [29_000, "just now"],
    [5 * MINUTE, "5m ago"],
    [59 * MINUTE, "59m ago"],
    [90 * MINUTE, "2h ago"],
    [23 * HOUR, "23h ago"],
    [3 * DAY, "3d ago"],
    [6 * DAY, "6d ago"],
    [14 * DAY, "2w ago"],
    [30 * DAY, "4w ago"],
    [60 * DAY, "2mo ago"],
    [330 * DAY, "11mo ago"],
    [730 * DAY, "2y ago"],
  ])("labels an age of %ims as %s", (age, label) => {
    expect(relativeTime(NOW - age, NOW)).toBe(label);
  });

  it("clamps a future timestamp to 'just now' (clock skew)", () => {
    expect(relativeTime(NOW + 5 * MINUTE, NOW)).toBe("just now");
  });
});

describe("relativeTimeFromIso / relativeTimeFromEpochSeconds", () => {
  it("parses an ISO string", () => {
    expect(relativeTimeFromIso(new Date(NOW - 2 * HOUR).toISOString(), NOW)).toBe("2h ago");
  });

  it("treats git timestamps as epoch seconds, not milliseconds", () => {
    expect(relativeTimeFromEpochSeconds((NOW - 3 * DAY) / 1000, NOW)).toBe("3d ago");
  });
});

import { describe, expect, it } from "vitest";

import { majorFromVersionNum, pickPgMajor, toolsCompatibilityWarning } from "./pg-major";

describe("majorFromVersionNum", () => {
  it("extracts the major from server_version_num", () => {
    expect(majorFromVersionNum(160_014)).toBe(16);
    expect(majorFromVersionNum(180_004)).toBe(18);
    expect(majorFromVersionNum(90_624)).toBe(9);
  });
});

describe("toolsCompatibilityWarning", () => {
  it("returns undefined for servers covered by a bundled major", () => {
    expect(toolsCompatibilityWarning("16.14", 16, [16, 18])).toBeUndefined();
    expect(toolsCompatibilityWarning("17.2", 17, [16, 18])).toBeUndefined();
    expect(toolsCompatibilityWarning("18.1", 18, [16, 18])).toBeUndefined();
    expect(toolsCompatibilityWarning("15.3", 15, [16, 18])).toBeUndefined();
  });

  it("warns when the server is newer than every bundled major", () => {
    const warning = toolsCompatibilityWarning("19.0", 19, [16, 18]);

    expect(warning).toContain("Postgres 19.0 is newer");
    expect(warning).toContain("v18");
  });

  it("stays silent when nothing is bundled or the major is unknown", () => {
    expect(toolsCompatibilityWarning("19.0", 19, [])).toBeUndefined();
    expect(toolsCompatibilityWarning("", Number.NaN, [16, 18])).toBeUndefined();
  });
});

describe("pickPgMajor", () => {
  it("returns null when nothing is bundled", () => {
    expect(pickPgMajor([], 16)).toBeNull();
    expect(pickPgMajor([], null)).toBeNull();
  });

  it("prefers the exact server major", () => {
    expect(pickPgMajor([16, 18], 16)).toBe(16);
    expect(pickPgMajor([16, 18], 18)).toBe(18);
  });

  it("picks the smallest bundled major above an unbundled server", () => {
    expect(pickPgMajor([16, 18], 15)).toBe(16);
    expect(pickPgMajor([16, 18], 17)).toBe(18);
  });

  it("falls back to the newest bundled major for a newer server", () => {
    expect(pickPgMajor([16, 18], 19)).toBe(18);
  });

  it("picks the newest when the server major is unknown", () => {
    expect(pickPgMajor([16, 18], null)).toBe(18);
  });

  it("does not depend on input ordering", () => {
    expect(pickPgMajor([18, 16], 15)).toBe(16);
  });
});

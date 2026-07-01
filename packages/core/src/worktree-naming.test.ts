import { describe, expect, it } from "vitest";
import {
  BASE_DB,
  backupDbName,
  devDbNameForBranch,
  findSlugCollisions,
  isBackupDbName,
  MAX_IDENTIFIER_LENGTH,
  parseBackupTimestamp,
  slugifyBranch,
} from "./worktree-naming";

describe("slugifyBranch", () => {
  it("lowercases and replaces non-alphanumerics", () => {
    expect(slugifyBranch("feature/foo-bar")).toBe("feature_foo_bar");
  });

  it("trims leading and trailing underscores", () => {
    expect(slugifyBranch("/weird/")).toBe("weird");
  });

  it("truncates long branch names to fit postgres identifier limit", () => {
    const longBranch = "a".repeat(100);
    const slug = slugifyBranch(longBranch);
    expect(`acme_dev_${slug}`.length).toBeLessThanOrEqual(MAX_IDENTIFIER_LENGTH);
  });

  it("collides for branches that normalize to the same slug", () => {
    expect(slugifyBranch("feature/foo")).toBe(slugifyBranch("feature-foo"));
  });
});

describe("devDbNameForBranch", () => {
  it("prefixes slug with dev db prefix", () => {
    expect(devDbNameForBranch("main")).toBe("acme_dev_main");
  });
});

describe("backupDbName", () => {
  it("embeds timestamp after backup infix", () => {
    expect(backupDbName("20260630120000")).toBe(`${BASE_DB}_bak_20260630120000`);
  });
});

describe("parseBackupTimestamp", () => {
  it("parses backup db names to ISO timestamps", () => {
    const name = backupDbName("20260630143022");
    expect(parseBackupTimestamp(name)).toBe("2026-06-30T14:30:22.000Z");
  });

  it("returns null for unrelated database names", () => {
    expect(parseBackupTimestamp("acme_dev_feature")).toBeNull();
  });
});

describe("isBackupDbName", () => {
  it("accepts timestamped backup names", () => {
    expect(isBackupDbName(backupDbName("20260630143022"))).toBe(true);
  });

  it("rejects worktree and base names", () => {
    expect(isBackupDbName("acme_dev_main")).toBe(false);
    expect(isBackupDbName(BASE_DB)).toBe(false);
  });
});

describe("findSlugCollisions", () => {
  it("groups branches that map to the same dev database", () => {
    const collisions = findSlugCollisions(["feature/foo", "feature-foo", "other-branch"]);
    expect(collisions.size).toBe(1);
    expect(collisions.get("acme_dev_feature_foo")).toEqual(["feature/foo", "feature-foo"]);
  });
});

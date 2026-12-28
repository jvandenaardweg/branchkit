import type { RepoDirPick } from "@shared/domain";
import { describe, expect, it } from "vitest";

import { setupProjectSchema } from "./setup-project-schema";

const repo: RepoDirPick = {
  defaultName: "app",
  drizzleMigrationsPath: null,
  isGitRepo: true,
  path: "/repo",
  prismaMigrationsPath: null,
};

const valid = {
  name: "My app",
  orm: "prisma" as const,
  repo,
  connection: "postgres://user:pass@localhost:5432/app_development",
};

function failedPaths(input: unknown): string[] {
  const result = setupProjectSchema.safeParse(input);

  return result.success ? [] : result.error.issues.map((issue) => issue.path.join("."));
}

describe("setupProjectSchema", () => {
  it("accepts a complete valid input", () => {
    expect(setupProjectSchema.safeParse(valid).success).toBe(true);
  });

  it("rejects a blank or whitespace-only name", () => {
    expect(failedPaths({ ...valid, name: "" })).toContain("name");
    expect(failedPaths({ ...valid, name: "   " })).toContain("name");
  });

  it("rejects the null ORM (picker starts blank; the user must choose)", () => {
    expect(failedPaths({ ...valid, orm: null })).toContain("orm");
  });

  it("rejects a missing repo and a picked dir that is not a git repo", () => {
    expect(failedPaths({ ...valid, repo: null })).toContain("repo");
    expect(failedPaths({ ...valid, repo: { ...repo, isGitRepo: false } })).toContain("repo");
  });

  it("rejects a non-postgres connection URL", () => {
    expect(failedPaths({ ...valid, connection: "mysql://localhost:3306/app" })).toContain("connection");
    expect(failedPaths({ ...valid, connection: "not a url" })).toContain("connection");
  });

  it("rejects a connection without a database name", () => {
    expect(failedPaths({ ...valid, connection: "postgres://localhost:5432/" })).toContain("connection");
  });

  it("rejects a database name that cannot derive safe worktree names", () => {
    // Hyphens fail assertSafeIdentifier, so defaultNamingForBase throws — the same
    // gate project creation applies, surfaced as form invalidity.
    expect(failedPaths({ ...valid, connection: "postgres://localhost:5432/my-db" })).toContain("connection");
  });
});

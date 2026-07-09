import { describe, expect, it } from "vitest";

import { buildMigrationDiff, isSafeMigrationName, scanMigration, scanMigrationSql, splitSqlStatements, sumCounts } from "./migration-sql";

describe("splitSqlStatements", () => {
  it("splits on top-level semicolons and trims", () => {
    expect(splitSqlStatements("CREATE TABLE a (id int);\nDROP TABLE b;")).toEqual(["CREATE TABLE a (id int)", "DROP TABLE b"]);
  });

  it("keeps a semicolon inside a single-quoted string", () => {
    expect(splitSqlStatements("INSERT INTO t VALUES (';');")).toEqual(["INSERT INTO t VALUES (';')"]);
  });

  it("honours '' escapes inside strings", () => {
    expect(splitSqlStatements("SELECT 'a''; b'; SELECT 2;")).toEqual(["SELECT 'a''; b'", "SELECT 2"]);
  });

  it("keeps a semicolon inside a quoted identifier", () => {
    expect(splitSqlStatements('ALTER TABLE "we;ird" ADD COLUMN a int;')).toEqual(['ALTER TABLE "we;ird" ADD COLUMN a int']);
  });

  it("keeps a whole $$ dollar-quoted body with semicolons as one statement", () => {
    const sql = "CREATE FUNCTION f() RETURNS void AS $$ BEGIN raise notice 'x;y'; END; $$ LANGUAGE plpgsql;";
    expect(splitSqlStatements(sql)).toEqual(["CREATE FUNCTION f() RETURNS void AS $$ BEGIN raise notice 'x;y'; END; $$ LANGUAGE plpgsql"]);
  });

  it("handles $tag$ dollar-quoting", () => {
    const sql = "DO $body$ BEGIN perform 1; END $body$;";
    expect(splitSqlStatements(sql)).toEqual(["DO $body$ BEGIN perform 1; END $body$"]);
  });

  it("strips line comments and drops comment-only fragments", () => {
    expect(splitSqlStatements("-- a comment\nSELECT 1; -- trailing\n; -- only a comment\n")).toEqual(["SELECT 1"]);
  });

  it("strips drizzle's `--> statement-breakpoint` separator like any other line comment", () => {
    const sql = "CREATE TABLE a (id int);\n--> statement-breakpoint\nCREATE TABLE b (id int);";
    expect(splitSqlStatements(sql)).toEqual(["CREATE TABLE a (id int)", "CREATE TABLE b (id int)"]);
  });

  it("strips nested block comments without fusing tokens", () => {
    expect(splitSqlStatements("SELECT/* a /* nested */ b */1; /* whole */")).toEqual(["SELECT 1"]);
  });

  it("keeps a trailing unterminated statement", () => {
    expect(splitSqlStatements("SELECT 1;\nSELECT 2")).toEqual(["SELECT 1", "SELECT 2"]);
  });

  it("keeps an unterminated trailing string", () => {
    expect(splitSqlStatements("SELECT 'abc")).toEqual(["SELECT 'abc"]);
  });

  it("returns [] for comment-only or empty input", () => {
    expect(splitSqlStatements("-- nothing here\n/* or here */\n\n")).toEqual([]);
    expect(splitSqlStatements("")).toEqual([]);
  });
});

describe("scanMigrationSql classification", () => {
  const cases: Array<{ expected: string; name: string; severity: string; sql: string }> = [
    { name: "DROP TABLE", severity: "destructive", expected: "drop_table", sql: 'DROP TABLE "users";' },
    { name: "DROP COLUMN", severity: "destructive", expected: "drop_column", sql: 'ALTER TABLE "users" DROP COLUMN "email";' },
    {
      name: "ADD COLUMN NOT NULL without DEFAULT",
      severity: "destructive",
      expected: "add_column_not_null",
      sql: 'ALTER TABLE "users" ADD COLUMN "age" integer NOT NULL;',
    },
    {
      name: "SET NOT NULL",
      severity: "destructive",
      expected: "set_not_null",
      sql: 'ALTER TABLE "users" ALTER COLUMN "name" SET NOT NULL;',
    },
    {
      name: "ALTER COLUMN TYPE",
      severity: "warn",
      expected: "alter_column_type",
      sql: 'ALTER TABLE "users" ALTER COLUMN "name" TYPE varchar(120);',
    },
    {
      name: "ALTER COLUMN SET DATA TYPE",
      severity: "warn",
      expected: "alter_column_type",
      sql: 'ALTER TABLE "users" ALTER COLUMN "name" SET DATA TYPE text;',
    },
    { name: "DROP INDEX", severity: "warn", expected: "drop_index", sql: 'DROP INDEX "users_name_idx";' },
    { name: "DROP CONSTRAINT", severity: "warn", expected: "drop_constraint", sql: 'ALTER TABLE "users" DROP CONSTRAINT "users_pkey";' },
    { name: "DROP TYPE", severity: "warn", expected: "drop_type", sql: 'DROP TYPE "Role";' },
    { name: "CREATE INDEX", severity: "info", expected: "other", sql: 'CREATE INDEX "users_name_idx" ON "users" ("name");' },
    { name: "CREATE TABLE", severity: "info", expected: "other", sql: 'CREATE TABLE "posts" ("id" serial, "body" text);' },
  ];

  it.each(cases)("classifies $name as $severity/$expected", ({ expected, severity, sql }) => {
    const { statements } = scanMigrationSql(sql);
    expect(statements).toHaveLength(1);
    expect(statements[0].severity).toBe(severity);
    expect(statements[0].kind).toBe(expected);
  });

  it("is case-insensitive", () => {
    expect(scanMigrationSql('drop table "users";').statements[0].severity).toBe("destructive");
  });

  it("treats ADD COLUMN NOT NULL DEFAULT as info (safe backfill)", () => {
    const { statements } = scanMigrationSql('ALTER TABLE "users" ADD COLUMN "flag" boolean NOT NULL DEFAULT false;');
    expect(statements[0].severity).toBe("info");
    expect(statements[0].kind).toBe("other");
  });

  it("does not misclassify keywords inside strings or identifiers", () => {
    const { statements } = scanMigrationSql("COMMENT ON TABLE t IS 'we will drop table later';");
    expect(statements[0].severity).toBe("info");
  });

  it("takes the most severe action in a multi-action ALTER TABLE", () => {
    const { statements, counts } = scanMigrationSql('ALTER TABLE "t" ADD COLUMN "a" int NOT NULL DEFAULT 0, DROP COLUMN "b";');
    expect(statements[0].severity).toBe("destructive");
    expect(statements[0].kind).toBe("drop_column");
    expect(counts).toEqual({ destructive: 1, total: 1, warn: 0 });
  });

  it("keeps DEFAULT detection scoped to its own clause", () => {
    const { statements } = scanMigrationSql('ALTER TABLE "t" ADD COLUMN "a" int DEFAULT 0, ADD COLUMN "b" int NOT NULL;');
    expect(statements[0].severity).toBe("destructive");
    expect(statements[0].kind).toBe("add_column_not_null");
  });

  it("rolls up counts across statements", () => {
    const { counts } = scanMigrationSql('DROP TABLE "a"; DROP INDEX "i"; CREATE INDEX "j" ON "a" ("x");');
    expect(counts).toEqual({ destructive: 1, total: 3, warn: 1 });
  });
});

describe("scanMigration", () => {
  it("marks null SQL unreadable with zero counts", () => {
    expect(scanMigration(null)).toEqual({ counts: { destructive: 0, total: 0, warn: 0 }, statements: [], unreadable: true });
  });
});

describe("sumCounts", () => {
  it("returns zeros for empty input", () => {
    expect(sumCounts([])).toEqual({ destructive: 0, total: 0, warn: 0 });
  });

  it("adds field-wise", () => {
    expect(
      sumCounts([
        { destructive: 1, total: 3, warn: 1 },
        { destructive: 2, total: 5, warn: 0 },
      ])
    ).toEqual({ destructive: 3, total: 8, warn: 1 });
  });
});

describe("isSafeMigrationName", () => {
  it("accepts a normal migration folder name", () => {
    expect(isSafeMigrationName("20260701093012_add_citext")).toBe(true);
  });

  it("rejects empty and traversal attempts", () => {
    for (const bad of ["", "..", "../etc", "a/b", "a\\b", "foo/../bar"]) {
      expect(isSafeMigrationName(bad)).toBe(false);
    }
  });
});

describe("buildMigrationDiff", () => {
  const assessment = { ahead: ["m_ahead"], behind: ["m_behind"], pending: ["m_pending"] };
  const sqlByDirName: Record<string, string> = {
    "/wt\0m_ahead": 'DROP TABLE "gone";',
    "/wt\0m_pending": 'CREATE INDEX "i" ON "t" ("x");',
    "/main\0m_behind": 'ALTER TABLE "t" ALTER COLUMN "c" TYPE text;',
  };

  it("orders ahead → pending → behind and reads each set from the right dir", async () => {
    const reads: Array<{ dir: string; name: string }> = [];
    const diff = await buildMigrationDiff({
      assessment,
      mainDir: "/main",
      worktreeDir: "/wt",
      readMigrationSql: (dir, name) => {
        reads.push({ dir, name });
        return Promise.resolve(sqlByDirName[`${dir}\0${name}`] ?? null);
      },
    });

    expect(diff.migrations.map((m) => [m.migration, m.relation])).toEqual([
      ["m_ahead", "ahead"],
      ["m_pending", "pending"],
      ["m_behind", "behind"],
    ]);
    // ahead + pending read from /wt, behind read from /main.
    expect(reads).toContainEqual({ dir: "/wt", name: "m_ahead" });
    expect(reads).toContainEqual({ dir: "/wt", name: "m_pending" });
    expect(reads).toContainEqual({ dir: "/main", name: "m_behind" });
    expect(diff.counts).toEqual({ destructive: 1, total: 3, warn: 1 });
  });

  it("keeps an unreadable entry (null sql) with an unreadable flag", async () => {
    const diff = await buildMigrationDiff({
      assessment: { ahead: ["gone"], behind: [], pending: [] },
      mainDir: null,
      worktreeDir: "/wt",
      readMigrationSql: () => Promise.resolve(null),
    });
    expect(diff.migrations).toHaveLength(1);
    expect(diff.migrations[0].unreadable).toBe(true);
    expect(diff.counts).toEqual({ destructive: 0, total: 0, warn: 0 });
  });

  it("does not invoke the reader for behind entries when mainDir is null", async () => {
    let called = 0;
    const diff = await buildMigrationDiff({
      assessment: { ahead: [], behind: ["m_behind"], pending: [] },
      mainDir: null,
      worktreeDir: "/wt",
      readMigrationSql: () => {
        called += 1;
        return Promise.resolve("SELECT 1;");
      },
    });
    expect(called).toBe(0);
    expect(diff.migrations[0].unreadable).toBe(true);
    expect(diff.migrations[0].relation).toBe("behind");
  });
});

describe("maskLiterals via scanMigrationSql", () => {
  it("masks an escaped '' quote inside a string literal", () => {
    const { statements, counts } = scanMigrationSql("COMMENT ON TABLE t IS 'a''drop table b';");
    expect(statements[0].severity).toBe("info");
    expect(counts.destructive).toBe(0);
  });

  it("masks a destructive keyword inside a dollar-quoted body", () => {
    const sql = "CREATE FUNCTION f() RETURNS void AS $$ DROP TABLE x; $$ LANGUAGE plpgsql;";
    expect(scanMigrationSql(sql).counts.destructive).toBe(0);
  });
});

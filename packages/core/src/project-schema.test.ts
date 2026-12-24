import { describe, expect, it } from "vitest";

import {
  AUTO_FETCH_INTERVAL_MINUTES,
  connectionStringSchema,
  DEFAULT_PROVISIONING,
  injectionSchema,
  migrationSchema,
  namingSchema,
  type ProjectInput,
  projectInputSchema,
  provisioningSchema,
} from "./project-schema";

/** A fully-valid input; each test overrides only the field under test. */
const VALID: ProjectInput = {
  name: "App",
  repoDir: "/repo",
  baseConnectionString: "postgres://u:pw@localhost:5432/app_dev",
  naming: { baseDbName: "app_dev", snapshotDbName: "app_snapshot", devDbPrefix: "app_wt_", backupInfix: "_bak_" },
  migration: { type: "prisma", migrationsPath: "prisma/migrations" },
  injection: { mode: "file", targetFile: ".env.local", key: "DATABASE_URL" },
  provisioning: { autoDrop: false, autoEnsure: false, notifyOnSuccess: true, shadowDb: false },
};

/** The single message main surfaces to the renderer (parity with `validate()`). */
function firstError(input: unknown): string | null {
  const result = projectInputSchema.safeParse(input);
  return result.success ? null : result.error.issues[0].message;
}

describe("projectInputSchema", () => {
  it("accepts a fully-valid input", () => {
    expect(projectInputSchema.safeParse(VALID).success).toBe(true);
  });

  describe("name / repoDir", () => {
    it("accepts a name that needs trimming", () => {
      expect(projectInputSchema.safeParse({ ...VALID, name: "  App " }).success).toBe(true);
    });

    it("rejects a blank name", () => {
      expect(firstError({ ...VALID, name: "   " })).toMatch(/project name is required/);
    });

    it("rejects a blank repository directory", () => {
      expect(firstError({ ...VALID, repoDir: "  " })).toMatch(/repository directory is required/);
    });
  });

  describe("baseConnectionString", () => {
    it("allows a blank connection (keeps the stored secret on update)", () => {
      expect(projectInputSchema.safeParse({ ...VALID, baseConnectionString: "" }).success).toBe(true);
    });

    it("allows an absent connection", () => {
      const { baseConnectionString: _baseConnectionString, ...withoutConnection } = VALID;
      expect(projectInputSchema.safeParse(withoutConnection).success).toBe(true);
    });

    it("rejects a non-postgres URL", () => {
      expect(firstError({ ...VALID, baseConnectionString: "mysql://u@h/db" })).toMatch(/must start with postgres/);
    });

    it("rejects a string that is not a valid URL", () => {
      expect(firstError({ ...VALID, baseConnectionString: "not a url" })).toMatch(/not a valid postgres:\/\/ URL/);
    });

    it("rejects a connection with no database name", () => {
      expect(firstError({ ...VALID, baseConnectionString: "postgres://u:pw@localhost:5432" })).toMatch(/must include a database name/);
    });
  });

  describe("naming", () => {
    it("rejects an unsafe snapshot database name", () => {
      expect(firstError({ ...VALID, naming: { ...VALID.naming, snapshotDbName: "bad name; DROP" } })).toMatch(/only letters/);
    });

    it("rejects an unsafe base database name", () => {
      expect(firstError({ ...VALID, naming: { ...VALID.naming, baseDbName: "bad-name" } })).toMatch(/only letters/);
    });

    it("rejects an over-length worktree prefix", () => {
      expect(firstError({ ...VALID, naming: { ...VALID.naming, devDbPrefix: "x".repeat(41) } })).toMatch(/max 40/);
    });

    it("rejects a backup infix that is not a safe identifier", () => {
      expect(firstError({ ...VALID, naming: { ...VALID.naming, backupInfix: "-bak-" } })).toMatch(/only letters/);
    });

    it("rejects a prefix that collides with the base/snapshot namespace", () => {
      expect(firstError({ ...VALID, naming: { ...VALID.naming, devDbPrefix: "app_" } })).toMatch(/prefix of the base or snapshot/);
    });
  });

  describe("migration", () => {
    it("accepts prisma with no migrationsPath set", () => {
      expect(projectInputSchema.safeParse({ ...VALID, migration: { type: "prisma" } }).success).toBe(true);
    });

    it("accepts type: none even with a blank migrationsPath", () => {
      expect(projectInputSchema.safeParse({ ...VALID, migration: { type: "none", migrationsPath: "  " } }).success).toBe(true);
    });

    it("rejects a prisma migrationsPath that is present but blank", () => {
      expect(firstError({ ...VALID, migration: { type: "prisma", migrationsPath: "   " } })).toMatch(/migrationsPath cannot be blank/);
    });

    it("rejects an unknown migration type", () => {
      expect(projectInputSchema.safeParse({ ...VALID, migration: { type: "flyway" } }).success).toBe(false);
    });

    it("accepts drizzle with no migrationsPath set", () => {
      expect(projectInputSchema.safeParse({ ...VALID, migration: { type: "drizzle" } }).success).toBe(true);
    });

    it("accepts a drizzle migrate strategy", () => {
      expect(projectInputSchema.safeParse({ ...VALID, migration: { type: "drizzle", migrateStrategy: "migrate" } }).success).toBe(true);
    });

    it("accepts a drizzle push strategy with a migrationsPath", () => {
      expect(
        projectInputSchema.safeParse({ ...VALID, migration: { type: "drizzle", migrateStrategy: "push", migrationsPath: "drizzle" } })
          .success
      ).toBe(true);
    });

    it("rejects a prisma-only strategy on a drizzle migration", () => {
      expect(projectInputSchema.safeParse({ ...VALID, migration: { type: "drizzle", migrateStrategy: "migrate-deploy" } }).success).toBe(
        false
      );
    });

    it("rejects a drizzle-only strategy on a prisma migration", () => {
      expect(projectInputSchema.safeParse({ ...VALID, migration: { type: "prisma", migrateStrategy: "push" } }).success).toBe(false);
    });

    it("rejects a drizzle migrationsPath that is present but blank", () => {
      expect(firstError({ ...VALID, migration: { type: "drizzle", migrationsPath: "   " } })).toMatch(/migrationsPath cannot be blank/);
    });

    it("accepts a legacy-shaped prisma payload with a strategy and path", () => {
      expect(
        projectInputSchema.safeParse({
          ...VALID,
          migration: { type: "prisma", migrateStrategy: "migrate-deploy", migrationsPath: "prisma/migrations" },
        }).success
      ).toBe(true);
    });

    it("strips stray legacy keys from a none migration", () => {
      const result = projectInputSchema.safeParse({ ...VALID, migration: { type: "none", migrateStrategy: "migrate-deploy" } });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.migration).toEqual({ type: "none" });
      }
    });
  });

  describe("injection", () => {
    it("accepts display mode with no target/key", () => {
      expect(projectInputSchema.safeParse({ ...VALID, injection: { mode: "display" } }).success).toBe(true);
    });

    it("accepts a valid relative file target", () => {
      expect(
        projectInputSchema.safeParse({ ...VALID, injection: { mode: "file", targetFile: "config/.env", key: "DATABASE_URL" } }).success
      ).toBe(true);
    });

    it("rejects file injection missing the key", () => {
      expect(firstError({ ...VALID, injection: { mode: "file", targetFile: "sub/.env", key: "  " } })).toMatch(/file injection requires/);
    });

    it("rejects file injection missing the target file", () => {
      expect(firstError({ ...VALID, injection: { mode: "file", key: "DATABASE_URL" } })).toMatch(/file injection requires/);
    });

    it("rejects an absolute POSIX target", () => {
      expect(firstError({ ...VALID, injection: { mode: "file", targetFile: "/etc/evil", key: "K" } })).toMatch(/relative path/);
    });

    it("says which field is wrong, and does not take blanks for a value", () => {
      const problem = (injection: ProjectInput["injection"]) =>
        injectionSchema.safeParse(injection).error?.issues.map((issue) => issue.path);
      expect(problem({ command: " ", mode: "command" })).toEqual([["command"]]);
      expect(problem({ mode: "command" })).toEqual([["command"]]);
      expect(problem({ key: " ", mode: "file", targetFile: ".env" })).toEqual([["key"]]);
      expect(problem({ mode: "file", targetFile: ".env" })).toEqual([["key"]]);
      expect(problem({ key: "DATABASE_URL", mode: "file", targetFile: "  " })).toEqual([["targetFile"]]);
      for (const targetFile of ["\\server\\share", "\\x", " /etc/x", "D:/x", "a\\..\\..\\x", "a/.."]) {
        expect(problem({ key: "DATABASE_URL", mode: "file", targetFile }), targetFile).toEqual([["targetFile"]]);
      }
      // Not a drive, and not a way up.
      for (const targetFile of ["ab:/x", "a..b/.env", "x\\"]) {
        expect(problem({ key: "DATABASE_URL", mode: "file", targetFile }), targetFile).toBeUndefined();
      }
    });

    it("rejects an absolute Windows target", () => {
      expect(firstError({ ...VALID, injection: { mode: "file", targetFile: "C:\\evil", key: "K" } })).toMatch(/relative path/);
    });

    it("rejects a target that escapes the worktree with ..", () => {
      expect(firstError({ ...VALID, injection: { mode: "file", targetFile: "../evil.env", key: "K" } })).toMatch(/relative path/);
    });

    it("accepts file + autoDetect with no target file", () => {
      expect(projectInputSchema.safeParse({ ...VALID, injection: { mode: "file", key: "DATABASE_URL", autoDetect: true } }).success).toBe(
        true
      );
    });

    it("still validates an explicit target under autoDetect", () => {
      expect(firstError({ ...VALID, injection: { mode: "file", key: "K", autoDetect: true, targetFile: "../evil.env" } })).toMatch(
        /relative path/
      );
    });

    it("accepts both write formats", () => {
      for (const format of ["dotenv", "shell"] as const) {
        expect(
          projectInputSchema.safeParse({ ...VALID, injection: { mode: "file", targetFile: ".envrc", key: "K", format } }).success
        ).toBe(true);
      }
    });

    it("accepts command mode with a command", () => {
      expect(
        projectInputSchema.safeParse({ ...VALID, injection: { mode: "command", command: "echo $BRANCHKIT_DATABASE_URL" } }).success
      ).toBe(true);
    });

    it("rejects command mode without a command", () => {
      expect(firstError({ ...VALID, injection: { mode: "command", command: "  " } })).toMatch(/command injection requires/);
    });
  });

  describe("autoFetchIntervalMinutes", () => {
    it("accepts every preset cadence and absent (optional field)", () => {
      for (const minutes of AUTO_FETCH_INTERVAL_MINUTES) {
        expect(projectInputSchema.safeParse({ ...VALID, autoFetchIntervalMinutes: minutes }).success).toBe(true);
      }
      expect(projectInputSchema.safeParse(VALID).success).toBe(true);
    });

    it("rejects a value outside the presets", () => {
      expect(projectInputSchema.safeParse({ ...VALID, autoFetchIntervalMinutes: 7 }).success).toBe(false);
      expect(projectInputSchema.safeParse({ ...VALID, autoFetchIntervalMinutes: "5" }).success).toBe(false);
    });
  });

  describe("issue ordering (single-message parity)", () => {
    it("reports the name error before a connection error", () => {
      expect(firstError({ ...VALID, name: "  ", baseConnectionString: "mysql://x" })).toMatch(/project name is required/);
    });
  });
});

describe("standalone schemas", () => {
  it("connectionStringSchema treats blank/undefined as valid but a bad URL as invalid", () => {
    expect(connectionStringSchema.safeParse("").success).toBe(true);
    expect(connectionStringSchema.safeParse(undefined).success).toBe(true);
    expect(connectionStringSchema.safeParse("mysql://x").success).toBe(false);
    expect(connectionStringSchema.safeParse("postgres://u@h:5432/db").success).toBe(true);
  });

  it("namingSchema rejects an unsafe identifier", () => {
    expect(namingSchema.safeParse({ ...VALID.naming, snapshotDbName: "bad name" }).success).toBe(false);
  });

  it("migrationSchema and injectionSchema round-trip valid values", () => {
    expect(migrationSchema.safeParse({ type: "none" }).success).toBe(true);
    expect(injectionSchema.safeParse({ mode: "display" }).success).toBe(true);
  });

  it("migrationSchema reports a blank migrationsPath at the migrationsPath path, for prisma and drizzle alike", () => {
    const prismaResult = migrationSchema.safeParse({ type: "prisma", migrationsPath: "  " });
    const drizzleResult = migrationSchema.safeParse({ type: "drizzle", migrationsPath: "  " });
    expect(prismaResult.success).toBe(false);
    expect(drizzleResult.success).toBe(false);
    if (!prismaResult.success) {
      expect(prismaResult.error.issues[0].path).toEqual(["migrationsPath"]);
    }
    if (!drizzleResult.success) {
      expect(drizzleResult.error.issues[0].path).toEqual(["migrationsPath"]);
    }
  });

  it("provisioningSchema requires all four booleans", () => {
    expect(provisioningSchema.safeParse(DEFAULT_PROVISIONING).success).toBe(true);
    expect(provisioningSchema.safeParse({ autoDrop: false }).success).toBe(false);
  });
});

describe("DEFAULT_PROVISIONING", () => {
  it("has all automatic behaviors off except success notifications", () => {
    expect(DEFAULT_PROVISIONING).toEqual({ autoDrop: false, autoEnsure: false, notifyOnSuccess: true, shadowDb: false });
  });
});

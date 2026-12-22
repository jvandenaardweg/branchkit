/**
 * The shared project-input validation schema — the single source of truth for the
 * rules that BOTH the renderer (via a react-hook-form zodResolver) and the main
 * process ({@link ../../../apps/desktop/src/main/config-store} `ConfigStore.validate`)
 * enforce. It reuses the core naming/connection validators rather than reimplementing
 * them, so the app can never accept an input the DB operations would later reject (or
 * vice versa). This is a 1:1 mirror of the old imperative `validate()`.
 *
 * Only this module imports zod; {@link ./worktree-naming} itself stays dependency-free.
 * It imports {@link assertNamingSafe} and {@link dbNameFromConnectionString} from that
 * dependency-free module (never from worktree-ops, which pulls in node-only deps), so
 * this schema carries nothing that would break the app's sandboxed renderer.
 */
import { z } from "zod";

import { assertNamingSafe, dbNameFromConnectionString } from "./worktree-naming";

// ---------------------------------------------------------------------------
// Naming
// ---------------------------------------------------------------------------

/**
 * The four per-project database identifiers. The cross-field rules (identifier
 * pattern, 63/40 length caps, prefix-vs-base/snapshot collision) all live in
 * assertNamingSafe, so this schema delegates to it verbatim — attaching the thrown
 * message at the naming object root (the ProjectForm surfaces it near the naming card).
 */
export const namingSchema = z
  .object({
    backupInfix: z.string(),
    baseDbName: z.string(),
    devDbPrefix: z.string(),
    snapshotDbName: z.string(),
  })
  .superRefine((naming, ctx) => {
    try {
      assertNamingSafe(naming);
    } catch (error) {
      ctx.addIssue({ code: "custom", message: error instanceof Error ? error.message : String(error) });
    }
  });

// ---------------------------------------------------------------------------
// Connection string
// ---------------------------------------------------------------------------

/**
 * The connection message logic, shared by the schema below. Reproduces the two
 * distinct URL messages from the old `validate()` plus the db-name message. Returns
 * the error string, or null when the connection is a usable postgres:// URL with a
 * database in its path (the value that becomes the base DB name).
 */
function connectionStringError(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "connection string is not a valid postgres:// URL";
  }
  if (!url.protocol.startsWith("postgres")) {
    return "connection string must start with postgres://";
  }
  if (!dbNameFromConnectionString(value)) {
    return "connection string must include a database name — it is used as the base database";
  }
  return null;
}

/**
 * Optional base connection string. A blank/absent value is allowed (on update it keeps
 * the stored secret); a present value must be a postgres:// URL with a database name.
 */
export const connectionStringSchema = z
  .string()
  .optional()
  .superRefine((value, ctx) => {
    if (!value) {
      return;
    }
    const error = connectionStringError(value);
    if (error) {
      ctx.addIssue({ code: "custom", message: error });
    }
  });

// ---------------------------------------------------------------------------
// Migration
// ---------------------------------------------------------------------------

const prismaMigrateStrategySchema = z.enum(["migrate-deploy", "migrate-dev", "db-push"]);
/** Prisma-specific migration execution strategy. */
export type PrismaMigrateStrategy = z.infer<typeof prismaMigrateStrategySchema>;

const drizzleMigrateStrategySchema = z.enum(["migrate", "push"]);
/** Drizzle-specific migration execution strategy. */
export type DrizzleMigrateStrategy = z.infer<typeof drizzleMigrateStrategySchema>;

/** Default Prisma migrations location relative to a worktree root (re-exported by the prisma adapter). */
export const DEFAULT_PRISMA_MIGRATIONS_PATH = "prisma/migrations";

/** Default Prisma 8 migrations location relative to a worktree root: the application's own, beside those of extensions. */
export const DEFAULT_PRISMA_8_MIGRATIONS_PATH = "migrations/app";

/** Default Drizzle migrations location relative to a worktree root (re-exported by the drizzle adapter). */
export const DEFAULT_DRIZZLE_MIGRATIONS_PATH = "drizzle";

// A present-but-blank migrationsPath is a mistake; an absent one is fine (the adapter
// falls back to the conventional default). Attaching the refine to the field (rather
// than a superRefine on the object) keeps the issue path at ["migrationsPath"].
const migrationsPathSchema = z
  .string()
  .optional()
  .refine((value) => value === undefined || value.trim().length > 0, "migrationsPath cannot be blank");

export const migrationSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("prisma"),
    migrateStrategy: prismaMigrateStrategySchema.optional(),
    migrationsPath: migrationsPathSchema,
    /** With `version: 8`: where the project's Prisma 7 migrations still are, when it was upgraded. */
    prisma7MigrationsPath: migrationsPathSchema,
    /** Set for Prisma 8, which stores and records migrations in another way. Absent means 7 or older. */
    version: z.literal(8).optional(),
  }),
  z.object({
    type: z.literal("drizzle"),
    migrateStrategy: drizzleMigrateStrategySchema.optional(),
    migrationsPath: migrationsPathSchema,
  }),
  z.object({
    type: z.literal("none"),
  }),
]);
/** Migration settings. Structurally identical to the old domain `MigrationSettings`. */
export type MigrationSettings = z.infer<typeof migrationSchema>;
/** Migration adapter kind. Inferred from the schema so app + core never diverge. */
export type MigrationType = MigrationSettings["type"];

/** Every migration adapter type, for UI enums (ORM cards, flat form schemas) that must match {@link migrationSchema}. */
export const MIGRATION_TYPES = ["prisma", "drizzle", "none"] as const satisfies readonly MigrationType[];

// ---------------------------------------------------------------------------
// Connection injection
// ---------------------------------------------------------------------------

/**
 * Renderer-safe absolute-path check. This schema is bundled into the sandboxed
 * renderer, so it can't import node:path's isAbsolute. Matches both POSIX (`/foo`)
 * and Windows (`C:\foo`, `\foo`, `\\unc`) absolute forms — a superset of any single
 * platform's isAbsolute, so no absolute target ever slips through.
 */
function isAbsolutePath(target: string): boolean {
  return target.startsWith("/") || target.startsWith("\\") || /^[A-Za-z]:[/\\]/.test(target);
}

export const injectionSchema = z
  .object({
    autoDetect: z.boolean().optional(),
    command: z.string().optional(),
    format: z.enum(["dotenv", "shell"]).optional(),
    key: z.string().optional(),
    mode: z.enum(["display", "file", "command"]),
    targetFile: z.string().optional(),
  })
  .superRefine((injection, ctx) => {
    if (injection.mode === "command") {
      if (!injection.command?.trim()) {
        ctx.addIssue({ code: "custom", message: "command injection requires a command", path: ["command"] });
      }
      return;
    }
    if (injection.mode !== "file") {
      return;
    }
    if (!injection.key?.trim()) {
      ctx.addIssue({ code: "custom", message: "file injection requires a key", path: ["key"] });
      return;
    }
    // With auto-detect the targetFile is resolved per worktree at inject time, so
    // it may be absent here; only an explicit target must be a valid relative path.
    if (!injection.autoDetect && !injection.targetFile?.trim()) {
      ctx.addIssue({ code: "custom", message: "file injection requires a target file", path: ["targetFile"] });
      return;
    }
    const target = injection.targetFile?.trim();
    if (target && (isAbsolutePath(target) || target.split(/[/\\]/).includes(".."))) {
      ctx.addIssue({
        code: "custom",
        message: "injection target file must be a relative path inside the worktree (no absolute paths or '..')",
        path: ["targetFile"],
      });
    }
  });

// ---------------------------------------------------------------------------
// Provisioning
// ---------------------------------------------------------------------------

export const provisioningSchema = z.object({
  autoDrop: z.boolean(),
  autoEnsure: z.boolean(),
  notifyOnSuccess: z.boolean(),
  shadowDb: z.boolean(),
});
/** Automatic provisioning behavior. Inferred so app + core share one shape. */
export type ProvisioningSettings = z.infer<typeof provisioningSchema>;

/**
 * The ONE definition of provisioning defaults — read-time default for projects stored
 * before the setting existed, new-project prefill (form + setup screen), and the CLI's
 * app-free fallback all import this. Everything off except success notifications; the
 * automatic behaviors are explicit opt-ins.
 */
export const DEFAULT_PROVISIONING: ProvisioningSettings = {
  autoDrop: false,
  autoEnsure: false,
  notifyOnSuccess: true,
  shadowDb: false,
};

// ---------------------------------------------------------------------------
// Project input (the whole form)
// ---------------------------------------------------------------------------

/** Allowed background `git fetch origin` cadences, in minutes; 0 = off. */
export const AUTO_FETCH_INTERVAL_MINUTES = [0, 1, 5, 10, 15] as const;
export type AutoFetchIntervalMinutes = (typeof AUTO_FETCH_INTERVAL_MINUTES)[number];

/** Payload to create/update a project. A 1:1 mirror of the old `ConfigStore.validate`. */
export const projectInputSchema = z.object({
  name: z.string().trim().min(1, "project name is required — enter a name for this project"),
  repoDir: z.string().trim().min(1, "repository directory is required — choose the git repository folder"),
  baseConnectionString: connectionStringSchema,
  naming: namingSchema,
  migration: migrationSchema,
  injection: injectionSchema,
  provisioning: provisioningSchema,
  /**
   * Opt-in background `git fetch origin` cadence in minutes (0 = off) so
   * origin-drift surfaces stay fresh. Optional — absent means off — so
   * pre-existing callers stay valid; every reader defaults it at read time (`?? 0`).
   */
  autoFetchIntervalMinutes: z.literal(AUTO_FETCH_INTERVAL_MINUTES).optional(),
});
/** Structurally identical to the old domain `ProjectInput`; NamingConfig for naming. */
export type ProjectInput = z.infer<typeof projectInputSchema>;

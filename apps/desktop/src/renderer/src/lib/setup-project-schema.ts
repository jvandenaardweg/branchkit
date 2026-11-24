/**
 * Renderer-local schema for the onboarding wizard's project form. Unlike ProjectForm,
 * this form's shape is UI-specific (`repo` is a {@link RepoDirPick}, not a path), so its
 * schema lives here rather than in core — but it still reuses the core naming helpers,
 * so "valid connection" means exactly what the app will derive names from.
 *
 * A connection is valid iff a base DB name can be read from it AND that name yields a
 * safe default naming set (the same gate the old imperative form applied via its
 * `defaultNamingForBase` try/catch), so Continue is enabled only when creation can succeed.
 */
import { MIGRATION_TYPES } from "@branchkit/core/project-schema";
import { dbNameFromConnectionString, defaultNamingForBase } from "@branchkit/core/worktree-naming";
import type { RepoDirPick } from "@shared/domain";
import { z } from "zod";

export const setupProjectSchema = z.object({
  name: z.string().trim().min(1),
  /**
   * The ORM card selection; "none" is the "Other" card (raw SQL / unsupported ORM / no migrations).
   * Null until the user picks a card or detection settles on one — the picker starts blank rather
   * than pre-selecting "Other" for a repo it hasn't looked at yet.
   */
  orm: z.enum(MIGRATION_TYPES).nullable().refine(Boolean, "Choose the migration tool this project uses."),
  repo: z.custom<RepoDirPick | null>().refine((repo) => Boolean(repo?.isGitRepo), "Choose a git repository."),
  connection: z.string().refine((value) => {
    const baseDb = dbNameFromConnectionString(value);
    if (!baseDb) {
      return false;
    }
    try {
      defaultNamingForBase(baseDb);
      return true;
    } catch {
      return false;
    }
  }, "Enter a postgres:// URL whose database name uses only letters, digits, and underscores."),
});

export type SetupProjectValues = z.infer<typeof setupProjectSchema>;

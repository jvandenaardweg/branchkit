/**
 * Naming is owned by @pg-worktrees/core/worktree-naming (the same module the CLI
 * uses) so the UI can never predict a different database name than the CLI actually
 * creates. Re-exported here as the single UI import site.
 */

export { MIGRATIONS_RELATIVE_PATH } from "@pg-worktrees/core/worktree-migrations";
export {
  BACKUP_INFIX,
  BASE_DB,
  DEV_DB_PREFIX,
  devDbNameForBranch,
  findSlugCollisions,
  MAX_IDENTIFIER_LENGTH,
  parseBackupTimestamp,
  SNAPSHOT_DB,
  slugifyBranch,
} from "@pg-worktrees/core/worktree-naming";

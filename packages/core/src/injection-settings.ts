/**
 * The injection SETTINGS contract, split from the injector itself so it has no
 * dependencies — like worktree-naming, this is safe to import from the app's
 * sandboxed renderer, the Electron main process, and the CLI alike. The fs-using
 * injector (env-injection.ts) re-exports everything here for its callers.
 */

export type InjectionMode = "display" | "file";

export interface InjectionSettings {
  /** Key to set in that file (file mode). e.g. "DATABASE_URL". */
  key?: string;
  mode: InjectionMode;
  /** File to patch, relative to a worktree root (file mode). e.g. ".env.local". */
  targetFile?: string;
}

/**
 * `.env.local` (not `.env`): it conventionally wins over `.env` in loaders and it
 * is what worktree tools' copy-files conventions (.worktreeinclude, Cursor setup
 * `cp` idioms) propagate — injection then overwrites the copied value that still
 * points at the base database.
 */
export const DEFAULT_INJECTION: InjectionSettings = { key: "DATABASE_URL", mode: "file", targetFile: ".env.local" };

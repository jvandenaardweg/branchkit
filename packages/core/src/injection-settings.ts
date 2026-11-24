/**
 * The injection SETTINGS contract, split from the injector itself so it has no
 * dependencies — like worktree-naming, this is safe to import from the app's
 * sandboxed renderer, the Electron main process, and the CLI alike. The fs-using
 * injector (env-injection.ts) re-exports everything here for its callers.
 */

export type InjectionMode = "display" | "file" | "command";

/**
 * How a `key=value` is written into the target file. `dotenv` is the flat
 * `KEY=value` most loaders read; `shell` is `export KEY=value` for a direnv
 * `.envrc` (a shell script), which needs the `export` to reach the environment.
 */
export type InjectionFormat = "dotenv" | "shell";

export interface InjectionSettings {
  /**
   * File mode: resolve `targetFile` + `format` per worktree at inject time by
   * scanning for a known env file (see `detectInjectionTarget`), rather than
   * writing to a fixed `targetFile`. The right file only exists once the worktree
   * does, so this can't be resolved when settings are saved.
   */
  autoDetect?: boolean;
  /** Command mode: a shell string run in the worktree (see `injectConnection`). */
  command?: string;
  /** File mode: write format. Ignored/overridden when `autoDetect` resolves one. */
  format?: InjectionFormat;
  /** Key to set in that file (file mode). e.g. "DATABASE_URL". */
  key?: string;
  mode: InjectionMode;
  /**
   * File to patch, relative to a worktree root (file mode). e.g. ".env.local".
   * Ignored when `autoDetect` is on: detection picks the file, and its own fixed
   * fallback (`.env.local`) applies when no known env file exists in the worktree.
   */
  targetFile?: string;
}

/**
 * `autoDetect` on by default: rather than assume one file, resolve the worktree's
 * actual env file (`.env.development.local`, `.env.local`, `.envrc`) at inject time,
 * falling back to creating `.env.local` when none exists. Plain `.env` is never
 * detected (projects often commit it). `.env.local` is the fallback because it
 * conventionally wins over `.env` in loaders and is what worktree copy-files
 * conventions (.worktreeinclude, Cursor setup `cp` idioms) propagate — injection
 * then overwrites the copied value that still points at base.
 */
export const DEFAULT_INJECTION: InjectionSettings = {
  mode: "file",
  key: "DATABASE_URL",
  targetFile: ".env.local",
  format: "dotenv",
  autoDetect: true,
};

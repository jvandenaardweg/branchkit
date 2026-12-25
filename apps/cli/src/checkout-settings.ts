/**
 * The settings that hold in a checkout, each with where it comes from: every command, the interactive view and `config` go
 * by these.
 */
import type { RepoPlace } from "./context";
import { DEFAULT_ENV_KEY, type EnvSettings, injectionFor, type MergeSettings, readSettings, type SavedSettings } from "./settings";

interface Setting<T> {
  source: "default" | "saved";
  value: T;
}

export interface CheckoutSettings {
  /** Null: whichever env file the worktree has. */
  envFile: Setting<string | null>;
  envKey: Setting<string>;
  /** Those two, for what writes the connection string. */
  injection: EnvSettings;
  merge?: MergeSettings;
}

export interface CloneSettings {
  /** What holds in the checkout at `worktreePath`. */
  at(worktreePath: string): CheckoutSettings;
  /** What is saved for this clone; null when nothing is. */
  saved: SavedSettings | null;
}

/** The settings of the clone that `place` is in. `saved`: when the caller read that. */
export function loadSettings({ settingsFile }: Pick<RepoPlace, "settingsFile">, saved = readSettings(settingsFile)): CloneSettings {
  const envFile = saved?.envFile ?? null;
  const envKey = saved?.envKey ?? DEFAULT_ENV_KEY;
  const settings: CheckoutSettings = {
    envFile: { source: envFile === null ? "default" : "saved", value: envFile },
    envKey: { source: saved === null ? "default" : "saved", value: envKey },
    injection: injectionFor(envFile, envKey),
    merge: saved?.merge,
  };
  return { at: () => settings, saved };
}

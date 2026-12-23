/**
 * Whether the env file of a worktree leads to a database.
 */
import { join } from "node:path";

import type { InjectionSettings } from "@branchkit/core/injection-settings";
import type { NamingConfig } from "@branchkit/core/worktree-naming";

import { envSpot, familyOf, readEnvValue, spotDatabase } from "./env-refs";

/** Whether a worktree's env file carries this database's URL. */
export interface EnvState {
  /** The file `e` writes, relative to the worktree. */
  file: string;
  /** The variable it looks for, e.g. DATABASE_URL. */
  key: string;
  state: "elsewhere" | "here" | "unset";
}

/** Whether the env file `e` would write (the one `new` writes) leads to `database`, whatever way its URL is written. */
export function envState(
  injection: InjectionSettings,
  worktreePath: string,
  database: string,
  url: string,
  naming: NamingConfig
): EnvState {
  const spot = envSpot(worktreePath, injection);
  const value = readEnvValue(join(worktreePath, spot.file), spot.key);
  if (value === null) {
    return { ...spot, state: "unset" };
  }
  // A URL that names its host in a parameter is judged by nothing but being the same.
  const here = value === url || spotDatabase(worktreePath, spot, familyOf(url, naming)) === database;
  return { ...spot, state: here ? "here" : "elsewhere" };
}

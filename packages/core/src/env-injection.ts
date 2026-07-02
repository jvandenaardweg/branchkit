/**
 * Last-mile env wiring: write a worktree database's connection string into an
 * `.env`-style file inside the worktree, so whatever runs there connects to its
 * own database branch without manual copying.
 *
 * Lives in core (not the app) for the same reason as naming: the desktop app and
 * the CLI both inject, and they must write the exact same thing. Node-only (uses
 * fs) — unlike worktree-naming this must not be imported from the renderer.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";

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

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Set `key=value` in a `.env`-style file, updating the line in place if the key
 * exists (preserving a CRLF ending) or appending it otherwise. Generalizes the
 * CLI's DATABASE_URL patcher to any file + key.
 */
export function setEnvKey(filePath: string, key: string, value: string): void {
  const assignment = `${key}=${value}`;
  const original = existsSync(filePath) ? readFileSync(filePath, "utf8") : "";
  // Drop a single trailing newline so appending doesn't leave a blank line; it's
  // re-added on write. Existing lines keep their content (incl. CRLF).
  const body = original.replace(/\r?\n$/, "");
  const lines = body.length ? body.split("\n") : [];
  const index = lines.findIndex((line) => new RegExp(`^\\s*${escapeRegExp(key)}\\s*=`).test(line));
  if (index >= 0) {
    const hasCarriageReturn = lines[index].endsWith("\r");
    lines[index] = assignment + (hasCarriageReturn ? "\r" : "");
  } else {
    lines.push(assignment);
  }
  writeFileSync(filePath, `${lines.join("\n")}\n`);
}

/** Env key for the branch's Prisma shadow database (e.g. SHADOW_DATABASE_URL). */
export function shadowKeyFor(key: string): string {
  return `SHADOW_${key}`;
}

export interface InjectionOutcome {
  connectionString: string;
  shadowConnectionString?: string;
  wroteFile?: string;
}

/**
 * Surface a worktree DB's connection string after provisioning. In "file" mode
 * also write it into the configured file/key inside the worktree — and, when a
 * shadow connection is provided, its SHADOW_<key> sibling.
 */
export function injectConnection(
  injection: InjectionSettings,
  worktreePath: string,
  connectionString: string,
  shadowConnectionString?: string
): InjectionOutcome {
  if (injection.mode === "file" && injection.targetFile && injection.key) {
    const base = resolve(worktreePath);
    const filePath = resolve(base, injection.targetFile);
    // Containment guard: the target must stay inside the worktree. A configured
    // "../" or absolute targetFile would otherwise write the connection secret
    // (which carries the password) to an arbitrary location on disk.
    if (filePath !== base && !filePath.startsWith(base + sep)) {
      throw new Error(`injection target "${injection.targetFile}" resolves outside the worktree`);
    }
    setEnvKey(filePath, injection.key, connectionString);
    if (shadowConnectionString) {
      setEnvKey(filePath, shadowKeyFor(injection.key), shadowConnectionString);
    }
    return { connectionString, shadowConnectionString, wroteFile: filePath };
  }
  return { connectionString, shadowConnectionString };
}

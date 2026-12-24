/**
 * The pg_dump and pg_restore inside Branchkit itself. Only the one-file builds have them, and say so when they start
 * (scripts/one-file.mjs). Every other build uses the tools on the machine: see pg-tools.ts.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { tlsOptions } from "@branchkit/node/pg-tls";
import { Client } from "pg";

export interface OwnTools {
  /** Another one for other tools, so an update never replaces those that a running Branchkit uses. */
  id: string;
  pg_dump: string;
  pg_restore: string;
}

let own: OwnTools | null = null;
let lacksTls = false;

export function setOwnTools(tools: OwnTools | null): void {
  own = tools;
  lacksTls = false;
}

export const hasOwnTools = (): boolean => own !== null;

/**
 * Ours have no TLS in them, and would send the data in plain text without a word. So this process does without them once
 * it is about a connection that has to be encrypted, by its URL or by $PGSSLMODE.
 */
export function dropOwnToolsForTls(connectionString: string): void {
  // For a string that says nothing the driver looks at $PGSSLMODE, where it takes `prefer` for more than it is.
  const asked = tlsOptions(connectionString) ?? (process.env.PGSSLMODE !== "prefer" && new Client({}).ssl);
  if (own !== null && asked) {
    own = null;
    lacksTls = true;
  }
}

/** Why our own tools are not used, for a message about tools that are missing; empty when that is not the reason. */
export const withoutOwnTools = (): string => (lacksTls ? " (the ones inside Branchkit can't encrypt, which this connection asks for)" : "");

let ownCache: string | null = null;

/**
 * Where tools are made ready to be started: the cache folder, or a folder for this process alone where that one is closed,
 * as it is in an agent's sandbox.
 */
export function toolsCache(env: Record<string, string | undefined> = process.env): string {
  const dir = join(env.XDG_CACHE_HOME || join(homedir(), ".cache"), "branchkit");
  try {
    mkdirSync(dir, { recursive: true });
    // Only a real write tells what a sandbox does.
    rmdirSync(mkdtempSync(join(dir, "try-")));
    return dir;
  } catch (error) {
    if (!["EACCES", "EPERM", "EROFS"].includes(String((error as { code?: unknown }).code))) {
      throw error;
    }
    if (ownCache === null) {
      const made = mkdtempSync(join(tmpdir(), "branchkit-"));
      process.once("exit", () => rmSync(made, { force: true, recursive: true }));
      ownCache = made;
    }
    return ownCache;
  }
}

/** The folder with our own tools, or null without any. They are written there first: nothing can be started from inside a file. */
export function ownToolsDir(): string | null {
  if (own === null) {
    return null;
  }
  const dir = join(toolsCache(), "own-tools", own.id);
  for (const name of ["pg_dump", "pg_restore"] as const) {
    const file = join(dir, name);
    if (!existsSync(file)) {
      mkdirSync(dir, { recursive: true });
      // Moved there in one step: another Branchkit never starts half a program.
      const staging = `${file}.${process.pid}.tmp`;
      writeFileSync(staging, readFileSync(own[name]), { mode: 0o755 });
      renameSync(staging, file);
    }
  }
  return dir;
}

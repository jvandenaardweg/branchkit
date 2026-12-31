/**
 * CLI configuration resolution — deliberately split in two:
 *
 * - SECRET (the connection): `--url` flag → `DATABASE_URL` env → the `DATABASE_URL`
 *   line in the primary checkout's `.env` (the Docker CLI's resolveConnection
 *   pattern). Never read from app storage — the app's secret stays in the keychain.
 * - NON-SECRET settings (naming/injection/migration/provisioning): the app's
 *   `cli-projects.json` export, matched by repo dir, so CLI and app can never
 *   derive different database names or disagree on policy. When the file or entry
 *   is missing (app never ran / unmanaged repo), safe defaults are derived from the
 *   connection string so zero-click still works app-free.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { memoizeListDirEntries, readDirEntries } from "@branchkit/core/adapters/adapter";
import { findDrizzleMigrationsPath } from "@branchkit/core/adapters/drizzle";
import { findPrismaMigrationsPath } from "@branchkit/core/adapters/prisma";
import { RefusalError } from "@branchkit/core/errors";
import { DEFAULT_INJECTION } from "@branchkit/core/injection-settings";
import { dbNameFromConnectionString, defaultNamingForBase } from "@branchkit/core/worktree-naming";
import type { CliProjectEntry, CliProjectsFile } from "@branchkit/node/cli-projects";

import { DEFAULT_PROVISIONING } from "../shared/domain";

export type { CliProjectEntry };

/**
 * The OS directory Electron derives `userData` from (`app.getPath("appData")`):
 * `~/Library/Application Support` on macOS, `$XDG_CONFIG_HOME` (default `~/.config`)
 * on Linux. Injectable so both shapes are testable on one host.
 */
export function appDataRoot(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
  home: string = homedir()
): string {
  if (platform === "darwin") {
    return join(home, "Library", "Application Support");
  }

  return env.XDG_CONFIG_HOME || join(home, ".config");
}

/**
 * The app's export file — the explicit `$BRANCHKIT_CONFIG` override, else the app's
 * userData (productName `Branchkit`, shared by packaged and dev runs) — or null when
 * it doesn't exist.
 */
export function cliProjectsPath(): string | null {
  const path = process.env.BRANCHKIT_CONFIG || join(appDataRoot(), "Branchkit", "cli-projects.json");

  return existsSync(path) ? path : null;
}

/**
 * Entries from the app's export; tolerant of a missing or unparseable file ([]).
 * SECURITY-SENSITIVE: an entry's `injection.command` is later run via `sh -c`, so
 * this file is trusted input — whoever can write it (or set $BRANCHKIT_CONFIG) can
 * run arbitrary commands on the next provisioning/hook run.
 */
export function readCliProjects(path: string | null = cliProjectsPath()): CliProjectEntry[] {
  if (path === null) {
    return [];
  }

  try {
    // oxlint-disable-next-line branchkit/no-json-cast -- the app writes it, and what it lacks is checked below
    const parsed = JSON.parse(readFileSync(path, "utf8")) as CliProjectsFile;

    return Array.isArray(parsed.projects) ? parsed.projects : [];
  } catch {
    // oxlint-disable-next-line branchkit/no-error-as-empty -- without the file of the app there are no projects
    return [];
  }
}

/** realpath when the path exists (macOS /tmp → /private/tmp), the path unchanged otherwise. */
export function safeRealpath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** The app-exported entry for this repo, matched by canonicalized path. */
export function resolveProjectEntry(entries: CliProjectEntry[], mainWorktreeRoot: string): CliProjectEntry | null {
  const root = safeRealpath(mainWorktreeRoot);

  return entries.find((entry) => safeRealpath(entry.repoDir) === root) ?? null;
}

/** First `KEY=value` line of an .env-style file, or null. */
export function readEnvLine(filePath: string, key: string): string | null {
  if (!existsSync(filePath)) {
    return null;
  }

  for (const line of readFileSync(filePath, "utf8").split("\n")) {
    const match = line.match(new RegExp(`^\\s*${key}\\s*=\\s*(.+)\\s*$`));

    if (match) {
      // Tolerate quoted values (dotenv style).
      return match[1].replace(/^["']|["']$/g, "");
    }
  }

  return null;
}

/** Resolve the connection string per the secret-resolution order above. */
export function resolveConnectionString(mainWorktreeRoot: string, urlFlag?: string): string {
  const url = urlFlag || process.env.DATABASE_URL || readEnvLine(join(mainWorktreeRoot, ".env"), "DATABASE_URL");

  if (!url) {
    throw new RefusalError(
      `no connection string found — pass --url, set DATABASE_URL, or add a DATABASE_URL line to ${join(mainWorktreeRoot, ".env")}`,
      { code: "NO_CONNECTION_STRING" }
    );
  }

  if (!dbNameFromConnectionString(url)) {
    throw new RefusalError("connection string must be a postgres:// URL that includes a database name (used as the base database)", {
      code: "BAD_CONNECTION_STRING",
    });
  }

  return url;
}

/** App-free defaults when no cli-projects.json entry covers this repo. */
export async function fallbackEntry(repoDir: string, connectionString: string): Promise<CliProjectEntry> {
  const baseDbName = dbNameFromConnectionString(connectionString);

  if (!baseDbName) {
    throw new Error("connection string has no database name");
  }

  // One memoized lister across both adapter walks, so each directory is readdir'd once.
  const memo = memoizeListDirEntries(readDirEntries);

  const [prismaMigrationsPath, drizzleMigrationsPath] = await Promise.all([
    findPrismaMigrationsPath(repoDir, memo),
    findDrizzleMigrationsPath(repoDir, memo),
  ]);

  let migration: CliProjectEntry["migration"];

  if (prismaMigrationsPath) {
    migration = { type: "prisma", migrationsPath: prismaMigrationsPath };
  } else if (drizzleMigrationsPath) {
    migration = { type: "drizzle", migrationsPath: drizzleMigrationsPath };
  } else {
    migration = { type: "none" };
  }

  return {
    repoDir,
    naming: defaultNamingForBase(baseDbName),
    injection: DEFAULT_INJECTION,
    migration,
    provisioning: DEFAULT_PROVISIONING,
  };
}

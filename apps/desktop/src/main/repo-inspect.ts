/**
 * Pure inspection of a user-picked repository directory (first-run setup).
 * The fs probes are injected so tests never touch the real filesystem, and the
 * walks are async so a large repo pick never freezes the main process (IPC,
 * tray, menus) behind thousands of synchronous fs calls.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { type ListDirEntries, type MaybePromise, memoizeListDirEntries, readDirEntries } from "@branchkit/core/adapters/adapter";
import { findDrizzleMigrationsPath } from "@branchkit/core/adapters/drizzle";
import { findPrismaMigrationsPath } from "@branchkit/core/adapters/prisma";

import type { RepoDirPick } from "../shared/domain";

export type PathExists = (path: string) => boolean;
/** Read a file's text, or null when it is missing/unreadable. */
export type ReadTextFile = (path: string) => MaybePromise<string | null>;

/** Env-file basenames scanned in every visited directory; all matches are merged (no precedence). */
const ENV_CANDIDATE_FILES = [".env", ".env.local", ".env.development", ".env.development.local"];
// Monorepos keep DATABASE_URL in per-package .env files, so we walk into subdirs — bounded like
// findPrismaMigrationsPath (node_modules + hidden dirs skipped, depth/size capped) to stay fast.
const ENV_SKIP_DIRS = new Set(["node_modules"]);
const ENV_SEARCH_MAX_DEPTH = 4;
const ENV_SEARCH_MAX_DIRS = 2000;

async function realReadText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

/** Contents of every candidate env file found in the repo root and its (bounded) subtree. */
async function collectEnvContents(repoDir: string, listDir: ListDirEntries, readText: ReadTextFile): Promise<string[]> {
  const contents: string[] = [];
  const queue: Array<{ depth: number; rel: string }> = [{ depth: 0, rel: "" }];
  let visited = 0;

  while (queue.length > 0) {
    const dir = queue.shift();

    if (!dir || ++visited > ENV_SEARCH_MAX_DIRS) {
      break;
    }

    const abs = dir.rel ? join(repoDir, dir.rel) : repoDir;
    // Per-dir candidates are probed concurrently; non-nulls are kept in candidate order.
    const candidates = await Promise.all(ENV_CANDIDATE_FILES.map((name) => readText(join(abs, name))));

    for (const content of candidates) {
      if (content !== null) {
        contents.push(content);
      }
    }

    if (dir.depth >= ENV_SEARCH_MAX_DEPTH) {
      continue;
    }

    for (const entry of await listDir(abs)) {
      if (entry.isDirectory && !entry.name.startsWith(".") && !ENV_SKIP_DIRS.has(entry.name)) {
        queue.push({ depth: dir.depth + 1, rel: dir.rel ? `${dir.rel}/${entry.name}` : entry.name });
      }
    }
  }

  return contents;
}

/** True when a postgres:// URL points at the local machine — the only kind this tool branches. */
export function isLocalConnectionString(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();

    return host === "" || host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]" || host === "0.0.0.0";
  } catch {
    return false;
  }
}

/**
 * The sole locally-hosted postgres:// URL declared across the given env-file contents, or
 * undefined when there are none or more than one distinct — we only prefill when it's unambiguous.
 * Remote/cloud URLs are dropped before the ambiguity check, so they never block a local prefill.
 */
export function detectConnectionString(contents: string[]): string | undefined {
  const found = new Set<string>();

  for (const content of contents) {
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trimStart();

      if (!line || line.startsWith("#")) {
        continue;
      }

      const match = line.match(/postgres(?:ql)?:\/\/\S+/);

      if (!match) {
        continue;
      }

      // Strip a trailing quote/backtick left by KEY="postgres://…".
      const url = match[0].replace(/["'`]+$/, "");

      if (isLocalConnectionString(url)) {
        found.add(url);
      }
    }
  }

  return found.size === 1 ? [...found][0] : undefined;
}

export async function inspectRepoDir(
  dir: string,
  exists: PathExists = existsSync,
  list?: ListDirEntries,
  readText: ReadTextFile = realReadText
): Promise<RepoDirPick> {
  // One memoized lister across the three concurrent walks (env probe + one per
  // adapter), so each directory is readdir'd at most once for the whole inspection.
  const memo = memoizeListDirEntries(list ?? readDirEntries);

  const [envContents, prismaMigrationsPath, drizzleMigrationsPath] = await Promise.all([
    collectEnvContents(dir, memo, readText),
    findPrismaMigrationsPath(dir, memo),
    findDrizzleMigrationsPath(dir, memo),
  ]);

  return {
    path: dir,
    defaultName: basename(dir),
    // `.git` is a directory in a normal checkout and a file in a linked worktree — both count.
    isGitRepo: exists(join(dir, ".git")),
    prismaMigrationsPath,
    drizzleMigrationsPath,
    detectedConnection: detectConnectionString(envContents),
  };
}

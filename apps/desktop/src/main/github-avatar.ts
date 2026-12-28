import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { githubOwner } from "@branchkit/node/git";
import { app } from "electron";

/**
 * GitHub org/user avatars for project rows. The renderer's CSP forbids remote images
 * (`img-src 'self' data:`), so the avatar is fetched here in main and handed over as a
 * `data:` URI. Resolution order per owner: in-memory cache → on-disk cache (survives
 * restarts, works offline) → the network. Returns null when the repo has no GitHub
 * remote or the avatar can't be fetched, and the sidebar falls back to a monogram.
 */

/** owner -> data URI (or null: no GitHub remote / unfetchable). Negative results cached too. */
const memoryCache = new Map<string, string | null>();

const AVATAR_SIZE = 64;

function avatarDir(): string {
  return join(app.getPath("userData"), "avatars");
}

function toDataUri(bytes: Buffer): string {
  return `data:image/png;base64,${bytes.toString("base64")}`;
}

async function readDiskCache(owner: string): Promise<string | null> {
  try {
    return toDataUri(await readFile(join(avatarDir(), `${owner}.png`)));
  } catch {
    return null;
  }
}

async function fetchAndCache(owner: string): Promise<string | null> {
  let response: Response;

  try {
    response = await fetch(`https://github.com/${owner}.png?size=${AVATAR_SIZE}`);
  } catch {
    return null;
  }

  if (!response.ok) {
    return null;
  }

  const bytes = Buffer.from(await response.arrayBuffer());

  try {
    await mkdir(avatarDir(), { recursive: true });
    await writeFile(join(avatarDir(), `${owner}.png`), bytes);
  } catch {
    // Disk cache is best-effort; still serve the in-memory data URI this session.
  }

  return toDataUri(bytes);
}

/** The GitHub avatar for a project's repo as a `data:` URI, or null (→ monogram fallback). */
export async function getProjectAvatar(repoDir: string): Promise<string | null> {
  const owner = await githubOwner(repoDir);

  if (!owner) {
    return null;
  }

  const cached = memoryCache.get(owner);

  if (cached !== undefined) {
    return cached;
  }

  const result = (await readDiskCache(owner)) ?? (await fetchAndCache(owner));

  memoryCache.set(owner, result);

  return result;
}

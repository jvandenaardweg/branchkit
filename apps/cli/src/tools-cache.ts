/** The folder where pg_dump and pg_restore are made ready to be started, for every kind of build. */
import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

type Env = Record<string, string | undefined>;

/** Where Branchkit keeps what it can make or get again. */
export const cacheFolder = (env: Env = process.env, home: string = homedir()): string =>
  join(env.XDG_CACHE_HOME || join(home, ".cache"), "branchkit");

let temporary: string | null = null;

/** Gone with this process. */
function temporaryFolder(): string {
  if (temporary === null) {
    const made = mkdtempSync(join(tmpdir(), "branchkit-"));

    process.once("exit", () => rmSync(made, { force: true, recursive: true }));
    temporary = made;
  }

  return temporary;
}

/**
 * Do `prepare` in the cache folder, or in a folder for this process alone where it can't write there, as in an agent's sandbox.
 * What an earlier process prepared needs no writing.
 */
export function inToolsCache(prepare: (cache: string) => string, env: Env = process.env): string {
  try {
    const cache = cacheFolder(env);

    mkdirSync(cache, { recursive: true });

    return prepare(cache);
  } catch (error) {
    if (!["EACCES", "EPERM", "EROFS"].includes(String((error as { code?: unknown }).code))) {
      throw error;
    }

    return prepare(temporaryFolder());
  }
}

/** Have `make` put `file` in its place in one step: another Branchkit that does the same never sees half of it. */
export function putInPlace(file: string, make: (staging: string) => void): void {
  const staging = `${file}.${process.pid}.tmp`;

  rmSync(staging, { force: true });
  make(staging);
  renameSync(staging, file);
}

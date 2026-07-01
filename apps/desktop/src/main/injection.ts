import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import type { InjectionSettings } from "../shared/domain";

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

export interface InjectionOutcome {
  connectionString: string;
  wroteFile?: string;
}

/**
 * After a worktree DB is created, surface its connection string. In "file" mode
 * also write it into the configured file/key inside the worktree.
 */
export function injectConnection(injection: InjectionSettings, worktreePath: string, connectionString: string): InjectionOutcome {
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
    return { connectionString, wroteFile: filePath };
  }
  return { connectionString };
}

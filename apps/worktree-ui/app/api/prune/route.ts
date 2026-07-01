import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { NextResponse } from "next/server";

const execFileAsync = promisify(execFile);

export const dynamic = "force-dynamic";

/**
 * Prune git's records for worktrees whose directory no longer exists. This only
 * removes stale bookkeeping — it never deletes an existing worktree or any files.
 */
export async function POST() {
  try {
    const { stdout } = await execFileAsync("git", ["worktree", "prune", "--verbose"]);
    const pruned = stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    return NextResponse.json({ pruned });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "prune failed" }, { status: 500 });
  }
}

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { NextResponse } from "next/server";
import { listWorktrees } from "@/lib/git";

const execFileAsync = promisify(execFile);

export const dynamic = "force-dynamic";

function fileManagerOpener(): string {
  if (process.platform === "darwin") {
    return "open";
  }
  if (process.platform === "win32") {
    return "explorer";
  }
  return "xdg-open";
}

export async function POST(request: Request) {
  let path: unknown;
  try {
    ({ path } = (await request.json()) as { path?: unknown });
  } catch {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }

  // Only ever open a path that is a real worktree — never arbitrary input.
  const worktrees = await listWorktrees();
  if (typeof path !== "string" || !worktrees.some((wt) => wt.path === path)) {
    return NextResponse.json({ error: "unknown worktree path" }, { status: 400 });
  }

  try {
    await execFileAsync(fileManagerOpener(), [path]);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "failed to open" }, { status: 500 });
  }
}

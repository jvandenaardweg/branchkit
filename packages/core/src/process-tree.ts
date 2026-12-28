import type { ChildProcess } from "node:child_process";

/**
 * SIGKILL a child spawned with `detached: true` together with everything it started.
 * `detached` makes the child lead its own process group; killing just `child.pid`
 * (`child.kill`) would kill only `sh` and orphan the real work it spawned (e.g.
 * sh → npx → prisma), which keeps running after we report the run as failed.
 */
export function killProcessGroup(child: ChildProcess): void {
  if (child.pid === undefined) {
    return;
  }

  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // The group is already gone (ESRCH) — nothing left to kill.
  }
}

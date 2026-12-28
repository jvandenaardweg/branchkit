import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Whether `pid` is still a live (non-zombie) process; false once it's gone or reaped. */
export async function isRunning(pid: number): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync("ps", ["-o", "stat=", "-p", String(pid)]);
    const stat = stdout.trim();

    return stat !== "" && !stat.startsWith("Z");
  } catch {
    return false;
  }
}

import { type ChildProcess, execFile, spawn } from "node:child_process";
import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { describe, expect, it, vi } from "vitest";

import { runMigrateCommand } from "./migration-runner";
import type { WorktreeOpEvent } from "./pg-ports";

vi.mock("node:child_process", async (original) => {
  const child = await original<typeof import("node:child_process")>();
  return { ...child, spawn: vi.fn(child.spawn) };
});

const execFileAsync = promisify(execFile);

/** Whether `pid` is still a live (non-zombie) process; false once it's gone or reaped. */
async function isRunning(pid: number): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync("ps", ["-o", "stat=", "-p", String(pid)]);
    const stat = stdout.trim();
    return stat !== "" && !stat.startsWith("Z");
  } catch {
    return false;
  }
}

/** Collect emitted events so assertions can inspect streamed log lines. */
function recorder() {
  const events: WorktreeOpEvent[] = [];
  return { events, onEvent: (event: WorktreeOpEvent) => events.push(event) };
}

const CONN = "postgres://user:pass@localhost:5432/base";

describe("runMigrateCommand", () => {
  it("resolves when the command exits 0", async () => {
    const { events, onEvent } = recorder();
    await expect(
      runMigrateCommand({ command: "echo hello", connectionString: CONN, cwd: process.cwd(), onEvent })
    ).resolves.toBeUndefined();
    expect(events).toContainEqual({ type: "log", data: "hello" });
  });

  it("rejects with the exit code when the command fails", async () => {
    const { onEvent } = recorder();
    await expect(runMigrateCommand({ command: "exit 3", connectionString: CONN, cwd: process.cwd(), onEvent })).rejects.toThrow(
      /exited with code 3/
    );
  });

  it("streams stderr lines to the event log", async () => {
    const { events, onEvent } = recorder();
    await runMigrateCommand({ command: "echo oops 1>&2", connectionString: CONN, cwd: process.cwd(), onEvent });
    expect(events).toContainEqual({ type: "log", data: "oops" });
  });

  it("goes by how the command ends when its output breaks off", async () => {
    const { events, onEvent } = recorder();
    const running = runMigrateCommand({ command: "sleep 0.2; exit 3", connectionString: CONN, cwd: process.cwd(), onEvent });
    const { stderr, stdout } = vi.mocked(spawn).mock.results.at(-1)?.value as ChildProcess;
    for (const stream of [stdout, stderr]) {
      stream?.destroy(new Error("read EPIPE"));
    }
    await expect(running).rejects.toThrow(/exited with code 3/);
    expect(events).toEqual([]);
  });

  it("exposes the connection string as DATABASE_URL to the command", async () => {
    const { events, onEvent } = recorder();
    await runMigrateCommand({ command: 'printf "%s" "$DATABASE_URL"', connectionString: CONN, cwd: process.cwd(), onEvent });
    expect(events).toContainEqual({ type: "log", data: CONN });
  });

  it("rejects immediately when the signal is already aborted", async () => {
    const { onEvent } = recorder();
    const signal = AbortSignal.abort();
    await expect(
      runMigrateCommand({ command: "echo should-not-run", connectionString: CONN, cwd: process.cwd(), onEvent, signal })
    ).rejects.toThrow(/cancelled/);
    const dir = await mkdtemp(join(tmpdir(), "pg-wt-"));
    await expect(runMigrateCommand({ command: "touch ran", connectionString: CONN, cwd: dir, onEvent, signal })).rejects.toThrow(
      /cancelled/
    );
    expect(await readdir(dir)).toEqual([]);
  });

  it("gives the command no input to wait for, and keeps no hold on what called it", async () => {
    const { events, onEvent } = recorder();
    const controller = new AbortController();
    const timers = vi.spyOn(globalThis, "clearTimeout");
    await runMigrateCommand({ command: "cat; echo read", connectionString: CONN, cwd: process.cwd(), onEvent, signal: controller.signal });
    expect(events).toEqual([{ type: "log", data: "read" }]);
    // A timer that is left would keep the process alive for five minutes, and a listener would kill whatever got its pid.
    expect(timers).toHaveBeenCalled();
    timers.mockRestore();
    const kill = vi.spyOn(process, "kill");
    controller.abort();
    expect(kill).not.toHaveBeenCalled();
    kill.mockRestore();
  });

  it("kills the process and rejects with 'cancelled' when aborted mid-flight", async () => {
    const { onEvent } = recorder();
    const controller = new AbortController();
    const promise = runMigrateCommand({
      command: "sleep 30",
      connectionString: CONN,
      cwd: process.cwd(),
      onEvent,
      signal: controller.signal,
    });
    // Abort once the child is running (next macrotask).
    setTimeout(() => controller.abort(), 50);
    await expect(promise).rejects.toThrow(/cancelled/);
  });

  it("kills the whole process tree on abort, not just the direct child", async () => {
    // The reason for detached+group-kill: killing only `sh` would leave the real
    // migration process (here: the backgrounded sleep) running after the run is
    // reported cancelled. The grandchild echoes its pid so the test can watch it die.
    let reportPid: (pid: number) => void = () => {};
    const grandchildPid = new Promise<number>((resolvePid) => {
      reportPid = resolvePid;
    });
    const onEvent = (event: WorktreeOpEvent) => {
      const match = event.type === "log" ? /^grandchild:(\d+)$/.exec(event.data) : null;
      if (match) {
        reportPid(Number(match[1]));
      }
    };
    const controller = new AbortController();
    const promise = runMigrateCommand({
      command: 'sleep 30 & echo "grandchild:$!"; wait',
      connectionString: CONN,
      cwd: process.cwd(),
      onEvent,
      signal: controller.signal,
    });

    const pid = await grandchildPid;
    expect(await isRunning(pid)).toBe(true);
    controller.abort();

    await expect(promise).rejects.toThrow(/cancelled/);
    await expect.poll(() => isRunning(pid)).toBe(false);
  });

  it("rejects with a timeout when the command outlives timeoutMs", async () => {
    const { onEvent } = recorder();
    await expect(
      runMigrateCommand({ command: "sleep 30", connectionString: CONN, cwd: process.cwd(), onEvent, timeoutMs: 200 })
    ).rejects.toThrow(/timed out after 0.2s/);
  });

  it("rejects when the process cannot be spawned", async () => {
    const { onEvent } = recorder();
    await expect(
      runMigrateCommand({ command: "echo hi", connectionString: CONN, cwd: "/nonexistent-branchkit-cwd", onEvent })
    ).rejects.toThrow(/ENOENT/);
  });
});

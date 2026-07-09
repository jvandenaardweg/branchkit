import { describe, expect, it } from "vitest";

import { runMigrateCommand } from "./migration-runner";
import type { WorktreeOpEvent } from "./pg-ports";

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
});

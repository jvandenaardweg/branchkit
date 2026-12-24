import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { WorktreeOpEvent } from "@branchkit/core/pg-ports";
import { beforeEach, describe, expect, it, vi } from "vitest";

// pg-tool-runner is the only consumer of node:child_process in its import graph
// (node:fs / node:path stay real so the on-disk bundle lookups run for real).
const spawnMock = vi.hoisted(() => vi.fn());
const execFileMock = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile: execFileMock, spawn: spawnMock }));

import {
  availablePgMajorsAt,
  createPgToolRunnerAt,
  formatBytes,
  formatProgress,
  loaderEnv,
  pgBinDirAt,
  pgPlatformArchDir,
} from "./pg-tool-runner";
import { withPlatform } from "./testing/with-platform";

/** Fake stream: EventEmitter plus a `.pipe` that just returns its destination. */
class FakeStream extends EventEmitter {
  pipe(dest: unknown): unknown {
    return dest;
  }
}

/** Fake ChildProcess with the surface pg-tool-runner touches. */
class FakeChild extends EventEmitter {
  stdout = new FakeStream();
  stderr = new FakeStream();
  stdin = new FakeStream();
  kill = vi.fn();
}

/** Queue two children so spawn returns dump first, restore second (source order). */
function spawnPair(): { dump: FakeChild; restore: FakeChild } {
  const dump = new FakeChild();
  const restore = new FakeChild();
  const queue: FakeChild[] = [dump, restore];
  spawnMock.mockImplementation(() => queue.shift());
  return { dump, restore };
}

function makeRoot(): string {
  return mkdtempSync(join(tmpdir(), "branchkit-pgtools-"));
}

/** Create `<root>/<major>/bin/{pg_dump,pg_restore}` (+ optional lib dir) on disk. */
function bundleMajor(root: string, major: number, opts: { lib?: boolean } = {}): void {
  const binDir = join(root, String(major), "bin");
  mkdirSync(binDir, { recursive: true });
  writeFileSync(join(binDir, "pg_dump"), "");
  writeFileSync(join(binDir, "pg_restore"), "");
  if (opts.lib) {
    mkdirSync(join(root, String(major), "lib"), { recursive: true });
  }
}

beforeEach(() => {
  spawnMock.mockReset();
});

describe("pgPlatformArchDir", () => {
  it("keys the supported platform × arch matrix", () => {
    expect(pgPlatformArchDir("darwin", "arm64")).toBe("darwin-arm64");
    expect(pgPlatformArchDir("darwin", "x64")).toBe("darwin-x64");
    expect(pgPlatformArchDir("linux", "arm64")).toBe("linux-arm64");
    expect(pgPlatformArchDir("linux", "x64")).toBe("linux-x64");
  });

  it("throws on unsupported platforms and falls back to x64 for unknown arches", () => {
    expect(() => pgPlatformArchDir("freebsd", "x64")).toThrow(/unsupported platform freebsd/);
    expect(() => pgPlatformArchDir("win32", "x64")).toThrow(/unsupported platform win32/);
    expect(pgPlatformArchDir("linux", "ia32")).toBe("linux-x64");
  });

  it("defaults to the current process's platform and arch", () => {
    expect(pgPlatformArchDir()).toBe(pgPlatformArchDir(process.platform, process.arch));
  });
});

describe("loaderEnv", () => {
  it("sets DYLD_LIBRARY_PATH on darwin", () => {
    expect(loaderEnv("/bundle/lib", "darwin", {})).toEqual({ DYLD_LIBRARY_PATH: "/bundle/lib" });
  });

  it("sets LD_LIBRARY_PATH on linux", () => {
    expect(loaderEnv("/bundle/lib", "linux", {})).toEqual({ LD_LIBRARY_PATH: "/bundle/lib" });
  });

  it("preserves an existing loader path after the bundle dir on both platforms", () => {
    expect(loaderEnv("/bundle/lib", "linux", { LD_LIBRARY_PATH: "/host/lib" })).toEqual({ LD_LIBRARY_PATH: "/bundle/lib:/host/lib" });
    expect(loaderEnv("/bundle/lib", "darwin", { DYLD_LIBRARY_PATH: "/host/lib" })).toEqual({ DYLD_LIBRARY_PATH: "/bundle/lib:/host/lib" });
    // The other platform's variable is not consulted.
    expect(loaderEnv("/bundle/lib", "darwin", { LD_LIBRARY_PATH: "/host/lib" })).toEqual({ DYLD_LIBRARY_PATH: "/bundle/lib" });
  });

  it("is empty for a null lib dir", () => {
    expect(loaderEnv(null, "darwin", {})).toEqual({});
    expect(loaderEnv(null, "linux", { LD_LIBRARY_PATH: "/host/lib" })).toEqual({});
  });
});

describe("availablePgMajorsAt", () => {
  it("returns [] when the root does not exist", () => {
    expect(availablePgMajorsAt(join(makeRoot(), "missing"))).toEqual([]);
  });

  it("keeps only numeric subdir names, ascending", () => {
    const root = makeRoot();
    mkdirSync(join(root, "17"));
    mkdirSync(join(root, "16"));
    mkdirSync(join(root, "notes"));
    mkdirSync(join(root, "bin"));
    expect(availablePgMajorsAt(root)).toEqual([16, 17]);
  });
});

describe("pgBinDirAt", () => {
  it("joins root/<major>/bin", () => {
    expect(pgBinDirAt("/root", 16)).toBe("/root/16/bin");
  });
});

describe("createPgToolRunnerAt", () => {
  it("throws synchronously when no bundled major is present", () => {
    const root = makeRoot();
    expect(() => createPgToolRunnerAt(root, "postgresql://u:p@h/x")).toThrow(/no bundled pg tools found/);
  });

  it("rejects dumpRestore when the bundled binary is missing from an otherwise-present major", async () => {
    const root = makeRoot();
    mkdirSync(join(root, "16")); // major dir present, but no bin/pg_dump
    const runner = createPgToolRunnerAt(root, "postgresql://u:p@h:5432/x");
    await expect(runner.dumpRestore("a", "b", () => {})).rejects.toThrow(/bundled pg_dump not found/);
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it("resolves on dump+restore exit 0, wiring host/port/user/password and the loader path from a full URL", async () => {
    const root = makeRoot();
    bundleMajor(root, 16, { lib: true });
    const { dump, restore } = spawnPair();
    const events: WorktreeOpEvent[] = [];

    // Platform-pinned (not host-derived): the mac loader wiring must stay asserted on linux CI too.
    const runner = withPlatform("darwin", () =>
      createPgToolRunnerAt(root, "postgresql://myuser:p%40ss@myhost:5433/db", { serverMajor: 16 })
    );
    const p = runner.dumpRestore("src_db", "dst_db", (e) => events.push(e));

    // stderr is surfaced as log lines; blank lines are dropped.
    dump.stderr.emit("data", Buffer.from("pg_dump: reading schemas\n\n"));
    restore.stderr.emit("data", Buffer.from("pg_restore: creating TABLE\n"));
    dump.emit("close", 0);
    restore.emit("close", 0);
    await expect(p).resolves.toBeUndefined();

    expect(spawnMock).toHaveBeenCalledTimes(2);
    const [dumpBin, dumpArgs, dumpOpts] = spawnMock.mock.calls[0];
    const [restoreBin, restoreArgs] = spawnMock.mock.calls[1];
    expect(dumpBin).toBe(join(root, "16", "bin", "pg_dump"));
    expect(restoreBin).toBe(join(root, "16", "bin", "pg_restore"));
    expect(dumpArgs).toEqual(["-h", "myhost", "-p", "5433", "-U", "myuser", "-Fc", "--compress=0", "src_db"]);
    expect(restoreArgs).toEqual(["-h", "myhost", "-p", "5433", "-U", "myuser", "--no-owner", "--no-privileges", "-d", "dst_db"]);
    expect(dumpOpts.env.PGPASSWORD).toBe("p@ss");
    const libDir = join(root, "16", "lib");
    expect(dumpOpts.env.DYLD_LIBRARY_PATH).toBe([libDir, process.env.DYLD_LIBRARY_PATH].filter(Boolean).join(":"));

    expect(events).toContainEqual({ type: "log", data: "using bundled pg tools v16 for server v16" });
    expect(events).toContainEqual({ type: "log", data: "pg_dump: reading schemas" });
    expect(events).toContainEqual({ type: "log", data: "pg_restore: creating TABLE" });
  });

  it("falls back to localhost/5432/postgres and adds no loader path when the URL and lib dir are bare", async () => {
    const root = makeRoot();
    bundleMajor(root, 16); // no lib dir
    const { dump, restore } = spawnPair();
    const events: WorktreeOpEvent[] = [];

    // serverMajor defaults to null; linux-pinned so the LD_ branch is asserted on mac dev hosts too.
    const runner = withPlatform("linux", () => createPgToolRunnerAt(root, "postgresql:///db"));
    const p = runner.dumpRestore("a", "b", (e) => events.push(e));
    dump.emit("close", 0);
    restore.emit("close", 0);
    await expect(p).resolves.toBeUndefined();

    const [, dumpArgs, dumpOpts] = spawnMock.mock.calls[0];
    expect(dumpArgs).toEqual(["-h", "localhost", "-p", "5432", "-U", "postgres", "-Fc", "--compress=0", "a"]);
    // No lib dir → the loader var passes through from process.env untouched.
    expect(dumpOpts.env.LD_LIBRARY_PATH).toBe(process.env.LD_LIBRARY_PATH);
    expect(events).toContainEqual({ type: "log", data: "using bundled pg tools v16" });
  });

  it("rejects when pg_dump exits non-zero, killing restore and ignoring a later restore close", async () => {
    const root = makeRoot();
    bundleMajor(root, 16, { lib: true });
    const { dump, restore } = spawnPair();

    const runner = createPgToolRunnerAt(root, "postgresql://u:p@h:5432/x");
    const p = runner.dumpRestore("a", "b", () => {});
    dump.emit("close", 3);
    restore.emit("close", 0); // no-op: dumpFailed/settled short-circuit
    await expect(p).rejects.toThrow("pg_dump exited with code 3");
    expect(restore.kill).toHaveBeenCalled();
  });

  it("rejects when pg_restore exits non-zero after a clean dump", async () => {
    const root = makeRoot();
    bundleMajor(root, 16);
    const { dump, restore } = spawnPair();

    const runner = createPgToolRunnerAt(root, "postgresql://u:p@h:5432/x");
    const p = runner.dumpRestore("a", "b", () => {});
    dump.emit("close", 0);
    restore.emit("close", 2);
    await expect(p).rejects.toThrow("pg_restore exited with code 2");
  });

  // What pg_restore 18 printed about a Postgres 16 server.
  const timeoutRefused = [
    'pg_restore: error: could not execute query: ERROR:  unrecognized configuration parameter "transaction_timeout"',
    "Command was: SET transaction_timeout = 0;",
  ];
  it.each([
    ["in English", [...timeoutRefused, "pg_restore: warning: errors ignored on restore: 1"]],
    [
      "in German",
      [
        "pg_restore: Fehler: could not execute query: FEHLER:  unbekannter Konfigurationsparameter »transaction_timeout«",
        "Die Anweisung war: SET transaction_timeout = 0;",
        "pg_restore: Warnung: bei Wiederherstellung ignorierte Fehler: 1",
      ],
    ],
  ])("takes the copy when a server before 17 refused nothing but transaction_timeout, %s", async (_language, lines) => {
    const root = makeRoot();
    bundleMajor(root, 18);
    const { dump, restore } = spawnPair();

    const p = createPgToolRunnerAt(root, "postgresql://u:p@h:5432/x", { serverMajor: 16 }).dumpRestore("a", "b", () => {});
    const text = `${lines.join("\n")}\n`;
    // In two pieces, as a pipe can deliver it.
    restore.stderr.emit("data", Buffer.from(text.slice(0, 130)));
    restore.stderr.emit("data", Buffer.from(text.slice(130)));
    dump.emit("close", 0);
    restore.emit("close", 1);
    await expect(p).resolves.toBeUndefined();
  });

  it.each([
    [
      "another statement failed too",
      1,
      [
        ...timeoutRefused,
        'pg_restore: error: could not execute query: ERROR:  type "public.vector" does not exist',
        "Command was: CREATE TABLE public.item (embedding public.vector);",
        "pg_restore: warning: errors ignored on restore: 2",
      ],
    ],
    ["eleven did", 1, [...timeoutRefused, "pg_restore: warning: errors ignored on restore: 11"]],
    ["it stopped halfway", 1, [...timeoutRefused, "pg_restore: error: could not read from input file: end of file"]],
    [
      "the one error was another",
      1,
      ['pg_restore: error: COPY failed for table "t": ERROR:  x', "pg_restore: warning: errors ignored on restore: 1"],
    ],
    ["it exited with another code", 2, [...timeoutRefused, "pg_restore: warning: errors ignored on restore: 1"]],
  ])("rejects when transaction_timeout was refused but %s", async (_why, code, lines) => {
    const root = makeRoot();
    bundleMajor(root, 18);
    const { dump, restore } = spawnPair();

    const p = createPgToolRunnerAt(root, "postgresql://u:p@h:5432/x", { serverMajor: 16 }).dumpRestore("a", "b", () => {});
    restore.stderr.emit("data", Buffer.from(`${lines.join("\n")}\n`));
    dump.emit("close", 0);
    restore.emit("close", code);
    await expect(p).rejects.toThrow(`pg_restore exited with code ${code}`);
  });

  it("ignores a non-zero dump close that arrives after restore already settled", async () => {
    const root = makeRoot();
    bundleMajor(root, 16);
    const { dump, restore } = spawnPair();

    const runner = createPgToolRunnerAt(root, "postgresql://u:p@h:5432/x");
    const p = runner.dumpRestore("a", "b", () => {});
    restore.emit("close", 1); // settles first
    dump.emit("close", 1); // code !== 0 but already settled -> no-op
    await expect(p).rejects.toThrow("pg_restore exited with code 1");
    expect(restore.kill).not.toHaveBeenCalled();
  });

  it("rejects on a dump process spawn error", async () => {
    const root = makeRoot();
    bundleMajor(root, 16);
    const { dump } = spawnPair();

    const runner = createPgToolRunnerAt(root, "postgresql://u:p@h:5432/x");
    const p = runner.dumpRestore("a", "b", () => {});
    dump.emit("error", new Error("dump spawn failed"));
    await expect(p).rejects.toThrow("dump spawn failed");
  });

  it("rejects on a restore process spawn error", async () => {
    const root = makeRoot();
    bundleMajor(root, 16);
    const { restore } = spawnPair();

    const runner = createPgToolRunnerAt(root, "postgresql://u:p@h:5432/x");
    const p = runner.dumpRestore("a", "b", () => {});
    restore.emit("error", new Error("restore spawn failed"));
    await expect(p).rejects.toThrow("restore spawn failed");
  });

  it("rejects when the dump stdout stream errors (EPIPE) via the settle guard", async () => {
    const root = makeRoot();
    bundleMajor(root, 16);
    const { dump } = spawnPair();

    const runner = createPgToolRunnerAt(root, "postgresql://u:p@h:5432/x");
    const p = runner.dumpRestore("a", "b", () => {});
    dump.stdout.emit("error", new Error("write EPIPE"));
    await expect(p).rejects.toThrow("write EPIPE");
  });

  it("rejects when the restore stdin stream errors (EPIPE)", async () => {
    const root = makeRoot();
    bundleMajor(root, 16);
    const { restore } = spawnPair();

    const runner = createPgToolRunnerAt(root, "postgresql://u:p@h:5432/x");
    const p = runner.dumpRestore("a", "b", () => {});
    restore.stdin.emit("error", new Error("stdin EPIPE"));
    await expect(p).rejects.toThrow("stdin EPIPE");
  });

  it("rejects immediately with 'action cancelled' when the signal is already aborted", async () => {
    const root = makeRoot();
    bundleMajor(root, 16);
    const { dump, restore } = spawnPair();
    const controller = new AbortController();
    controller.abort();

    const runner = createPgToolRunnerAt(root, "postgresql://u:p@h:5432/x", { signal: controller.signal });
    const p = runner.dumpRestore("a", "b", () => {});
    await expect(p).rejects.toThrow("action cancelled");
    expect(dump.kill).toHaveBeenCalledWith("SIGTERM");
    expect(restore.kill).toHaveBeenCalledWith("SIGTERM");
  });

  it("ignores a late error after already settling (the settle guard)", async () => {
    const root = makeRoot();
    bundleMajor(root, 16);
    const { dump, restore } = spawnPair();

    const runner = createPgToolRunnerAt(root, "postgresql://u:p@h:5432/x");
    const p = runner.dumpRestore("a", "b", () => {});
    dump.emit("close", 0);
    restore.emit("close", 0);
    await expect(p).resolves.toBeUndefined();

    // A trailing stream error must be a no-op: settle short-circuits on the second call.
    expect(() => dump.stdout.emit("error", new Error("late EPIPE"))).not.toThrow();
  });

  it("emits throttled progress events counting bytes through the pipe against the probed source size", async () => {
    const root = makeRoot();
    bundleMajor(root, 16);
    const { dump, restore } = spawnPair();
    const events: WorktreeOpEvent[] = [];

    // progressIntervalMs 0: every chunk may emit, keeping the test time-independent.
    const runner = createPgToolRunnerAt(root, "postgresql://u:p@h:5432/x", {
      serverMajor: 16,
      progressIntervalMs: 0,
      sourceSizeBytes: (db) => Promise.resolve(db === "src_db" ? 1_000_000 : null),
    });
    const p = runner.dumpRestore("src_db", "dst_db", (e) => events.push(e));
    await Promise.resolve(); // let the size probe settle before data flows

    dump.stdout.emit("data", Buffer.alloc(250_000));
    dump.stdout.emit("data", Buffer.alloc(250_000));
    dump.emit("close", 0);
    restore.emit("close", 0);
    await expect(p).resolves.toBeUndefined();

    const progress = events.filter((e) => e.type === "progress");
    expect(progress).toHaveLength(2);
    expect(progress[0]).toMatchObject({ step: "dump-restore", bytes: 250_000, totalBytes: 1_000_000 });
    expect(progress[1]).toMatchObject({ bytes: 500_000, data: "500.0 kB / ~1.0 MB (50%)" });
  });

  it("keeps copying (progress with unknown total) when the size probe fails or is absent", async () => {
    const root = makeRoot();
    bundleMajor(root, 16);
    const { dump, restore } = spawnPair();
    const events: WorktreeOpEvent[] = [];

    const runner = createPgToolRunnerAt(root, "postgresql://u:p@h:5432/x", {
      serverMajor: 16,
      progressIntervalMs: 0,
      sourceSizeBytes: () => Promise.reject(new Error("probe failed")),
    });
    const p = runner.dumpRestore("a", "b", (e) => events.push(e));
    await Promise.resolve();

    dump.stdout.emit("data", Buffer.alloc(1500));
    dump.emit("close", 0);
    restore.emit("close", 0);
    await expect(p).resolves.toBeUndefined();

    const progress = events.filter((e) => e.type === "progress");
    expect(progress).toEqual([{ type: "progress", step: "dump-restore", bytes: 1500, totalBytes: null, data: "1.5 kB copied" }]);
  });

  it("rejects with 'action cancelled' when the signal aborts mid-run", async () => {
    const root = makeRoot();
    bundleMajor(root, 16);
    const { dump, restore } = spawnPair();
    const controller = new AbortController();

    const runner = createPgToolRunnerAt(root, "postgresql://u:p@h:5432/x", { signal: controller.signal });
    const p = runner.dumpRestore("a", "b", () => {});
    controller.abort();
    await expect(p).rejects.toThrow("action cancelled");
    expect(dump.kill).toHaveBeenCalledWith("SIGTERM");
    expect(restore.kill).toHaveBeenCalledWith("SIGTERM");
  });
});

describe("formatBytes / formatProgress", () => {
  it("formats byte counts across unit boundaries", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(999)).toBe("999 B");
    expect(formatBytes(1500)).toBe("1.5 kB");
    expect(formatBytes(312_000_000)).toBe("312.0 MB");
    expect(formatBytes(1_100_000_000)).toBe("1.1 GB");
    expect(formatBytes(2_500_000_000_000)).toBe("2.5 TB");
  });

  it("formats progress with a total (percent capped at 99) and without one", () => {
    expect(formatProgress(312_000_000, 1_100_000_000)).toBe("312.0 MB / ~1.1 GB (28%)");
    expect(formatProgress(2_000_000, 1_000_000)).toBe("2.0 MB / ~1.0 MB (99%)");
    expect(formatProgress(500, null)).toBe("500 B copied");
    expect(formatProgress(500, 0)).toBe("500 B copied");
  });
});

describe("dumpSchema", () => {
  type Done = (error: Error | null, stdout: string, stderr: string) => void;

  it("asks pg_dump for the schema alone, without waiting long for a lock", async () => {
    const root = makeRoot();
    bundleMajor(root, 16);
    execFileMock.mockImplementation((_file: string, _args: string[], _opts: unknown, done: Done) => done(null, "CREATE TABLE t ();", ""));

    await expect(createPgToolRunnerAt(root, "postgres://u:p@h:5433/app").dumpSchema("app")).resolves.toBe("CREATE TABLE t ();");
    const [file, args, opts] = execFileMock.mock.calls[0];
    expect(file).toBe(join(root, "16", "bin", "pg_dump"));
    expect(args).toEqual(
      expect.arrayContaining(["-p", "5433", "--schema-only", "--no-owner", "--no-privileges", "--lock-wait-timeout=1000", "app"])
    );
    expect(opts.env.PGPASSWORD).toBe("p");
  });

  it("rejects with what pg_dump said, else with the error itself", async () => {
    const root = makeRoot();
    bundleMajor(root, 16);
    const runner = createPgToolRunnerAt(root, "postgres://u:p@h:5433/app");
    execFileMock.mockImplementationOnce((_file: string, _args: string[], _opts: unknown, done: Done) =>
      done(new Error("Command failed: /long/command line"), "", "pg_dump: error: canceling statement due to lock timeout\n")
    );
    await expect(runner.dumpSchema("app")).rejects.toThrow(/^pg_dump: error: canceling statement due to lock timeout$/);
    execFileMock.mockImplementationOnce((_file: string, _args: string[], _opts: unknown, done: Done) => done(new Error("ENOENT"), "", ""));
    await expect(runner.dumpSchema("app")).rejects.toThrow("ENOENT");
  });
});

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";

import type { WorktreeOpEvent } from "@branchkit/core/pg-ports";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  availablePgMajorsAt,
  createPgToolRunnerAt,
  formatBytes,
  formatProgress,
  loaderEnv,
  pgBinDirAt,
  pgPlatformArchDir,
  type PgToolRunnerOptions,
} from "./pg-tool-runner";
import { withPlatform } from "./testing/with-platform";

const URL = "postgresql://myuser:p%40ss@myhost:5433/db";
let root: string;

/**
 * Two programs in the place of the bundled ones: each writes down how it was started and then runs its script. By default
 * they do what a copy comes down to, and `pg_restore.in` has what came through.
 */
function bundleMajor(major: number, { dump = "echo data", restore = "cat > $0.in", lib = false } = {}): void {
  const bin = join(root, String(major), "bin");

  mkdirSync(bin, { recursive: true });

  for (const [tool, script] of [["pg_dump", dump] as const, ["pg_restore", restore] as const]) {
    const keep = 'for arg; do echo "$arg"; done > $0.args; echo "$PGPASSWORD" > $0.password';

    writeFileSync(join(bin, tool), `#!/bin/sh\n${keep}\n${script}\n`, { mode: 0o755 });
  }

  if (lib) {
    mkdirSync(join(root, String(major), "lib"));
  }
}

/**
 * Up to five seconds of doing nothing, in which a shell runs its trap within 0.05 s. Not `sleep 5 & wait`: a signal that
 * comes just before a shell starts to wait gets its trap only after those five seconds.
 */
const IDLE = "i=0; while [ $i -lt 100 ]; do sleep 0.05; i=$((i + 1)); done";

const written = (file: string, major = 16): string => readFileSync(join(root, String(major), "bin", file), "utf8");

/** Copy with the bundled programs, and give what was reported meanwhile. */
async function copy(options: PgToolRunnerOptions = {}, events: WorktreeOpEvent[] = []): Promise<WorktreeOpEvent[]> {
  await createPgToolRunnerAt(root, URL, options).dumpRestore("src_db", "dst_db", (event) => events.push(event));

  return events;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "branchkit-pgtools-"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { force: true, recursive: true });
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
    expect(availablePgMajorsAt(join(root, "missing"))).toEqual([]);
  });

  it("keeps only numeric subdir names, ascending", () => {
    for (const name of ["17", "9", "16", "notes", "bin", "17beta", "v18"]) {
      mkdirSync(join(root, name));
    }

    expect(availablePgMajorsAt(root)).toEqual([9, 16, 17]);
  });
});

describe("pgBinDirAt", () => {
  it("joins root/<major>/bin", () => {
    expect(pgBinDirAt("/root", 16)).toBe("/root/16/bin");
  });
});

describe("createPgToolRunnerAt", () => {
  it("throws synchronously when no bundled major is present", () => {
    expect(() => createPgToolRunnerAt(root, URL)).toThrow(/no bundled pg tools found/);
  });

  it("rejects when the bundled binary is missing from an otherwise-present major", async () => {
    mkdirSync(join(root, "16"));
    await expect(copy()).rejects.toMatchObject({ code: "NO_PG_TOOLS", message: expect.stringMatching(/bundled pg_dump not found/) });
  });

  it("copies with the tools of the server's version, and says what they say", async () => {
    bundleMajor(16, { dump: "echo reading schemas >&2; echo >&2; echo data", restore: "cat > $0.in; echo creating TABLE >&2" });
    bundleMajor(17);

    const events = await copy({ serverMajor: 16 });

    expect(written("pg_restore.in")).toBe("data\n");

    expect(written("pg_dump.args").trim().split("\n")).toEqual([
      "-h",
      "myhost",
      "-p",
      "5433",
      "-U",
      "myuser",
      "--no-password",
      "-Fc",
      "--compress=0",
      "src_db",
    ]);

    expect(written("pg_restore.args").trim().split("\n")).toEqual([
      "-h",
      "myhost",
      "-p",
      "5433",
      "-U",
      "myuser",
      "--no-password",
      "--no-owner",
      "--no-privileges",
      "-d",
      "dst_db",
    ]);

    expect([written("pg_dump.password"), written("pg_restore.password")]).toEqual(["p@ss\n", "p@ss\n"]);

    expect(events.filter(({ type }) => type === "log").map(({ data }) => data)).toEqual([
      "using bundled pg tools v16 for server v16",
      "reading schemas",
      "creating TABLE",
    ]);
  });

  it("uses the newest tools when the server's version is not known, and Postgres' defaults for what the URL leaves out", async () => {
    bundleMajor(16);
    bundleMajor(17);
    const events: WorktreeOpEvent[] = [];

    await createPgToolRunnerAt(root, "postgresql:///db").dumpRestore("a", "b", (event) => events.push(event));

    expect(written("pg_dump.args", 17).trim().split("\n")).toEqual([
      "-h",
      "localhost",
      "-p",
      "5432",
      "-U",
      process.env.PGUSER || userInfo().username,
      "--no-password",
      "-Fc",
      "--compress=0",
      "a",
    ]);

    expect(events[0]).toEqual({ data: "using bundled pg tools v17", type: "log" });
  });

  it("leaves $PGPASSWORD to the tools when the URL has no password, as the driver does", async () => {
    vi.stubEnv("PGPASSWORD", "from the shell");
    bundleMajor(16);
    const runner = createPgToolRunnerAt(root, "postgresql://myuser@myhost/db");

    await runner.dumpRestore("a", "b", () => undefined);
    expect([written("pg_dump.password"), written("pg_restore.password")]).toEqual(["from the shell\n", "from the shell\n"]);
    await copy();
    expect(written("pg_dump.password")).toBe("p@ss\n");
  });

  it("lets the tools give their connections their own name, not the one that an app was given", async () => {
    vi.stubEnv("PGAPPNAME", "branchkit:shop_dev_feature");
    const keep = 'echo "name: $PGAPPNAME" > $0.name';

    bundleMajor(16, { dump: `${keep}; echo data`, restore: `${keep}; cat > /dev/null` });
    await copy();
    expect([written("pg_dump.name"), written("pg_restore.name")]).toEqual(["name: \n", "name: \n"]);
  });

  it("lets the tools find the libraries they come with", async () => {
    // macOS takes DYLD_ variables away from a shell script, so this one goes by that of Linux on every machine.
    bundleMajor(16, { dump: 'echo "$LD_LIBRARY_PATH" > $0.lib; echo data', lib: true });
    await withPlatform("linux", () => createPgToolRunnerAt(root, URL)).dumpRestore("a", "b", () => undefined);
    const own = process.env.LD_LIBRARY_PATH;

    expect(written("pg_dump.lib").trim()).toBe([join(root, "16", "lib"), own].filter(Boolean).join(":"));
  });

  it("rejects when pg_dump fails, also when pg_restore was happy with what it got", async () => {
    bundleMajor(16, { dump: "echo part; exit 3" });
    await expect(copy()).rejects.toMatchObject({ code: "PG_TOOLS_FAILED", message: expect.stringContaining("pg_dump exited with code 3") });
    // Its output ends before it does.
    bundleMajor(16, { dump: "echo part; exec >&-; sleep 0.3; exit 3" });
    await expect(copy()).rejects.toThrow("pg_dump exited with code 3");
    expect(written("pg_restore.in")).toBe("part\n");
  });

  it("rejects when pg_restore fails after a clean dump", async () => {
    bundleMajor(16, { restore: "cat > /dev/null; exit 2" });
    await expect(copy()).rejects.toThrow("pg_restore exited with code 2");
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
    writeFileSync(join(root, "said"), `${lines.join("\n")}\n`);
    // In two pieces, as a pipe can deliver it.
    bundleMajor(18, { restore: `cat > $0.in; head -c 130 ${root}/said >&2; sleep 0.1; tail -c +131 ${root}/said >&2; exit 1` });
    await copy({ serverMajor: 16 });
    expect(written("pg_restore.in", 18)).toBe("data\n");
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
    writeFileSync(join(root, "said"), `${lines.join("\n")}\n`);
    bundleMajor(18, { restore: `cat > /dev/null; cat ${root}/said >&2; exit ${code}` });
    await expect(copy({ serverMajor: 16 })).rejects.toThrow(`pg_restore exited with code ${code}`);
  });

  it("rejects when pg_dump fails after a restore that was fine but for transaction_timeout", async () => {
    writeFileSync(join(root, "said"), `${timeoutRefused.join("\n")}\npg_restore: warning: errors ignored on restore: 1\n`);
    bundleMajor(18, { dump: "exec >&-; sleep 0.3; exit 1", restore: `cat > /dev/null; cat ${root}/said >&2; exit 1` });
    await expect(copy({ serverMajor: 16 })).rejects.toThrow("pg_dump exited with code 1");
  });

  it("stops the one that still runs when the other fails", async () => {
    // Not before the other one can be told to stop.
    const failing = 'until [ -e "$(dirname "$0")/pg_dump.started" ]; do sleep 0.01; done; exit 2';

    bundleMajor(16, { dump: `trap 'touch $0.stopped; exit 1' TERM; touch $0.started; exec >&-; ${IDLE}`, restore: failing });
    await expect(copy()).rejects.toThrow("pg_restore exited with code 2");
    await expect.poll(() => existsSync(join(root, "16/bin/pg_dump.stopped")), { timeout: 10_000 }).toBe(true);
    const dump = 'until [ -e "$(dirname "$0")/pg_restore.started" ]; do sleep 0.01; done; exit 3';

    bundleMajor(16, { dump, restore: `trap 'touch $0.stopped; exit 0' TERM; touch $0.started; ${IDLE}` });
    await expect(copy()).rejects.toThrow("pg_dump exited with code 3");
    await expect.poll(() => existsSync(join(root, "16/bin/pg_restore.stopped")), { timeout: 10_000 }).toBe(true);
  }, 20_000);

  it("rejects, and does not bring down the process, when pg_restore ends while pg_dump writes on", async () => {
    // It stops reading a while before it ends, so the write fails while nothing else has.
    bundleMajor(16, { dump: "yes data | head -c 5000000", restore: "exec <&-; sleep 0.3; exit 1" });
    await expect(copy()).rejects.toThrow("EPIPE");
  });

  it("rejects when a tool can't be started", async () => {
    bundleMajor(16);
    rmSync(join(root, "16/bin/pg_restore"));
    writeFileSync(join(root, "16/bin/pg_restore"), "", { mode: 0o644 });
    await expect(copy()).rejects.toThrow("EACCES");
    rmSync(join(root, "16/bin/pg_dump"));
    writeFileSync(join(root, "16/bin/pg_dump"), "", { mode: 0o644 });
    await expect(copy()).rejects.toThrow("EACCES");
  });

  it("stops both when it is cancelled", async () => {
    const wait = `trap 'touch $0.stopped; exit 0' TERM; touch $0.started; ${IDLE}`;

    bundleMajor(16, { dump: wait, restore: wait });
    const there = (what: string) => ["pg_dump", "pg_restore"].every((tool) => existsSync(join(root, "16/bin", `${tool}.${what}`)));
    const controller = new AbortController();
    const running = copy({ signal: controller.signal });

    await expect.poll(() => there("started"), { timeout: 10_000 }).toBe(true);
    controller.abort();
    await expect(running).rejects.toThrow("action cancelled");
    await expect.poll(() => there("stopped"), { timeout: 10_000 }).toBe(true);
  }, 20_000);

  it("starts nothing when it was cancelled beforehand", async () => {
    // There is no program to start, so a copy that tries to fails on that.
    mkdirSync(join(root, "16/bin"), { recursive: true });
    await expect(copy({ signal: AbortSignal.abort() })).rejects.toThrow("action cancelled");
  });

  it("says how far it is, by the size of the source, and no more often than asked", async () => {
    bundleMajor(16, { dump: "head -c 1000 /dev/zero; sleep 0.2; head -c 500 /dev/zero" });
    const progressOf = (events: WorktreeOpEvent[]) => events.filter(({ type }) => type === "progress");

    const sourceSizeBytes = (db: string) => Promise.resolve(db === "src_db" ? 3000 : null);
    const all = progressOf(await copy({ progressIntervalMs: 0, sourceSizeBytes }));

    expect(all).toMatchObject([
      { bytes: 1000, step: "dump-restore", totalBytes: 3000 },
      { bytes: 1500, data: "1.5 kB / ~3.0 kB (50%)", totalBytes: 3000 },
    ]);

    // Half a second apart unless told otherwise.
    expect(progressOf(await copy({ sourceSizeBytes }))).toMatchObject([{ bytes: 1000 }]);
  });

  it("copies on when the size can't be told", async () => {
    bundleMajor(16, { dump: "head -c 1500 /dev/zero" });
    const events = await copy({ sourceSizeBytes: () => Promise.reject(new Error("probe failed")) });

    expect(events.filter(({ type }) => type === "progress")).toEqual([
      { bytes: 1500, data: "1.5 kB copied", step: "dump-restore", totalBytes: null, type: "progress" },
    ]);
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
  it("asks pg_dump for the schema alone, without waiting long for a lock", async () => {
    bundleMajor(16, { dump: "echo 'CREATE TABLE t ();'" });
    await expect(createPgToolRunnerAt(root, URL).dumpSchema("app")).resolves.toBe("CREATE TABLE t ();\n");

    expect(written("pg_dump.args").trim().split("\n")).toEqual([
      "-h",
      "myhost",
      "-p",
      "5433",
      "-U",
      "myuser",
      "--no-password",
      "--schema-only",
      "--no-owner",
      "--no-privileges",
      "--lock-wait-timeout=1000",
      "app",
    ]);

    expect(written("pg_dump.password")).toBe("p@ss\n");
  });

  it("has room for a large schema", async () => {
    bundleMajor(16, { dump: "head -c 5000000 /dev/zero" });
    expect(await createPgToolRunnerAt(root, URL).dumpSchema("app")).toHaveLength(5_000_000);
  });

  it("rejects with what pg_dump said, else with the error itself", async () => {
    bundleMajor(16, { dump: "echo 'pg_dump: error: canceling statement due to lock timeout' >&2; exit 1" });
    const runner = createPgToolRunnerAt(root, URL);

    await expect(runner.dumpSchema("app")).rejects.toMatchObject({
      code: "PG_TOOLS_FAILED",
      message: expect.stringMatching(/^pg_dump: error: canceling statement due to lock timeout$/),
    });

    bundleMajor(16, { dump: "exit 1" });
    await expect(runner.dumpSchema("app")).rejects.toThrow("Command failed");
  });
});

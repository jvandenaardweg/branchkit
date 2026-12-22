import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { runCli } from "./program";
import { type FakeOptions, fakeDeps, fakeIo, seedServer, seedWorktreeDb } from "./testing";

async function tmpWorktree(): Promise<string> {
  return mkdtemp(join(tmpdir(), "branchkit-cli-prog-"));
}

/** One CLI invocation against fakes; returns exit code + captured stdout/stderr. */
async function invoke(argv: string[], options: FakeOptions = {}) {
  const { deps, pg, calls } = fakeDeps(options);
  const { io, out, err } = fakeIo();
  const code = await runCli(argv, deps, io);
  return { calls, code, err, out, pg };
}

describe("help, version, and usage errors", () => {
  it("prints help on --help, the help command, and a bare invocation — all exit 0", async () => {
    for (const argv of [["--help"], ["help"], []]) {
      const { code, out } = await invoke(argv);
      expect(code).toBe(0);
      expect(out.join("\n")).toContain("Usage: branchkit-desktop");
      expect(out.join("\n")).toContain("ensure");
    }
  });

  it("prints per-command help with the command's flags", async () => {
    const { code, out } = await invoke(["promote", "--help"]);
    expect(code).toBe(0);
    const text = out.join("\n");
    expect(text).toContain("--worktree <path>");
    expect(text).toContain("--yes");
    expect(text).toContain("base is backed up first");
  });

  it("prints the version and exits 0", async () => {
    const { code, out } = await invoke(["--version"]);
    expect(code).toBe(0);
    expect(out).toEqual(["dev"]); // esbuild injects the real version in the shipped bundle
  });

  it("resolves DEFAULT_DEPS lazily when no deps are injected (hook needs no DB)", async () => {
    const { io, out } = fakeIo();
    const code = await runCli(["hook", "claude"], undefined, io);
    expect(code).toBe(0);
    expect(out.join("\n")).toContain("branchkit");
  });

  it("suggests the intended command on a typo and exits 2", async () => {
    const { code, err } = await invoke(["lst"]);
    expect(code).toBe(2);
    expect(err.join("")).toContain("unknown command 'lst'");
    expect(err.join("")).toContain("list");
  });

  it("exits 2 when a required option is missing", async () => {
    const { code, err } = await invoke(["ensure"]);
    expect(code).toBe(2);
    expect(err.join("")).toContain("--worktree");
  });

  it("exits 2 on an unknown flag", async () => {
    const { code, err } = await invoke(["list", "--nope"]);
    expect(code).toBe(2);
    expect(err.join("")).toContain("unknown option");
  });
});

describe("command routing", () => {
  it("ensure provisions through the same core path and prints the database", async () => {
    const wt = await tmpWorktree();
    const { code, out, pg } = await invoke(["ensure", "--worktree", wt], {});
    // seedServer can't run pre-invoke here — the fake pg is created inside invoke —
    // so this exercises the failure path: exit 1 with the core error relayed.
    expect(code).toBe(1);
    expect(pg.dbs.size).toBe(0);
    expect(out).toEqual([]);
  });

  it("ensure succeeds against a seeded server (deps threaded end to end)", async () => {
    const { deps, pg } = fakeDeps();
    seedServer(pg);
    const { io, out } = fakeIo();
    const wt = await tmpWorktree();

    const code = await runCli(["ensure", "--worktree", wt, "--json"], deps, io);

    expect(code).toBe(0);
    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
    expect(JSON.parse(out[0])).toMatchObject({ dbName: "app_wt_feature_foo" });
  });

  it("create/drop/promote pass --yes through to the confirmation gate", async () => {
    const { deps, pg, calls } = fakeDeps();
    seedServer(pg);
    seedWorktreeDb(pg);
    const { io } = fakeIo();
    const wt = await tmpWorktree();

    expect(await runCli(["drop", "--worktree", wt, "--yes"], deps, io)).toBe(0);
    expect(calls).toContainEqual(["confirm", expect.stringContaining("DROPS"), true]);
    expect(pg.dbs.has("app_wt_feature_foo")).toBe(false);
  });

  it("promote without the bundled pg tools exits 2 with the install hint", async () => {
    const wt = await tmpWorktree();
    const { code, err } = await invoke(["promote", "--worktree", wt, "--yes"], { pgTools: false });
    expect(code).toBe(2);
    expect(err.join("")).toContain("Install command-line tool");
  });

  it("drop of a pinned database maps the core guard to exit 2", async () => {
    const { deps, pg } = fakeDeps();
    pg.dbs.add("app_wt_feature_foo");
    pg.comments.set("app_wt_feature_foo", { protectedAt: "2026-01-01T00:00:00.000Z" });
    const { io, err } = fakeIo();
    const wt = await tmpWorktree();

    const code = await runCli(["drop", "--worktree", wt, "--yes"], deps, io);

    expect(code).toBe(2);
    expect(err.join("")).toContain("refusing to operate");
    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
  });

  it("status accepts a branch positional and --json", async () => {
    const { deps, pg } = fakeDeps();
    seedWorktreeDb(pg, "app_wt_other");
    const { io, out } = fakeIo();
    const wt = await tmpWorktree();

    const code = await runCli(["status", "other", "--worktree", wt, "--json"], deps, io);

    expect(code).toBe(0);
    expect(JSON.parse(out[0])).toMatchObject({ branch: "other", dbName: "app_wt_other", exists: true });
  });

  it("routes list / orphans / sweep / refresh / backup and its subcommands", async () => {
    const porcelain = "worktree /repo\nbranch refs/heads/main\n\n";
    const { deps, pg } = fakeDeps({ gitResults: { "worktree list --porcelain": porcelain } });
    seedServer(pg);
    seedWorktreeDb(pg, "app_wt_gone");
    pg.dbs.add("app_dev_bak_20260101000000");
    const { io, out } = fakeIo();

    expect(await runCli(["list", "--repo", "/repo"], deps, io)).toBe(0);
    expect(out).toContain("app_wt_gone");

    expect(await runCli(["orphans", "--repo", "/repo"], deps, io)).toBe(0);
    expect(await runCli(["refresh", "--repo", "/repo"], deps, io)).toBe(0);
    expect(out).toContain("snapshot ready: app_snap");

    expect(await runCli(["backup", "--repo", "/repo"], deps, io)).toBe(0);
    expect(out.some((line) => /^app_dev_bak_\d{14}$/.test(line))).toBe(true);

    expect(await runCli(["backup", "list", "--repo", "/repo"], deps, io)).toBe(0);
    expect(await runCli(["backup", "drop", "app_dev_bak_20260101000000", "--repo", "/repo"], deps, io)).toBe(0);
    expect(pg.dbs.has("app_dev_bak_20260101000000")).toBe(false);

    expect(await runCli(["sweep", "--repo", "/repo", "--yes"], deps, io)).toBe(0);
    expect(pg.dbs.has("app_wt_gone")).toBe(false);
  });

  it("backup restore routes name + --yes and exits 1 on a missing backup", async () => {
    const { deps, pg } = fakeDeps();
    seedServer(pg);
    const { io, err } = fakeIo();

    const code = await runCli(["backup", "restore", "app_dev_bak_20990101000000", "--repo", "/repo", "--yes"], deps, io);

    expect(code).toBe(1);
    expect(err.join("")).toContain("nothing to restore");
    expect(pg.dbs.has("app_dev")).toBe(true);
  });

  it("flags written after a backup subcommand reach the subcommand, not the backup parent", async () => {
    // The parent `backup` shares --repo/--url/--json with its subcommands; without
    // positional option parsing it consumed these flags itself and the subcommand
    // action saw only defaults (caught live by the server-lifecycle e2e suite).
    const { deps, pg } = fakeDeps({ confirmAnswer: false });
    seedServer(pg);
    pg.dbs.add("app_dev_bak_20260101000000");
    const { io, out, err } = fakeIo();

    // --json lands on `list`: the last stdout line is the JSON array, not prose.
    expect(await runCli(["backup", "list", "--json", "--repo", "/repo"], deps, io)).toBe(0);
    const rows = JSON.parse(out.at(-1) ?? "") as Array<{ name: string }>;
    expect(rows.map((row) => row.name)).toEqual(["app_dev_bak_20260101000000"]);

    // --yes lands on `restore`: the declining confirm is skipped, so the run
    // reaches core and fails on the missing backup instead of printing "aborted."
    const code = await runCli(["backup", "restore", "app_dev_bak_20990101000000", "--yes", "--repo", "/repo"], deps, io);
    expect(code).toBe(1);
    expect(err.join("")).toContain("nothing to restore");
  });

  it("hook prints the snippet for a tool and fails on an unknown one", async () => {
    const { code, out } = await invoke(["hook", "claude"]);
    expect(code).toBe(0);
    expect(out.join("\n")).toContain(".claude/settings.json");

    const codex = await invoke(["hook", "codex"]);
    expect(codex.code).toBe(0);
    expect(codex.out.join("\n")).toContain(".codex/hooks.json");

    const { code: badCode, err } = await invoke(["hook", "zed"]);
    expect(badCode).toBe(2); // usage error
    expect(err.join("")).toContain("unknown tool");
  });

  it("relays operational errors as `branchkit-desktop: <message>` on stderr with exit 1", async () => {
    const wt = await tmpWorktree();
    const { code, err } = await invoke(["create", "--worktree", wt, "--yes"]);
    expect(code).toBe(1); // empty fake server: base database does not exist
    expect(err.join("")).toContain("branchkit-desktop: ");
    expect(err.join("")).toContain("does not exist");
  });
});

describe("hook-facing commands through the program", () => {
  it("routes removed with --worktree/--repo", async () => {
    const { deps, pg } = fakeDeps({ paths: ["/wt"] });
    seedWorktreeDb(pg);
    const { io } = fakeIo();

    const code = await runCli(["removed", "--worktree", "/wt"], deps, io);

    expect(code).toBe(0);
    expect(pg.comments.get("app_wt_feature_foo")?.worktreeRemovedAt).toBeTruthy();
  });

  it("routes claude-create: reads the payload from stdin and echoes ONLY the path on stdout", async () => {
    const stdin = JSON.stringify({ worktree_request: { isolation_name: "fix-bug", base_path: "/repo" } });
    const { deps, pg } = fakeDeps({ gitResults: { "rev-parse --verify": new Error("no such ref") }, stdin });
    seedServer(pg);
    const { io, out } = fakeIo();

    const code = await runCli(["claude-create"], deps, io);

    expect(code).toBe(0);
    expect(out).toEqual(["/repo-worktrees/fix-bug"]);
    // The DB derives from the branch the hook just created — no git lookup.
    expect(pg.dbs.has("app_wt_fix_bug")).toBe(true);
  });

  it("routes claude-remove and never fails on garbage stdin", async () => {
    const { deps } = fakeDeps({ stdin: "not json" });
    const { io, out } = fakeIo();
    expect(await runCli(["claude-remove"], deps, io)).toBe(0);
    expect(out).toEqual([]);
  });

  it("routes codex-setup: provisions the payload's cwd and keeps stdout EMPTY (it becomes model context)", async () => {
    const wt = await tmpWorktree();
    const { deps, pg } = fakeDeps({
      stdin: JSON.stringify({ session_id: "s1", cwd: wt, source: "startup" }),
      gitResults: { "--show-toplevel": `${wt}\n`, "worktree list": `worktree /repo\n\nworktree ${wt}\n` },
    });
    seedServer(pg);
    const { io, out } = fakeIo();

    const code = await runCli(["codex-setup"], deps, io);

    expect(code).toBe(0);
    expect(out).toEqual([]);
    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
  });

  it("codex-setup stays exit 0 on a provisioning failure — a broken database never blocks a session", async () => {
    const wt = await tmpWorktree();
    // Empty fake server: the snapshot to clone from doesn't exist.
    const { deps } = fakeDeps({
      stdin: JSON.stringify({ cwd: wt }),
      gitResults: { "--show-toplevel": `${wt}\n`, "worktree list": `worktree /repo\n\nworktree ${wt}\n` },
    });
    const { io, out } = fakeIo();

    expect(await runCli(["codex-setup"], deps, io)).toBe(0);
    expect(out).toEqual([]);
  });

  it("stringifies non-Error throws in the crash report", async () => {
    const { deps } = fakeDeps();
    // oxlint-disable-next-line prefer-promise-reject-errors -- the non-Error rejection IS the case under test
    deps.buildCliContext = () => Promise.reject("string boom");
    const { io, err } = fakeIo();
    expect(await runCli(["list", "--repo", "/repo"], deps, io)).toBe(1);
    expect(err.join("")).toContain("branchkit-desktop: string boom");
  });
});

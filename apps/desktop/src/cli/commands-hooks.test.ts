import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { mergeClaude, mergeCodex, mergeCursor } from "@branchkit/node/integration-config";
import { describe, expect, it, vi } from "vitest";

import { hookSnippet, runClaudeCreate, runClaudeRemove, runCodexSetup, worktreeDirFor } from "./commands-hooks";
import { collectPrint, fakeDeps, seedServer, seedWorktreeDb } from "./testing";

async function tmpWorktree(): Promise<string> {
  return mkdtemp(join(tmpdir(), "branchkit-cli-hooks-"));
}

describe("runClaudeCreate", () => {
  const payload = JSON.stringify({ worktree_request: { isolation_name: "fix-bug", base_path: "/repo" } });

  it("creates the worktree (new branch), provisions, and echoes ONLY the path on stdout", async () => {
    const { deps, pg, calls } = fakeDeps({ gitResults: { "rev-parse --verify": new Error("no such ref") } });
    seedServer(pg);
    const { print, lines } = collectPrint();

    await runClaudeCreate(payload, deps, print);

    const dir = worktreeDirFor("/repo", "fix-bug");
    expect(calls).toContainEqual(["git", `-C /repo worktree add -b fix-bug -- ${dir}`]);
    // The DB derives from the branch the hook just created — no git lookup.
    expect(pg.dbs.has("app_wt_fix_bug")).toBe(true);
    expect(calls.some(([name, args]) => name === "git" && String(args).includes("rev-parse --abbrev-ref"))).toBe(false);
    expect(lines).toEqual([dir]);
  });

  it("reuses an existing branch without -b", async () => {
    const { deps, pg, calls } = fakeDeps({ gitResults: { "rev-parse --verify": "abc123\n" } });
    seedServer(pg);
    await runClaudeCreate(payload, deps, () => {});
    const dir = worktreeDirFor("/repo", "fix-bug");
    expect(calls).toContainEqual(["git", `-C /repo worktree add -- ${dir} fix-bug`]);
  });

  it("relays git worktree-add output to stderr without polluting stdout", async () => {
    const { deps, pg } = fakeDeps({
      gitResults: { "rev-parse --verify": new Error("no such ref"), "worktree add": "Preparing worktree (new branch)\n" },
    });
    seedServer(pg);
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const { print, lines } = collectPrint();

    await runClaudeCreate(payload, deps, print);

    expect(lines).toEqual([worktreeDirFor("/repo", "fix-bug")]);
    expect(stderr).toHaveBeenCalledWith("Preparing worktree (new branch)\n");
    stderr.mockRestore();
  });

  it("still delivers the worktree when provisioning fails (non-fatal)", async () => {
    // Empty server: ensure fails on "base database does not exist".
    const { deps } = fakeDeps({ gitResults: { "rev-parse --verify": new Error("no such ref") } });
    const { print, lines } = collectPrint();

    await runClaudeCreate(payload, deps, print);

    expect(lines).toEqual([worktreeDirFor("/repo", "fix-bug")]);
  });

  it("fails (blocking creation) when git worktree add itself fails or the payload is bad", async () => {
    const { deps } = fakeDeps({ gitResults: { "rev-parse --verify": new Error("no ref"), "worktree add": new Error("boom") } });
    await expect(runClaudeCreate(payload, deps, () => {})).rejects.toThrow(/boom/);
    await expect(runClaudeCreate("not json", deps, () => {})).rejects.toThrow(/JSON payload/);
    await expect(runClaudeCreate("{}", deps, () => {})).rejects.toThrow(/missing worktree_request/);
  });

  it("flattens branch slashes in the worktree directory name", () => {
    expect(worktreeDirFor("/Users/x/repo", "feat/nested/name")).toBe("/Users/x/repo-worktrees/feat-nested-name");
  });

  it("rejects isolation names that resolve outside the worktrees directory", () => {
    for (const name of ["..", ".", ""]) {
      expect(() => worktreeDirFor("/Users/x/repo", name)).toThrow(/invalid isolation name/);
    }
    // Slash-flattening neutralizes path-shaped names — they stay INSIDE the parent.
    expect(worktreeDirFor("/Users/x/repo", "../evil")).toBe("/Users/x/repo-worktrees/..-evil");
    expect(worktreeDirFor("/Users/x/repo", "/etc/passwd")).toBe("/Users/x/repo-worktrees/-etc-passwd");
  });

  it("blocks claude-create on a traversal isolation name before any git command runs", async () => {
    const { deps, calls } = fakeDeps();
    const traversal = JSON.stringify({ worktree_request: { isolation_name: "..", base_path: "/repo" } });
    await expect(runClaudeCreate(traversal, deps, () => {})).rejects.toThrow(/invalid isolation name/);
    expect(calls.some(([name]) => name === "git")).toBe(false);
  });
});

describe("runClaudeRemove", () => {
  it("never throws, even on garbage input", async () => {
    const { deps } = fakeDeps();
    await expect(runClaudeRemove("not json", deps)).resolves.toBeUndefined();
    await expect(runClaudeRemove("{}", deps)).resolves.toBeUndefined();
  });

  it("routes to the removed flow", async () => {
    const { deps, pg } = fakeDeps({ paths: ["/wt"] });
    seedWorktreeDb(pg);
    await runClaudeRemove(JSON.stringify({ worktree_path: "/wt" }), deps);
    expect(pg.comments.get("app_wt_feature_foo")?.worktreeRemovedAt).toBeTruthy();
  });
});

describe("runCodexSetup", () => {
  /** Scripted git for a session inside `toplevel`, with `mainRoot` as the primary checkout. */
  const gitFor = (toplevel: string, mainRoot = "/repo") => ({
    "--show-toplevel": `${toplevel}\n`,
    "worktree list": `worktree ${mainRoot}\nHEAD abc123\n\nworktree ${toplevel}\nHEAD def456\n`,
  });

  it("provisions the payload's cwd like ensure (env file included)", async () => {
    const wt = await tmpWorktree();
    const { deps, pg } = fakeDeps({ gitResults: gitFor(wt) });
    seedServer(pg);

    await runCodexSetup(JSON.stringify({ session_id: "s1", cwd: wt, hook_event_name: "SessionStart", source: "startup" }), deps);

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
    expect(await readFile(join(wt, ".env.local"), "utf8")).toContain("DATABASE_URL=postgres://u@h/app_wt_feature_foo");
  });

  it("normalizes a subdirectory cwd to the worktree root, so the env file lands at the root", async () => {
    const wt = await tmpWorktree();
    const sub = join(wt, "packages", "api");
    await mkdir(sub, { recursive: true });
    const { deps, pg } = fakeDeps({ gitResults: gitFor(wt) });
    seedServer(pg);

    await runCodexSetup(JSON.stringify({ cwd: sub }), deps);

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
    expect(await readFile(join(wt, ".env.local"), "utf8")).toContain("DATABASE_URL=");
  });

  it("skips a subdirectory of the primary checkout (the guard compares toplevels)", async () => {
    const { deps, pg, calls } = fakeDeps({ gitResults: gitFor("/repo", "/repo") });
    seedServer(pg);

    await runCodexSetup(JSON.stringify({ cwd: "/repo/src/nested" }), deps);

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(false);
    expect(calls.some(([name]) => name === "context")).toBe(false);
  });

  it("falls back to process.cwd() on empty, garbage, or cwd-less payloads", async () => {
    // Scripting the toplevel as process.cwd()'s primary makes the fallback observable:
    // the git call targets cwd, the primary guard skips, nothing is provisioned.
    const cwd = resolve(process.cwd());
    for (const stdin of ["", "not json", "null", JSON.stringify({ cwd: 42 })]) {
      const { deps, pg, calls } = fakeDeps({ gitResults: gitFor(cwd, cwd) });
      seedServer(pg);

      await runCodexSetup(stdin, deps);

      expect(calls).toContainEqual(["git", `-C ${cwd} rev-parse --show-toplevel`]);
      expect(pg.dbs.has("app_wt_feature_foo")).toBe(false);
    }
  });

  it("skips a detached HEAD worktree before even building a context", async () => {
    const { deps, pg, calls } = fakeDeps({ branch: null, gitResults: gitFor("/wt") });
    seedServer(pg);

    await runCodexSetup(JSON.stringify({ cwd: "/wt" }), deps);

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(false);
    expect(calls.some(([name]) => name === "context")).toBe(false);
  });

  it("skips quietly when the target is not inside a git worktree", async () => {
    const { deps, pg, calls } = fakeDeps({ gitResults: { "--show-toplevel": new Error("fatal: not a git repository") } });
    seedServer(pg);

    await expect(runCodexSetup(JSON.stringify({ cwd: "/elsewhere" }), deps)).resolves.toBeUndefined();

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(false);
    expect(calls.some(([name]) => name === "context")).toBe(false);
  });

  it("skips quietly when the primary checkout cannot be resolved", async () => {
    const { deps, pg } = fakeDeps({ gitResults: { "--show-toplevel": "/wt\n", "worktree list": new Error("boom") } });
    seedServer(pg);

    await expect(runCodexSetup(JSON.stringify({ cwd: "/wt" }), deps)).resolves.toBeUndefined();

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(false);
  });

  it("skips quietly when no branchkit context resolves (unmanaged repo)", async () => {
    const { deps, pg } = fakeDeps({ gitResults: gitFor("/wt") });
    // oxlint-disable-next-line prefer-promise-reject-errors -- the non-Error rejection exercises the String(error) arm of the note
    deps.buildCliContext = () => Promise.reject("no connection string found — pass --url");
    seedServer(pg);

    await expect(runCodexSetup(JSON.stringify({ cwd: "/wt" }), deps)).resolves.toBeUndefined();

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(false);
  });

  it("leaves the primary checkout alone", async () => {
    const { deps, pg, calls } = fakeDeps({ gitResults: gitFor("/repo", "/repo") });
    seedServer(pg);

    await runCodexSetup(JSON.stringify({ cwd: "/repo" }), deps);

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(false);
    expect(calls.some(([name]) => name === "context")).toBe(false);
  });

  it("notes a warning instead of failing when provisioning errors (never blocks a session)", async () => {
    // Empty server: the snapshot to clone from doesn't exist.
    const wt = await tmpWorktree();
    const { deps, pg } = fakeDeps({ gitResults: gitFor(wt) });
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);

    await expect(runCodexSetup(JSON.stringify({ cwd: wt }), deps)).resolves.toBeUndefined();

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(false);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining("database provisioning failed"));
    stderr.mockRestore();
  });
});

describe("hookSnippet", () => {
  it("embeds the portable shim reference for every tool and rejects unknown tools", () => {
    for (const tool of ["claude", "codex", "cursor", "conductor"]) {
      expect(hookSnippet(tool)).toContain("$HOME/.local/bin/branchkit-desktop");
    }
    expect(hookSnippet("claude")).toContain("WorktreeCreate");
    expect(hookSnippet("codex")).toContain("SessionStart");
    expect(hookSnippet("cursor")).toContain("setup-worktree");
    expect(() => hookSnippet("zed")).toThrow(/unknown tool/);
  });

  it("claude/codex/cursor snippets are byte-identical to the app's merge output (always detects configured)", () => {
    expect(hookSnippet("claude")).toContain(mergeClaude(null).trimEnd());
    expect(hookSnippet("codex")).toContain(mergeCodex(null).trimEnd());
    expect(hookSnippet("cursor")).toContain(mergeCursor(null).trimEnd());
  });
});

describe("non-Error failure paths in the hook wrappers", () => {
  const payload = JSON.stringify({ worktree_request: { isolation_name: "fix-bug", base_path: "/repo" } });

  it("claude-create relays a non-Error provisioning failure as a warning and still delivers the worktree", async () => {
    const { deps } = fakeDeps({ gitResults: { "rev-parse --verify": new Error("no ref") } });
    // oxlint-disable-next-line prefer-promise-reject-errors -- the non-Error rejection IS the case under test
    deps.buildCliContext = () => Promise.reject("weird string failure");
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const { print, lines } = collectPrint();
    try {
      await runClaudeCreate(payload, deps, print);
      expect(lines).toEqual([worktreeDirFor("/repo", "fix-bug")]);
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining("weird string failure"));
    } finally {
      stderr.mockRestore();
    }
  });

  it("claude-remove swallows a non-Error failure as a warning", async () => {
    const { deps } = fakeDeps({ paths: ["/wt"] });
    // oxlint-disable-next-line prefer-promise-reject-errors -- the non-Error rejection IS the case under test
    deps.buildCliContext = () => Promise.reject("boom string");
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      await expect(runClaudeRemove(JSON.stringify({ worktree_path: "/wt" }), deps)).resolves.toBeUndefined();
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining("boom string"));
    } finally {
      stderr.mockRestore();
    }
  });
});

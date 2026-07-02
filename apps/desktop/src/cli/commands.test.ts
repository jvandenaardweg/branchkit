import { describe, expect, it } from "vitest";
import { mergeClaude, mergeCursor } from "../main/integration-config";
import {
  type CommandDeps,
  hookSnippet,
  runClaudeCreate,
  runClaudeRemove,
  runEnsure,
  runList,
  runRemoved,
  worktreeDirFor,
} from "./commands";
import type { CliProjectEntry } from "./config";
import type { CliContext } from "./context";

type Call = [string, ...unknown[]];

function entry(overrides: Partial<CliProjectEntry> = {}): CliProjectEntry {
  return {
    repoDir: "/repo",
    naming: { baseDbName: "app_dev", snapshotDbName: "app_snap", devDbPrefix: "app_wt_", backupInfix: "_bak_" },
    injection: { mode: "file", targetFile: ".env.local", key: "DATABASE_URL" },
    migration: { type: "none" },
    provisioning: { autoDrop: false, autoEnsure: false, notifyOnSuccess: true, shadowDb: false },
    ...overrides,
  };
}

interface FakeOptions {
  branch?: string;
  entry?: CliProjectEntry;
  gitResults?: Record<string, string | Error>;
  /** Meta returned by readDbMeta for non-shadow names (default: cloned-by-us provenance). */
  meta?: Record<string, string>;
  paths?: string[];
  provisionError?: Error;
}

function fakeDeps(options: FakeOptions = {}): { deps: CommandDeps; calls: Call[] } {
  const calls: Call[] = [];
  const cliEntry = options.entry ?? entry();
  const context: CliContext = {
    connectionString: "postgres://u@h/app_dev",
    connectionStringForDb: (db) => `postgres://u@h/${db}`,
    entry: cliEntry,
    mainWorktreeRoot: cliEntry.repoDir,
    ctx: {
      connector: {} as CliContext["ctx"]["connector"],
      tools: { dumpRestore: () => Promise.resolve() },
      naming: cliEntry.naming,
      migrations: {
        guardsPromote: false,
        listAppliedMigrations: () => Promise.resolve(null),
        listOnDiskMigrations: () => Promise.resolve([]),
      },
      onEvent: () => {},
    },
  };
  const deps: CommandDeps = {
    buildCliContext: (startDir, url) => {
      calls.push(["context", startDir, url]);
      return Promise.resolve(context);
    },
    dropWorktreeDb: (_ctx, dbName) => {
      calls.push(["drop", dbName]);
      return Promise.resolve();
    },
    getBranchForPath: () => Promise.resolve(options.branch ?? "feature/foo"),
    git: (args) => {
      const key = args.join(" ");
      calls.push(["git", key]);
      const result = Object.entries(options.gitResults ?? {}).find(([prefix]) => key.includes(prefix))?.[1];
      if (result instanceof Error) {
        return Promise.reject(result);
      }
      return Promise.resolve(result ?? "");
    },
    listWorktreeDbs: () => Promise.resolve(["app_wt_feature_foo", "app_wt_feature_foo_shadow"]),
    markWorktreeRemoved: (_ctx, dbName) => {
      calls.push(["mark", dbName]);
      return Promise.resolve();
    },
    pathExists: (path) => (options.paths ?? []).includes(path),
    provisionWorktreeDb: (_ctx, dbName, req) => {
      calls.push(["provision", dbName, { destructive: req.destructive, shadowDb: req.shadowDb, worktreePath: req.worktreePath }]);
      if (options.provisionError) {
        return Promise.reject(options.provisionError);
      }
      return Promise.resolve({ dbName, connectionString: `postgres://u@h/${dbName}`, wroteFile: `${req.worktreePath}/.env.local` });
    },
    readDbMeta: (_c, name) =>
      Promise.resolve(
        name.endsWith("_shadow")
          ? { shadowOf: "app_wt_feature_foo" }
          : (options.meta ?? { clonedFrom: "app_snap", clonedAt: "2026-01-01T00:00:00.000Z" })
      ),
  };
  return { deps, calls };
}

function collectPrint(): { print: (line: string) => void; lines: string[] } {
  const lines: string[] = [];
  return { print: (line) => lines.push(line), lines };
}

describe("runEnsure", () => {
  it("provisions non-destructively with the entry's injection and shadow policy", async () => {
    const { deps, calls } = fakeDeps({
      entry: entry({ provisioning: { autoDrop: false, autoEnsure: false, notifyOnSuccess: true, shadowDb: true } }),
    });
    const { print, lines } = collectPrint();

    await runEnsure({ worktree: "/wt", json: false }, deps, print);

    expect(calls).toContainEqual(["provision", "app_wt_feature_foo", { destructive: false, shadowDb: true, worktreePath: "/wt" }]);
    expect(lines).toEqual(["database: app_wt_feature_foo", "env: /wt/.env.local"]);
  });

  it("emits a single JSON object with --json", async () => {
    const { deps } = fakeDeps();
    const { print, lines } = collectPrint();

    await runEnsure({ worktree: "/wt", json: true }, deps, print);

    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({ dbName: "app_wt_feature_foo" });
  });

  it("refuses a detached HEAD worktree", async () => {
    const { deps } = fakeDeps({ branch: "HEAD" });
    await expect(runEnsure({ worktree: "/wt", json: false }, deps, () => {})).rejects.toThrow(/detached HEAD/);
  });
});

describe("runRemoved", () => {
  it("marks (default policy) when the worktree still exists", async () => {
    const { deps, calls } = fakeDeps({ paths: ["/wt"] });
    await runRemoved({ worktree: "/wt" }, deps);
    expect(calls).toContainEqual(["mark", "app_wt_feature_foo"]);
    expect(calls.some(([name]) => name === "drop")).toBe(false);
  });

  it("drops when the project opted into autoDrop", async () => {
    const { deps, calls } = fakeDeps({
      paths: ["/wt"],
      entry: entry({ provisioning: { autoDrop: true, autoEnsure: false, notifyOnSuccess: true, shadowDb: false } }),
    });
    await runRemoved({ worktree: "/wt" }, deps);
    expect(calls).toContainEqual(["drop", "app_wt_feature_foo"]);
  });

  it("marks instead of dropping when the database is pinned (checked first, no error round-trip)", async () => {
    const { deps, calls } = fakeDeps({
      paths: ["/wt"],
      entry: entry({ provisioning: { autoDrop: true, autoEnsure: false, notifyOnSuccess: true, shadowDb: false } }),
      meta: { clonedAt: "x", protectedAt: "2026-01-01T00:00:00.000Z" },
    });
    await runRemoved({ worktree: "/wt" }, deps);
    expect(calls).toContainEqual(["mark", "app_wt_feature_foo"]);
    expect(calls.some(([name]) => name === "drop")).toBe(false);
  });

  it("marks instead of dropping a database pg-worktrees did not clone (no provenance)", async () => {
    const { deps, calls } = fakeDeps({
      paths: ["/wt"],
      entry: entry({ provisioning: { autoDrop: true, autoEnsure: false, notifyOnSuccess: true, shadowDb: false } }),
      meta: {},
    });
    await runRemoved({ worktree: "/wt" }, deps);
    expect(calls).toContainEqual(["mark", "app_wt_feature_foo"]);
    expect(calls.some(([name]) => name === "drop")).toBe(false);
  });

  it("leaves a slug-collision database entirely alone while a surviving branch claims it", async () => {
    // Removed worktree /wt is on feature/foo; surviving /wt2 is on feature-foo — same slug.
    const { deps, calls } = fakeDeps({
      paths: ["/wt"],
      entry: entry({ provisioning: { autoDrop: true, autoEnsure: false, notifyOnSuccess: true, shadowDb: false } }),
      gitResults: {
        "worktree list --porcelain":
          "worktree /repo\nbranch refs/heads/main\n\nworktree /wt\nbranch refs/heads/feature/foo\n\nworktree /wt2\nbranch refs/heads/feature-foo\n\n",
      },
    });
    await runRemoved({ worktree: "/wt" }, deps);
    expect(calls.some(([name]) => name === "drop" || name === "mark")).toBe(false);
  });

  it("resolves the branch from git worktree records when the directory is gone", async () => {
    const { deps, calls } = fakeDeps({
      paths: [],
      gitResults: {
        "worktree list --porcelain": "worktree /repo\nbranch refs/heads/main\n\nworktree /wt\nbranch refs/heads/feature/foo\n\n",
      },
    });
    await runRemoved({ worktree: "/wt", repo: "/repo" }, deps);
    expect(calls).toContainEqual(["mark", "app_wt_feature_foo"]);
  });

  it("is a graceful no-op when the directory is gone and no repo was given", async () => {
    const { deps, calls } = fakeDeps({ paths: [] });
    await runRemoved({ worktree: "/wt" }, deps);
    expect(calls).toEqual([]);
  });
});

describe("runList", () => {
  it("annotates shadows from provenance", async () => {
    const { deps } = fakeDeps();
    const { print, lines } = collectPrint();
    await runList({ json: false, repo: "/repo" }, deps, print);
    expect(lines).toEqual(["app_wt_feature_foo", "app_wt_feature_foo_shadow  (shadow of app_wt_feature_foo)"]);
  });
});

describe("runClaudeCreate", () => {
  const payload = JSON.stringify({ worktree_request: { isolation_name: "fix-bug", base_path: "/repo" } });

  it("creates the worktree (new branch), provisions, and echoes ONLY the path on stdout", async () => {
    const { deps, calls } = fakeDeps({ gitResults: { "rev-parse --verify": new Error("no such ref") } });
    const { print, lines } = collectPrint();

    await runClaudeCreate(payload, deps, print);

    const dir = worktreeDirFor("/repo", "fix-bug");
    expect(calls).toContainEqual(["git", `-C /repo worktree add -b fix-bug ${dir}`]);
    expect(calls.some(([name]) => name === "provision")).toBe(true);
    expect(lines).toEqual([dir]);
  });

  it("reuses an existing branch without -b", async () => {
    const { deps, calls } = fakeDeps({ gitResults: { "rev-parse --verify": "abc123\n" } });
    await runClaudeCreate(payload, deps, () => {});
    const dir = worktreeDirFor("/repo", "fix-bug");
    expect(calls).toContainEqual(["git", `-C /repo worktree add ${dir} fix-bug`]);
  });

  it("still delivers the worktree when provisioning fails (non-fatal)", async () => {
    const { deps } = fakeDeps({
      gitResults: { "rev-parse --verify": new Error("no such ref") },
      provisionError: new Error("postgres is down"),
    });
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
    const payload = JSON.stringify({ worktree_request: { isolation_name: "..", base_path: "/repo" } });
    await expect(runClaudeCreate(payload, deps, () => {})).rejects.toThrow(/invalid isolation name/);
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
    const { deps, calls } = fakeDeps({ paths: ["/wt"] });
    await runClaudeRemove(JSON.stringify({ worktree_path: "/wt" }), deps);
    expect(calls).toContainEqual(["mark", "app_wt_feature_foo"]);
  });
});

describe("hookSnippet", () => {
  it("embeds the portable shim reference for every tool and rejects unknown tools", () => {
    for (const tool of ["claude", "cursor", "conductor"]) {
      expect(hookSnippet(tool)).toContain("$HOME/.local/bin/pg-worktrees");
    }
    expect(hookSnippet("claude")).toContain("WorktreeCreate");
    expect(hookSnippet("cursor")).toContain("setup-worktree");
    expect(() => hookSnippet("zed")).toThrow(/unknown tool/);
  });

  it("claude/cursor snippets are byte-identical to the app's merge output (always detects configured)", () => {
    expect(hookSnippet("claude")).toContain(mergeClaude(null).trimEnd());
    expect(hookSnippet("cursor")).toContain(mergeCursor(null).trimEnd());
  });
});

import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { PgConnector } from "@branchkit/core/pg-ports";
import { mergeClaude, mergeCodex, mergeCursor } from "@branchkit/node/integration-config";
import { describe, expect, it, vi } from "vitest";

import {
  DEFAULT_DEPS,
  hookSnippet,
  runClaudeCreate,
  runClaudeRemove,
  runCodexSetup,
  runCreate,
  runDrop,
  runEnsure,
  runList,
  readStream,
  runPromote,
  runRemoved,
  runStatus,
  worktreeDirFor,
} from "./commands";
import type { CliContext } from "./context";
import { collectPrint, entry, fakeDeps, seedServer, seedWorktreeDb } from "./testing";

async function tmpWorktree(): Promise<string> {
  return mkdtemp(join(tmpdir(), "branchkit-cli-cmd-"));
}

describe("runEnsure", () => {
  it("clones from the snapshot and writes the env file into the worktree", async () => {
    const { deps, pg } = fakeDeps();
    seedServer(pg);
    const wt = await tmpWorktree();
    const { print, lines } = collectPrint();

    await runEnsure({ worktree: wt, json: false }, deps, print);

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
    expect(pg.comments.get("app_wt_feature_foo")).toMatchObject({ clonedFrom: "app_snap" });
    expect(await readFile(join(wt, ".env.local"), "utf8")).toContain("DATABASE_URL=postgres://u@h/app_wt_feature_foo");
    expect(lines).toEqual(["database: app_wt_feature_foo", `env: ${join(wt, ".env.local")}`]);
  });

  it("provisions the shadow DB when the project opted in", async () => {
    const { deps, pg } = fakeDeps({
      entry: entry({ provisioning: { autoDrop: false, autoEnsure: false, notifyOnSuccess: true, shadowDb: true } }),
    });
    seedServer(pg);
    const wt = await tmpWorktree();

    await runEnsure({ worktree: wt, json: false }, deps, () => {});

    expect(pg.dbs.has("app_wt_feature_foo_shadow")).toBe(true);
    expect(await readFile(join(wt, ".env.local"), "utf8")).toContain("SHADOW_DATABASE_URL=");
  });

  it("emits a single JSON object with --json", async () => {
    const { deps, pg } = fakeDeps();
    seedServer(pg);
    const wt = await tmpWorktree();
    const { print, lines } = collectPrint();

    await runEnsure({ worktree: wt, json: true }, deps, print);

    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({ dbName: "app_wt_feature_foo" });
  });

  it("refuses a detached HEAD worktree", async () => {
    const { deps } = fakeDeps({ branch: "HEAD" });
    await expect(runEnsure({ worktree: "/wt", json: false }, deps, () => {})).rejects.toThrow(/detached HEAD/);
  });

  it("resolves the branch from the single porcelain listing (no per-target lookup)", async () => {
    const wt = await tmpWorktree();
    // The porcelain names a DIFFERENT branch than the fake branch resolver —
    // the listing must win, proving no second git process resolved the branch.
    const { deps, pg } = fakeDeps({
      branch: "wrong-branch",
      gitResults: {
        "worktree list --porcelain": `worktree /repo\nbranch refs/heads/main\n\nworktree ${wt}\nbranch refs/heads/from-porcelain\n\n`,
      },
    });
    seedServer(pg);

    await runEnsure({ worktree: wt, json: false }, deps, () => {});

    expect(pg.dbs.has("app_wt_from_porcelain")).toBe(true);
  });

  it("refuses a worktree the porcelain lists as detached", async () => {
    const wt = await tmpWorktree();
    const { deps } = fakeDeps({
      gitResults: { "worktree list --porcelain": `worktree /repo\nbranch refs/heads/main\n\nworktree ${wt}\nHEAD abc\n\n` },
    });
    await expect(runEnsure({ worktree: wt, json: false }, deps, () => {})).rejects.toThrow(/detached HEAD/);
  });

  it("prints only the database name when injection is display-only (no env file written)", async () => {
    const { deps, pg } = fakeDeps({ entry: entry({ injection: { mode: "display" } }) });
    seedServer(pg);
    const wt = await tmpWorktree();
    const { print, lines } = collectPrint();

    await runEnsure({ worktree: wt, json: false }, deps, print);

    expect(lines).toEqual(["database: app_wt_feature_foo"]);
  });
});

describe("runRemoved", () => {
  it("marks (default policy) and keeps the database", async () => {
    const { deps, pg } = fakeDeps({ paths: ["/wt"] });
    seedWorktreeDb(pg);

    await runRemoved({ worktree: "/wt" }, deps);

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
    expect(pg.comments.get("app_wt_feature_foo")).toMatchObject({ clonedFrom: "app_snap" });
    expect(pg.comments.get("app_wt_feature_foo")?.worktreeRemovedAt).toBeTruthy();
  });

  it("drops (with its shadow) when the project opted into autoDrop", async () => {
    const { deps, pg } = fakeDeps({
      paths: ["/wt"],
      entry: entry({ provisioning: { autoDrop: true, autoEnsure: false, notifyOnSuccess: true, shadowDb: true } }),
    });
    seedWorktreeDb(pg);
    pg.dbs.add("app_wt_feature_foo_shadow");
    pg.comments.set("app_wt_feature_foo_shadow", { shadowOf: "app_wt_feature_foo" });

    await runRemoved({ worktree: "/wt" }, deps);

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(false);
    expect(pg.dbs.has("app_wt_feature_foo_shadow")).toBe(false);
  });

  it("marks instead of dropping when the database is pinned", async () => {
    const { deps, pg } = fakeDeps({
      paths: ["/wt"],
      entry: entry({ provisioning: { autoDrop: true, autoEnsure: false, notifyOnSuccess: true, shadowDb: false } }),
    });
    pg.dbs.add("app_wt_feature_foo");
    pg.comments.set("app_wt_feature_foo", { clonedAt: "x", protectedAt: "2026-01-01T00:00:00.000Z" });

    await runRemoved({ worktree: "/wt" }, deps);

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
    expect(pg.comments.get("app_wt_feature_foo")?.worktreeRemovedAt).toBeTruthy();
  });

  it("marks instead of dropping a database branchkit did not clone (no provenance)", async () => {
    const { deps, pg } = fakeDeps({
      paths: ["/wt"],
      entry: entry({ provisioning: { autoDrop: true, autoEnsure: false, notifyOnSuccess: true, shadowDb: false } }),
    });
    pg.dbs.add("app_wt_feature_foo"); // user-made: no comment

    await runRemoved({ worktree: "/wt" }, deps);

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
    expect(pg.comments.get("app_wt_feature_foo")?.worktreeRemovedAt).toBeTruthy();
  });

  it("leaves a slug-collision database entirely alone while a surviving branch claims it", async () => {
    // Removed worktree /wt is on feature/foo; surviving /wt2 is on feature-foo — same slug.
    const { deps, pg } = fakeDeps({
      paths: ["/wt"],
      entry: entry({ provisioning: { autoDrop: true, autoEnsure: false, notifyOnSuccess: true, shadowDb: false } }),
      gitResults: {
        "worktree list --porcelain":
          "worktree /repo\nbranch refs/heads/main\n\nworktree /wt\nbranch refs/heads/feature/foo\n\nworktree /wt2\nbranch refs/heads/feature-foo\n\n",
      },
    });
    seedWorktreeDb(pg);

    await runRemoved({ worktree: "/wt" }, deps);

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
    expect(pg.comments.get("app_wt_feature_foo")?.worktreeRemovedAt).toBeUndefined();
  });

  it("resolves the branch from git worktree records when the directory is gone", async () => {
    const { deps, pg } = fakeDeps({
      paths: [],
      gitResults: {
        "worktree list --porcelain": "worktree /repo\nbranch refs/heads/main\n\nworktree /wt\nbranch refs/heads/feature/foo\n\n",
      },
    });
    seedWorktreeDb(pg);

    await runRemoved({ worktree: "/wt", repo: "/repo" }, deps);

    expect(pg.comments.get("app_wt_feature_foo")?.worktreeRemovedAt).toBeTruthy();
  });

  it("is a graceful no-op when the directory is gone and no repo was given", async () => {
    const { deps, calls } = fakeDeps({ paths: [] });
    await runRemoved({ worktree: "/wt" }, deps);
    expect(calls).toEqual([]);
  });

  it("leaves cleanup to the orphan sweep when the branch cannot be resolved from records", async () => {
    // Directory gone, --repo given, but no worktree record matches /wt → branch is null.
    const { deps, pg } = fakeDeps({
      paths: [],
      gitResults: { "worktree list --porcelain": "worktree /repo\nbranch refs/heads/main\n\n" },
    });
    seedWorktreeDb(pg);

    await runRemoved({ worktree: "/wt", repo: "/repo" }, deps);

    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
    expect(pg.comments.get("app_wt_feature_foo")?.worktreeRemovedAt).toBeUndefined();
  });
});

describe("runList", () => {
  it("lists this project's databases with provenance tags", async () => {
    const { deps, pg } = fakeDeps();
    seedWorktreeDb(pg, "app_wt_feature_foo");
    pg.dbs.add("app_wt_feature_foo_shadow");
    pg.comments.set("app_wt_feature_foo_shadow", { shadowOf: "app_wt_feature_foo" });
    pg.dbs.add("unrelated_db");
    const { print, lines } = collectPrint();

    await runList({ json: false, repo: "/repo" }, deps, print);

    expect(lines).toEqual(["app_wt_feature_foo", "app_wt_feature_foo_shadow  (shadow of app_wt_feature_foo)"]);
  });

  it("emits a single JSON array of name+meta rows with --json", async () => {
    const { deps, pg } = fakeDeps();
    seedWorktreeDb(pg, "app_wt_feature_foo");
    const { print, lines } = collectPrint();

    await runList({ json: true, repo: "/repo" }, deps, print);

    expect(lines).toHaveLength(1);
    const rows = JSON.parse(lines[0]) as Array<{ meta: { clonedFrom?: string }; name: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: "app_wt_feature_foo", meta: { clonedFrom: "app_snap" } });
  });

  it("resolves the start dir from --worktree and tags protected / worktree-removed databases", async () => {
    const { deps, pg, calls } = fakeDeps();
    pg.dbs.add("app_wt_pinned");
    pg.comments.set("app_wt_pinned", { clonedFrom: "app_snap", clonedAt: "x", protectedAt: "2026-01-01T00:00:00.000Z" });
    pg.dbs.add("app_wt_gone");
    pg.comments.set("app_wt_gone", { clonedFrom: "app_snap", clonedAt: "x", worktreeRemovedAt: "2026-01-01T00:00:00.000Z" });
    const { print, lines } = collectPrint();

    await runList({ json: false, worktree: "/repo/wt" }, deps, print);

    expect(calls).toContainEqual(["context", resolve("/repo/wt"), undefined]);
    expect(lines).toContain("app_wt_pinned  (protected)");
    expect(lines).toContain("app_wt_gone  (worktree removed)");
  });

  it("falls back to the current working directory when neither repo nor worktree is given", async () => {
    const { deps, pg, calls } = fakeDeps();
    seedWorktreeDb(pg, "app_wt_feature_foo");

    await runList({ json: false }, deps, () => {});

    expect(calls).toContainEqual(["context", resolve(process.cwd()), undefined]);
  });
});

describe("status --data / promote data line", () => {
  /**
   * Answers core's data-diff SQL over a fixed two-database fixture, falling back
   * to the FakePg for catalog SQL: `settings` identical, `users` differing with
   * no usable PK (counts-only), `orders` differing by one changed row (PK
   * row-hashes), `events` only in the worktree, `legacy` only in base.
   */
  function withDataDiffTables(context: CliContext): CliContext {
    const inner = context.ctx.connector;
    const FP: Record<string, Record<string, { fp: string; n: string }>> = {
      app_dev: {
        legacy: { n: "3", fp: "0" },
        old_stats: { n: "1", fp: "0" },
        orders: { n: "1", fp: "x" },
        settings: { n: "2", fp: "s" },
        users: { n: "3", fp: "a" },
      },
      app_wt_feature_foo: {
        audit_log: { n: "2", fp: "0" },
        events: { n: "1", fp: "0" },
        orders: { n: "1", fp: "y" },
        settings: { n: "2", fp: "s" },
        users: { n: "4", fp: "b" },
      },
    };
    const ROW_HASHES: Record<string, Array<{ h: string; k0: string }>> = {
      app_dev: [{ k0: "1", h: "hash-base" }],
      app_wt_feature_foo: [{ k0: "1", h: "hash-worktree" }],
    };
    const schemaOf = (table: string): string => (table === "audit_log" ? "audit" : "public");
    const tableIn = (sql: string, values?: unknown[]): string =>
      sql.match(/"\w+"\."(\w+)"/)?.[1] ?? String(values?.[0] ?? "").match(/"\w+"\."(\w+)"/)?.[1] ?? "";
    const connector: PgConnector = {
      withClient: (database, fn) =>
        fn({
          query: async <R extends Record<string, unknown>>(text: string, values?: unknown[]) => {
            const answer = (rows: unknown[]): { rows: R[] } => ({ rows: rows as R[] });
            if (text.startsWith("SET ")) {
              return answer([]);
            }
            // Batched metadata (all tables per side): PK key-columns or columns.
            if (text.includes("relname AS tbl")) {
              const tables = Object.keys(FP[database] ?? {});
              const pkQuery = text.includes("indisprimary");
              return answer(
                tables.flatMap((table) => {
                  if (pkQuery) {
                    return table === "users" ? [] : [{ name: "id", schema: schemaOf(table), tbl: table }];
                  }
                  return [
                    { name: "id", schema: schemaOf(table), tbl: table },
                    { name: "email", schema: schemaOf(table), tbl: table },
                  ];
                })
              );
            }
            if (text.includes("nspname AS schema")) {
              return answer(Object.keys(FP[database] ?? {}).map((name) => ({ schema: schemaOf(name), name })));
            }
            if (text.startsWith("SELECT count(")) {
              return answer([FP[database]?.[tableIn(text)] ?? { n: "0", fp: "0" }]);
            }
            if (text.includes("md5(")) {
              return answer(ROW_HASHES[database] ?? []);
            }
            return inner.withClient(database, (client) => client.query<R>(text, values));
          },
        }),
    };
    return { ...context, ctx: { ...context.ctx, connector } };
  }

  async function dataDeps(options: Parameters<typeof fakeDeps>[0] = {}) {
    const { deps, pg, calls } = fakeDeps(options);
    seedServer(pg);
    seedWorktreeDb(pg);
    const context = withDataDiffTables(await deps.buildCliContext("/seed"));
    deps.buildCliContext = () => Promise.resolve(context);
    return { calls, deps, pg };
  }

  /** Temporarily fake a TTY stdin (promoteDataDiffLine only scans when a human reads the prompt). */
  async function onTty(body: () => Promise<void>): Promise<void> {
    const desc = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    try {
      await body();
    } finally {
      if (desc) {
        Object.defineProperty(process.stdin, "isTTY", desc);
      } else {
        Reflect.deleteProperty(process.stdin, "isTTY");
      }
    }
  }

  it("status --data emits the diff summary in the JSON payload", async () => {
    const { deps } = await dataDeps();
    const { print, lines } = collectPrint();

    await runStatus({ worktree: "/wt", json: true, data: true }, deps, print);

    const payload = JSON.parse(lines[0]);
    expect(payload.dataDiff.tables.map((t: { ref: { table: string }; status: string }) => [t.ref.table, t.status])).toEqual([
      ["audit_log", "new"],
      ["events", "new"],
      ["legacy", "dropped"],
      ["old_stats", "dropped"],
      ["orders", "differs"],
      ["users", "differs"],
      ["settings", "identical"],
    ]);
  });

  it("status --data prints per-table lines, skipping identical tables", async () => {
    const { deps } = await dataDeps();
    const { print, lines } = collectPrint();

    await runStatus({ worktree: "/wt", json: false, data: true }, deps, print);

    const text = lines.join("\n");
    expect(text).toContain("events: new table, 1 row");
    expect(text).toContain("audit.audit_log: new table, 2 rows");
    expect(text).toContain("legacy: only in base, 3 rows (lost on promote)");
    expect(text).toContain("old_stats: only in base, 1 row (lost on promote)");
    expect(text).toContain("orders: +0 ~1 -0");
    expect(text).toContain("users: counts only: 3 -> 4 rows");
    expect(text).not.toContain("settings:");
  });

  it("status --data degrades to an error note when the comparison fails", async () => {
    // Plain FakePg: the engine's first session GUC is unhandled SQL and throws.
    const { deps, pg } = fakeDeps();
    seedServer(pg);
    seedWorktreeDb(pg);
    const { print, lines } = collectPrint();

    await runStatus({ worktree: "/wt", json: false, data: true }, deps, print);
    expect(lines.join("\n")).toContain("data:      comparison failed — fake: unhandled SQL");

    const { print: printJson, lines: jsonLines } = collectPrint();
    await runStatus({ worktree: "/wt", json: true, data: true }, deps, printJson);
    expect(JSON.parse(jsonLines[0]).dataDiffError).toContain("unhandled SQL");
  });

  it("appends the advisory data line to promote's confirmation on a TTY", async () => {
    const { calls, deps } = await dataDeps({ confirmAnswer: false });

    await onTty(() => runPromote({ worktree: "/wt", json: false, yes: false }, deps, () => {}));

    expect(calls).toContainEqual(["confirm", expect.stringContaining("Data:"), false]);
  });

  it("omits the data line when the diff fails — it never gates a promote", async () => {
    const { deps, pg, calls } = fakeDeps({ confirmAnswer: false });
    seedServer(pg);
    seedWorktreeDb(pg);

    await onTty(() => runPromote({ worktree: "/wt", json: false, yes: false }, deps, () => {}));

    const [, prompt] = calls.find(([name]) => name === "confirm") ?? [];
    expect(prompt).toContain("This OVERWRITES");
    expect(prompt).not.toContain("Data:");
  });
});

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
    const { deps, pg, calls } = fakeDeps({ branch: "HEAD", gitResults: gitFor("/wt") });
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

describe("DEFAULT_DEPS", () => {
  it("git shells out to the real git binary and returns its stdout", async () => {
    // `git --version` reads no repo, network, or filesystem state — it just exercises
    // the default execFile-backed runner that tests otherwise stub out.
    expect(await DEFAULT_DEPS.git(["--version"])).toMatch(/git version/);
  });
});

describe("hookSnippet", () => {
  it("embeds the portable shim reference for every tool and rejects unknown tools", () => {
    for (const tool of ["claude", "codex", "cursor", "conductor"]) {
      expect(hookSnippet(tool)).toContain("$HOME/.local/bin/branchkit");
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

describe("runCreate", () => {
  it("confirms, then drops and re-clones from the snapshot (destroying branch-local data)", async () => {
    const { deps, pg, calls } = fakeDeps();
    seedServer(pg);
    pg.dbs.add("app_wt_feature_foo");
    pg.applied.set("app_wt_feature_foo", ["local_only_data"]);
    const wt = await tmpWorktree();
    const { print, lines } = collectPrint();

    await runCreate({ json: false, worktree: wt, yes: false }, deps, print);

    expect(calls).toContainEqual(["confirm", expect.stringContaining('DROPS "app_wt_feature_foo"'), false]);
    expect(pg.applied.get("app_wt_feature_foo")).toEqual([]); // re-cloned from empty snapshot
    expect(pg.comments.get("app_wt_feature_foo")).toMatchObject({ clonedFrom: "app_snap" });
    expect(lines[0]).toBe("database: app_wt_feature_foo");
  });

  it("aborts without touching the database when the confirmation is declined", async () => {
    const { deps, pg } = fakeDeps({ confirmAnswer: false });
    seedServer(pg);
    pg.dbs.add("app_wt_feature_foo");
    pg.applied.set("app_wt_feature_foo", ["precious"]);
    const { print, lines } = collectPrint();

    await runCreate({ json: false, worktree: "/wt", yes: false }, deps, print);

    expect(lines).toEqual(["aborted."]);
    expect(pg.applied.get("app_wt_feature_foo")).toEqual(["precious"]);
  });

  it("uses the branch positional override instead of the checked-out branch", async () => {
    const { deps, pg } = fakeDeps();
    seedServer(pg);
    const wt = await tmpWorktree();

    await runCreate({ branch: "other/branch", json: false, worktree: wt, yes: true }, deps, () => {});

    expect(pg.dbs.has("app_wt_other_branch")).toBe(true);
  });

  it("refuses a pinned database (core guard) even with --yes", async () => {
    const { deps, pg } = fakeDeps();
    seedServer(pg);
    pg.dbs.add("app_wt_feature_foo");
    pg.comments.set("app_wt_feature_foo", { protectedAt: "2026-01-01T00:00:00.000Z" });

    await expect(runCreate({ json: false, worktree: "/wt", yes: true }, deps, () => {})).rejects.toThrow(/refusing to operate/);
    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
  });
});

describe("runDrop", () => {
  it("confirms, drops the database and its provenance-confirmed shadow", async () => {
    const { deps, pg, calls } = fakeDeps();
    seedWorktreeDb(pg);
    pg.dbs.add("app_wt_feature_foo_shadow");
    pg.comments.set("app_wt_feature_foo_shadow", { shadowOf: "app_wt_feature_foo" });
    const { print, lines } = collectPrint();

    await runDrop({ json: false, worktree: "/wt", yes: false }, deps, print);

    expect(calls).toContainEqual(["confirm", expect.stringContaining('DROPS database "app_wt_feature_foo"'), false]);
    expect(pg.dbs.has("app_wt_feature_foo")).toBe(false);
    expect(pg.dbs.has("app_wt_feature_foo_shadow")).toBe(false);
    expect(lines).toEqual(["dropped app_wt_feature_foo (if it existed)"]);
  });

  it("aborts on decline and emits JSON with --json", async () => {
    const declined = fakeDeps({ confirmAnswer: false });
    seedWorktreeDb(declined.pg);
    const aborted = collectPrint();
    await runDrop({ json: false, worktree: "/wt", yes: false }, declined.deps, aborted.print);
    expect(aborted.lines).toEqual(["aborted."]);
    expect(declined.pg.dbs.has("app_wt_feature_foo")).toBe(true);

    const accepted = fakeDeps();
    seedWorktreeDb(accepted.pg);
    const json = collectPrint();
    await runDrop({ json: true, worktree: "/wt", yes: true }, accepted.deps, json.print);
    expect(JSON.parse(json.lines[0])).toEqual({ dropped: "app_wt_feature_foo" });
  });

  it("refuses a pinned database (core guard)", async () => {
    const { deps, pg } = fakeDeps();
    pg.dbs.add("app_wt_feature_foo");
    pg.comments.set("app_wt_feature_foo", { protectedAt: "2026-01-01T00:00:00.000Z" });
    await expect(runDrop({ json: false, worktree: "/wt", yes: true }, deps, () => {})).rejects.toThrow(/refusing to operate/);
  });
});

describe("runPromote", () => {
  it("refuses up front (exit-2 refusal) when the bundled pg tools are absent", async () => {
    const { deps, calls } = fakeDeps({ pgTools: false });
    await expect(runPromote({ json: false, worktree: "/wt", yes: true }, deps, () => {})).rejects.toThrow(/bundled Postgres tools/);
    expect(calls).toEqual([]); // fails before any context/confirm work
  });

  it("confirms, then promotes via dump/restore with base preserved as a backup", async () => {
    const { deps, pg, calls } = fakeDeps();
    seedServer(pg);
    seedWorktreeDb(pg);
    pg.applied.set("app_dev", []);
    pg.applied.set("app_wt_feature_foo", ["m1"]);
    const { print, lines } = collectPrint();

    await runPromote({ json: false, worktree: "/wt", yes: false }, deps, print);

    expect(calls).toContainEqual(["confirm", expect.stringContaining("OVERWRITES app_dev and app_snap"), false]);
    // Source's history reached base via dump/restore; the source survives.
    expect(pg.dumps).toContainEqual({ from: "app_wt_feature_foo", to: "app_dev" });
    expect(pg.applied.get("app_dev")).toEqual(["m1"]);
    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
    // Base was preserved as a timestamped backup first.
    expect([...pg.dbs].some((name) => /^app_dev_bak_\d{14}$/.test(name))).toBe(true);
    expect(lines).toEqual(["promoted app_wt_feature_foo into app_dev"]);
  });

  it("aborts on decline; emits JSON on success with --json", async () => {
    const declined = fakeDeps({ confirmAnswer: false });
    seedServer(declined.pg);
    seedWorktreeDb(declined.pg);
    const aborted = collectPrint();
    await runPromote({ json: false, worktree: "/wt", yes: false }, declined.deps, aborted.print);
    expect(aborted.lines).toEqual(["aborted."]);
    expect(declined.pg.dumps).toEqual([]);

    const accepted = fakeDeps();
    seedServer(accepted.pg);
    seedWorktreeDb(accepted.pg);
    const json = collectPrint();
    await runPromote({ json: true, worktree: "/wt", yes: true }, accepted.deps, json.print);
    expect(JSON.parse(json.lines[0])).toEqual({ promoted: "app_wt_feature_foo" });
  });
});

/** Minimal guarded adapter: applied comes from FakePg-style maps, on-disk from a record. */
function guardedAdapter(onDisk: Record<string, string[]>, appliedByDb: Record<string, string[] | null>) {
  const journalDirsByDb: Record<string, readonly string[] | undefined> = {};
  return {
    guardsPromote: true,
    migrateCommand: null,
    migrationsRelativePath: null,
    journalDirsByDb,
    listAppliedMigrations: (_c: PgConnector, db: string, journalDirs?: readonly string[]) => {
      journalDirsByDb[db] = journalDirs;
      return Promise.resolve(db in appliedByDb ? appliedByDb[db] : null);
    },
    listMigrationsOnRef: () => Promise.resolve([]),
    listOnDiskMigrations: (dir: string) => Promise.resolve(onDisk[dir] ?? []),
    migrationsDir: () => null,
    readMigrationSql: () => Promise.resolve(null),
  };
}

describe("runStatus", () => {
  it("reports the same behind/promotable verdict the app derives, with the offending migrations listed", async () => {
    const adapter = guardedAdapter({ "/repo": ["m1", "m2"], "/wt": ["m1"] }, { app_wt_feature_foo: ["m1"] });
    const { deps, pg } = fakeDeps({ adapter });
    seedWorktreeDb(pg);
    const { print, lines } = collectPrint();

    await runStatus({ json: false, worktree: "/wt" }, deps, print);

    const text = lines.join("\n");
    expect(text).toContain("branch:    feature/foo");
    expect(text).toContain("database:  app_wt_feature_foo");
    expect(text).toContain("cloned:    2026-01-01T00:00:00.000Z (from app_snap)");
    expect(text).toContain("migrations: behind");
    expect(text).toContain("behind (on main, missing here):");
    expect(text).toContain("    m2");
    // journalDirs propagation: [worktree, cli.mainWorktreeRoot].
    expect(adapter.journalDirsByDb.app_wt_feature_foo).toEqual(["/wt", "/repo"]);
  });

  it("emits the full assessment as JSON with --json", async () => {
    const adapter = guardedAdapter({ "/repo": ["m1"], "/wt": ["m1"] }, { app_wt_feature_foo: ["m1"] });
    const { deps, pg } = fakeDeps({ adapter });
    seedWorktreeDb(pg);
    const { print, lines } = collectPrint();

    await runStatus({ json: true, worktree: "/wt" }, deps, print);

    expect(JSON.parse(lines[0])).toMatchObject({
      branch: "feature/foo",
      dbName: "app_wt_feature_foo",
      exists: true,
      guarded: true,
      migrations: { promotable: true, state: "in_sync" },
    });
  });

  it("marks a safe-to-promote worktree and surfaces pin + promote provenance", async () => {
    const adapter = guardedAdapter({ "/repo": ["m1"], "/wt": ["m1"] }, { app_wt_feature_foo: ["m1"] });
    const { deps, pg } = fakeDeps({ adapter });
    seedWorktreeDb(pg);
    pg.comments.set("app_wt_feature_foo", {
      clonedAt: "x",
      lastPromotedAt: "2026-02-01T00:00:00.000Z",
      protectedAt: "2026-01-05T00:00:00.000Z",
    });
    const { print, lines } = collectPrint();

    await runStatus({ json: false, worktree: "/wt" }, deps, print);

    const text = lines.join("\n");
    expect(text).toContain("migrations: in_sync — safe to promote");
    expect(text).toContain("protected: yes");
    expect(text).toContain("promoted:  2026-02-01T00:00:00.000Z");
  });

  it("points at ensure when the database does not exist, and reports unverified without an adapter", async () => {
    const { deps } = fakeDeps(); // NoneAdapter, empty server
    const { print, lines } = collectPrint();

    await runStatus({ json: false, worktree: "/wt" }, deps, print);

    const text = lines.join("\n");
    expect(text).toContain("does not exist — run `branchkit ensure`");
    expect(text).toContain("migrations: unverified (no migration adapter configured)");
  });
});

describe("DEFAULT_DEPS process boundaries", () => {
  it("pgToolsAvailable probes the bundled root and confirm honors --yes without prompting", async () => {
    expect(typeof DEFAULT_DEPS.pgToolsAvailable()).toBe("boolean");
    await expect(DEFAULT_DEPS.confirm("prompt", true)).resolves.toBe(true);
  });

  it("readStdin concatenates a stream (via readStream)", async () => {
    async function* chunks() {
      yield "hello ";
      yield Buffer.from("world");
    }
    await expect(readStream(chunks())).resolves.toBe("hello world");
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

describe("worktree default resolution", () => {
  it("defaults the target worktree to the current directory", async () => {
    const { deps, calls } = fakeDeps();
    await runStatus({ json: true }, deps, () => {});
    expect(calls).toContainEqual(["context", resolve(process.cwd()), undefined]);
  });
});

describe("fake deps defaults", () => {
  it("yield empty stdin and no existing paths when unconfigured", async () => {
    const { deps } = fakeDeps();
    await expect(deps.readStdin()).resolves.toBe("");
    expect(deps.pathExists("/nope")).toBe(false);
  });
});

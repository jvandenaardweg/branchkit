import { mkdir, mkdtemp, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PORTABLE_SHIM } from "@branchkit/node/integration-templates";
import { describe, expect, it, vi } from "vitest";

// integrations.ts reaches electron through cli-install (bundled CLI path lookup);
// stub just enough for a dev-build shape ("unavailable" CLI is fine here).
vi.mock("electron", () => ({
  app: { isPackaged: false, getAppPath: () => "/nonexistent" },
}));

const { applyIntegration, assertIntegrationTool, getIntegrationsStatus, previewIntegration, removeIntegrationConfig } =
  await import("./integrations");

async function tmpRepo(): Promise<string> {
  return mkdtemp(join(tmpdir(), "branchkit-integrations-"));
}

describe("integrations FS wiring", () => {
  it("status → preview → apply → configured, end to end on disk", async () => {
    const repo = await tmpRepo();

    const before = getIntegrationsStatus(repo);

    expect(before.tools.map((t) => [t.tool, t.state])).toEqual([
      ["claude", "not-configured"],
      ["cursor", "not-configured"],
      ["codex", "not-configured"],
    ]);

    const preview = previewIntegration(repo, "claude");

    expect(preview.exists).toBe(false);
    expect(preview.changed).toBe(true);
    expect(preview.after).toContain("WorktreeCreate");

    const after = applyIntegration(repo, "claude");

    expect(after.tools.find((t) => t.tool === "claude")?.state).toBe("configured");

    const written = await readFile(join(repo, ".claude", "settings.json"), "utf8");

    expect(written).toBe(preview.after);
    // Portable across machines: the unexpanded $HOME reference, never an absolute path.
    expect(written).toContain(PORTABLE_SHIM.replaceAll('"', '\\"'));

    // Idempotent: a second preview reports nothing to write.
    expect(previewIntegration(repo, "claude").changed).toBe(false);
  });

  it("apply merges into a pre-existing file without losing foreign keys", async () => {
    const repo = await tmpRepo();
    const claudeDir = join(repo, ".claude");

    await mkdir(claudeDir);
    await writeFile(join(claudeDir, "settings.json"), JSON.stringify({ permissions: { allow: ["Bash(ls:*)"] } }, null, 2));

    applyIntegration(repo, "claude");

    const merged = JSON.parse(await readFile(join(claudeDir, "settings.json"), "utf8"));

    expect(merged.permissions).toEqual({ allow: ["Bash(ls:*)"] });
    expect(merged.hooks.WorktreeCreate).toHaveLength(1);
  });

  it("cursor apply creates .cursor/worktrees.json and detection sees it", async () => {
    const repo = await tmpRepo();
    const after = applyIntegration(repo, "cursor");

    expect(after.tools.find((t) => t.tool === "cursor")?.state).toBe("configured");
    const written = JSON.parse(await readFile(join(repo, ".cursor", "worktrees.json"), "utf8"));

    expect(written["setup-worktree"]).toHaveLength(1);
    expect(written["setup-worktree"][0]).toContain("ensure --worktree");
  });

  it("codex apply creates .codex/hooks.json and detection sees it", async () => {
    const repo = await tmpRepo();
    const after = applyIntegration(repo, "codex");

    expect(after.tools.find((t) => t.tool === "codex")?.state).toBe("configured");
    const written = JSON.parse(await readFile(join(repo, ".codex", "hooks.json"), "utf8"));

    expect(written.hooks.SessionStart).toHaveLength(1);
    expect(written.hooks.SessionStart[0].hooks[0].command).toContain("codex-setup");
  });

  it("refuses a config path that escapes the repo root", () => {
    // repoDir "/" makes base+sep "//", which "/.claude/settings.json" cannot start with.
    expect(() => previewIntegration("/", "claude")).toThrow(/escapes the repo/);
  });
});

describe("removeIntegrationConfig", () => {
  it("strips our hooks after an apply, preserving foreign keys", async () => {
    const repo = await tmpRepo();
    const claudeDir = join(repo, ".claude");

    await mkdir(claudeDir);
    await writeFile(join(claudeDir, "settings.json"), JSON.stringify({ permissions: { allow: ["Bash(ls:*)"] } }, null, 2));
    applyIntegration(repo, "claude");

    const status = removeIntegrationConfig(repo, "claude");

    expect(status.tools.find((t) => t.tool === "claude")?.state).toBe("not-configured");
    const remaining = JSON.parse(await readFile(join(claudeDir, "settings.json"), "utf8"));

    expect(remaining.permissions).toEqual({ allow: ["Bash(ls:*)"] });
    expect(JSON.stringify(remaining)).not.toContain("WorktreeCreate");
  });

  it("does not create the config file when none exists", async () => {
    const repo = await tmpRepo();

    const status = removeIntegrationConfig(repo, "claude");

    expect(status.tools.find((t) => t.tool === "claude")?.state).toBe("not-configured");
    await expect(readFile(join(repo, ".claude", "settings.json"), "utf8")).rejects.toThrow();
  });
});

describe("a config that a link leads out of the repo", () => {
  it.each(["folder", "file"])("is never changed: a link to a %s", async (kind) => {
    const [repo, home] = [await tmpRepo(), await tmpRepo()];
    const settings = join(home, "settings.json");

    await writeFile(settings, "{}");

    if (kind === "folder") {
      await symlink(home, join(repo, ".claude"));
    } else {
      await mkdir(join(repo, ".claude"));
      await symlink(settings, join(repo, ".claude", "settings.json"));
    }

    for (const change of [previewIntegration, applyIntegration, removeIntegrationConfig]) {
      expect(() => change(repo, "claude")).toThrow("it is a link to a file outside this repo");
    }

    expect(await readFile(settings, "utf8")).toBe("{}");
    expect(await readdir(home)).toEqual(["settings.json"]);
    expect(getIntegrationsStatus(repo).tools).toHaveLength(3);
  });

  it("can be a link inside the repo", async () => {
    const repo = await tmpRepo();

    await mkdir(join(repo, "shared"));
    await symlink("shared", join(repo, ".claude"));
    applyIntegration(repo, "claude");
    expect(await readFile(join(repo, "shared", "settings.json"), "utf8")).toContain("WorktreeCreate");
  });
});

describe("integration detection (repo has the tool's config dir)", () => {
  it("detects only the tool whose config dir exists", async () => {
    const repo = await tmpRepo();

    await mkdir(join(repo, ".claude"));

    const status = getIntegrationsStatus(repo);

    expect(status.tools.find((t) => t.tool === "claude")?.detected).toBe(true);
    expect(status.tools.find((t) => t.tool === "cursor")?.detected).toBe(false);
  });
});

describe("assertIntegrationTool", () => {
  it("returns known tools unchanged and throws for anything else", () => {
    expect(assertIntegrationTool("claude")).toBe("claude");
    expect(assertIntegrationTool("codex")).toBe("codex");
    expect(assertIntegrationTool("cursor")).toBe("cursor");
    expect(() => assertIntegrationTool("nope")).toThrow(/unknown integration tool: nope/);
    expect(() => assertIntegrationTool(undefined)).toThrow(/unknown integration tool: undefined/);
  });
});

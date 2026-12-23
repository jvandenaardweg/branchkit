import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Command } from "commander";
import { describe, expect, it, vi } from "vitest";

import { buildProgram, nearestVerb, runCli } from "./program";

const io = { color: false, confirm: () => Promise.resolve(false), err: () => undefined, out: () => undefined };

/** Every `--flag` of the program and its verbs, at any depth. */
const longFlags = (command: Command): string[] => [
  ...command.options.flatMap((option) => (option.long ? [option.long] : [])),
  ...command.commands.flatMap(longFlags),
];

/** Run the CLI off a terminal, collecting what it printed. */
async function cli(...argv: string[]): Promise<{ code: number; err: string; out: string }> {
  const err: string[] = [];
  const out: string[] = [];
  const code = await runCli(argv, { ...io, err: (line) => err.push(line), out: (line) => out.push(line) });
  return { code, err: err.join("\n"), out: out.join("\n") };
}

it("shows control characters in an error as text, so that they can't steer the terminal", async () => {
  const { code, err } = await cli("new", "--worktree", "/nowhere\u001B[2J");
  expect(code).not.toBe(0);
  expect(err).toContain("/nowhere\\x1b[2J");
});

describe("--json", () => {
  const failure = async (...argv: string[]): Promise<{ code: number; result: unknown }> => {
    const { code, err, out } = await cli(...argv);
    // For who reads along, as without it.
    expect(err).not.toBe("");
    return { code, result: JSON.parse(out) };
  };

  it("gives one object also when there is no result: why, and whether that was a refusal", async () => {
    // No server listens there.
    expect(await failure("ls", "--json", "--url", "postgres://localhost:1/shop")).toEqual({
      code: 1,
      result: { error: expect.stringContaining("Could not connect to Postgres"), refused: false },
    });
    expect(await failure("--json", "run", "npm", "test")).toEqual({
      code: 2,
      result: { error: "put -- before the command: branchkit run -- npm run dev", refused: true },
    });
  });

  it("does so for what commander refuses, with the same advice", async () => {
    expect(await failure("tre", "--json")).toEqual({
      code: 2,
      result: { error: "unknown command 'tre' — did you mean `tree`? (`branchkit help` lists the commands)", refused: true },
    });
    const { result } = await failure("new", "coupons", "--json");
    expect(result).toEqual({ error: expect.stringMatching(/^too many arguments[^]*git worktree add/), refused: true });
    expect(await failure("checkpoint", "--json")).toMatchObject({ code: 2, result: { refused: true } });
  });

  it("asks nothing, also on a terminal", async () => {
    const out: string[] = [];
    const asked = vi.fn<() => Promise<never>>().mockRejectedValue(new Error("asked"));
    const terminal = { ...io, choose: asked, confirm: asked, interactive: true, out: (line: string) => out.push(line) };
    expect(await runCli(["feedback", "diff is slow", "--json"], terminal)).toBe(0);
    expect(JSON.parse(out.join("\n"))).toMatchObject({ body: expect.stringContaining("diff is slow") });
    expect(asked).not.toHaveBeenCalled();
  });

  it("is not for the command that `run` starts", async () => {
    expect((await cli("--worktree", "/nowhere", "run", "--", "tool", "--json")).out).toBe("");
  });
});

describe("help", () => {
  it("answers `help` like --help: the verbs by what they are for, then examples", async () => {
    const help = await cli("help");

    expect(help.code).toBe(0);
    expect(help.out).toBe((await cli("--help")).out);
    expect(help.out.match(/^[A-Z][a-z]+:$/gm)).toEqual(["Options:", "Setup:", "Everyday:", "Inspect:", "Destructive:", "Examples:"]);
    expect(help.out).toMatch(/Destructive:\n {2}reset[^]*\n {2}rm /);
    expect(help.out).toContain("branchkit run -- npm run dev   start your app");
  });

  it("answers `help <verb>` like `<verb> --help`", async () => {
    const help = await cli("help", "new");

    expect(help.out).toContain("Usage: branchkit new [options]");
    expect(help.out).toBe((await cli("new", "--help")).out);
    expect(help.out).not.toContain("Examples:");
  });

  it("suggests the verb a typo was meant to be, and exits 2", async () => {
    expect(await cli("tre")).toEqual({
      code: 2,
      err: "error: unknown command 'tre' — did you mean `tree`? (`branchkit help` lists the commands)",
      out: "",
    });
    expect((await cli("frobnicate")).err).toBe("error: unknown command 'frobnicate' (`branchkit help` lists the commands)");
    expect(await cli("help", "chekpoint")).toEqual({
      code: 2,
      err: "error: unknown command 'chekpoint' — did you mean `checkpoint`? (`branchkit help` lists the commands)",
      out: "",
    });
  });

  it("says for a git word that is no verb here what does that to a database", async () => {
    const checkout = await cli("checkout", "feature/x");
    expect(checkout).toEqual({
      code: 2,
      err: "error: unknown command 'checkout' (`branchkit help` lists the commands)\nGit makes the branch: `git switch -c <branch>`, or `git worktree add <path> -b <branch>` for a folder of its own. Then `branchkit new` on it",
      out: "",
    });
    // With an option that no verb has either.
    expect(await cli("checkout", "-b", "feature/x")).toEqual(checkout);
    expect((await cli("new", "-b", "feature/x")).err).toBe("error: unknown option '-b'");
    expect((await cli("-b")).err).toBe("error: unknown option '-b'");
    expect((await cli("help", "stash")).err).toContain("\n`branchkit checkpoint save <name>` keeps the database");
  });

  it("refuses a branch after a verb for the worktree it runs in, and says where to run that", async () => {
    expect(await cli("new", "feature/x")).toMatchObject({
      code: 2,
      err: expect.stringMatching(/^error: too many arguments for 'new'.*\nGit makes the branch: /),
    });
    for (const verb of ["use-base", "env", "status", "check", "reset", "promote", "rm"]) {
      expect(await cli(verb, "feature/x", "--yes")).toMatchObject({
        code: 2,
        err: expect.stringMatching(/\nIt acts on the worktree it runs in: .* or pass --worktree <path>/),
      });
    }
    expect((await cli("ls", "feature/x")).err).toBe("error: too many arguments for 'ls'. Expected 0 arguments but got 1: feature/x.");
    // Another `rm`, of which commander says the same.
    expect((await cli("checkpoint", "rm", "a", "b")).err).toBe("error: too many arguments for 'rm'. Expected 1 argument but got 2: a, b.");
  });

  it("only names verbs that exist in what it says instead of another word", async () => {
    const named = new Set<string>();
    for (const word of ["add", "list", "drop", "save", "undo", "pull", "push", "clean", "fork"]) {
      for (const [, verb] of (await cli(word)).err.matchAll(/`branchkit ([a-z-]+)/g)) {
        named.add(verb);
      }
    }
    const verbs = new Set(buildProgram(io).commands.map((command) => command.name()));
    expect([...named].filter((verb) => !verbs.has(verb))).toEqual([]);
    expect(named.size).toBeGreaterThan(5);
  });

  it("only suggests a verb that is close", () => {
    const verbs = ["init", "new", "use-base", "run", "env", "check", "diff", "ls", "tree", "reset", "rm", "checkpoint", "skill"];

    expect(nearestVerb("chekpoint", verbs)).toBe("checkpoint");
    expect(nearestVerb("usebase", verbs)).toBe("use-base");
    expect(nearestVerb("rest", verbs)).toBe("reset");
    expect(nearestVerb("stash", verbs)).toBeNull();
    expect(nearestVerb("db", verbs)).toBeNull();
    expect(nearestVerb("x", [])).toBeNull();
  });
});

describe("run without -- before the command", () => {
  it.each([
    ["run", "node", "-v"],
    ["run", "npm", "test", "--", "--watch"],
    ["run", "--worktree", "/x", "npx", "-y", "tool", "--", "arg"],
  ])("is refused: %s %s %s", async (...argv) => {
    expect(await cli(...argv)).toMatchObject({ code: 2, err: expect.stringContaining("put -- before the command") });
  });

  it("is no concern of options of its own, nor of another verb", async () => {
    for (const argv of [
      ["run", "--worktree", "/nowhere", "--", "true"],
      ["new", "--from", "run", "--worktree", "/nowhere"],
    ]) {
      expect((await cli(...argv)).err).not.toContain("put --");
    }
  });
});

describe("outside a git repository", () => {
  it("every verb that needs the repo refuses in words, before it connects to anything", async () => {
    const dir = mkdtempSync(join(tmpdir(), "branchkit-nogit-"));
    try {
      for (const argv of [["ls"], ["tree"], ["diff"], ["new"], ["env"], ["init"], ["checkpoint", "ls"], ["run", "--", "true"]]) {
        const result = await cli("--worktree", dir, ...argv);
        expect({ argv, code: result.code }).toEqual({ argv, code: 2 });
        expect(result.err).toBe(
          `error: ${dir} is not inside a git repository — run branchkit in your project's checkout, or pass --worktree <path>`
        );
      }
      expect((await cli("--worktree", dir, "skill")).code).toBe(0);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
});

describe("buildProgram", () => {
  // node reads some flags for itself even after the script name: `--env-file <missing>` ends it
  // with "node: <file>: not found" (exit 9) before a line of the CLI runs. In-process tests can't see that.
  it("has no flag that node takes for itself", () => {
    const dir = mkdtempSync(join(tmpdir(), "branchkit-flags-"));
    try {
      const script = join(dir, "argv.cjs");
      writeFileSync(script, "process.stdout.write(JSON.stringify(process.argv.slice(2)))");
      const flags = longFlags(buildProgram(io));
      for (const flag of flags) {
        const args = [flag, join(dir, "no-such-file")];
        const result = spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
        expect({ flag, status: result.status, stdout: result.stdout }).toEqual({ flag, status: 0, stdout: JSON.stringify(args) });
      }
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
});

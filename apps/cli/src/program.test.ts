import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import type { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HELP } from "./help";
import { buildProgram, defaultIo, runCli } from "./program";
import { type FakeTty, fakeTty } from "./testing/fake-tty";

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
      result: { error: expect.stringContaining("Could not connect to Postgres"), code: "UNREACHABLE_SERVER", refused: false },
    });

    expect(await failure("--json", "merge", "--take", "mine")).toEqual({
      code: 2,
      result: { error: expect.stringContaining("--take mine does not say which side wins"), code: "USAGE", refused: true },
    });
  });

  it("does so for what commander refuses, with the same advice", async () => {
    expect(await failure("tre", "--json")).toEqual({
      code: 2,
      result: { error: "unknown command 'tre' — did you mean `tree`? (`branchkit help` lists the commands)", code: "USAGE", refused: true },
    });

    const { result } = await failure("checkpoint", "rm", "before", "add-sale", "--json");

    expect(result).toEqual({ error: expect.stringMatching(/^too many arguments[^]*--worktree <branch>/), code: "USAGE", refused: true });
    expect(await failure("checkpoint", "--json")).toMatchObject({ code: 2, result: { code: "USAGE", refused: true } });
  });

  it("is not for the command that `run` starts", async () => {
    expect((await cli("--worktree", "/nowhere", "run", "--", "tool", "--json")).out).toBe("");
  });
});

describe("help", () => {
  /** The visible commands of `command`, also those after another one. Without those of earlier versions, which still work. */
  const names = (command: Command, before = ""): string[] =>
    command
      .createHelp()
      .visibleCommands(command)
      .flatMap((sub) => (sub.name() === "help" ? [] : [`${before}${sub.name()}`, ...names(sub, `${before}${sub.name()} `)]));

  it("answers `help` like --help: a list with a line for every command and every option that all of them take", async () => {
    const program = buildProgram(io);
    const help = await cli("help");

    expect(help).toEqual({ code: 0, err: "", out: HELP });
    expect((await cli("--help")).out).toBe(HELP);
    expect(HELP.split("\n").filter((line) => line.length > 80)).toEqual([]);

    const rows = [...HELP.matchAll(/^ {2}(\S+(?: [a-z-]+)*)/gm)].map(([, name]) => name);
    // `checkpoint` and `hook` do nothing without a word after them, and `config show` is `config`.
    const lines = names(program).filter((name) => !["checkpoint", "config show", "hook"].includes(name));

    expect(rows.toSorted()).toEqual([...lines, ...program.options.map(({ long }) => long)].toSorted());

    for (const { description, flags } of program.options) {
      expect(HELP.replaceAll(/ {2,}/g, " ")).toContain(`\n ${flags.replace(/^-\w, /, "")} ${description}\n`);
    }
  });

  it("answers `help <verb>` like `<verb> --help`, with its options and those of every command", async () => {
    const help = await cli("help", "new");

    expect(help.out.split("\n")).toEqual([
      "branchkit new [branch]",
      "",
      "Give a branch its own database, and point the env file of its folder to it. Git",
      "makes the branch itself.",
      "",
      "  --about <text>       what the branch is for, in quotes; `ls` shows it",
      "  --from <branch>      copy another branch's database; briefly disconnects its",
      "                       apps",
      "  --fresh              copy all of the base again first, not only what changed",
      "",
      "With every command",
      "  --worktree <branch>  work on another branch, by name or folder",
      "  --json               print one JSON object",
      "  -y, --yes            don't ask before data is dropped or replaced",
      "  --url <url>          use this database as the base",
      "  --allow-remote       accept a base on another computer",
    ]);

    expect(help.out).toBe((await cli("new", "--help")).out);
    // Under its other name too.
    expect((await cli("help", "tree")).out).toBe((await cli("ls", "--help")).out);
    expect((await cli("tree", "--oops")).err).toBe("error: unknown option '--oops'");
  });

  it("shows the commands after `checkpoint`, and nothing of its own for one without options", async () => {
    expect((await cli("help", "checkpoint")).out).toMatch(
      /^branchkit checkpoint \[command\]\n[^]*\n {2}save <name> [^]*\n {2}rm <name> +drop a save\n\nWith every command\n/
    );

    expect((await cli("protect", "--help")).out).toMatch(
      /^branchkit protect \[branch\]\n\nKeep [^\n]*(?:\n[^\n]+)*\n\nWith every command\n/
    );
  });

  it("explains a command after another one, under its other name too, and ignores what comes after it", async () => {
    const { code, out } = await cli("help", "checkpoint", "save");

    expect(code).toBe(0);
    expect(out).toMatch(/^branchkit checkpoint save <name>\n/);
    expect((await cli("help", "checkpoint", "create", "before-tax")).out).toBe(out);
    expect((await cli("help", "checkpoint", "before-tax")).out).toBe((await cli("help", "checkpoint")).out);
    expect((await cli("help", "diff", "products")).out).toBe((await cli("help", "diff")).out);
  });

  it("folds at the width of the terminal, but never inside a command", async () => {
    expect((await cli("help", "env")).out).toContain('\n`eval "$(branchkit env)"`.\n');
    const out: string[] = [];

    await runCli(["help", "new"], { ...io, columns: 60, out: (line) => out.push(line) });
    expect(Math.max(...out[0].split("\n").map((line) => line.length))).toBeLessThanOrEqual(60);
  });

  it("has colours on a terminal, around the same text", async () => {
    for (const argv of [["help"], ["help", "merge"]]) {
      const out: string[] = [];

      await runCli(argv, { ...io, color: true, out: (line) => out.push(line) });
      const [page] = out;

      expect(page).toContain("\u001B[1mWith every command\u001B[22m");
      expect(page).toContain("\u001B[2m--worktree\u001B[22m \u001B[2m<branch>\u001B[22m");
      expect(stripVTControlCharacters(page)).toBe((await cli(...argv)).out);
    }

    const narrow: string[] = [];

    await runCli(["help", "hook"], { ...io, color: true, columns: 60, out: (line) => narrow.push(line) });
    // Not the first line of the description, which looks like a heading when it is folded there.
    expect(narrow[0].split("\n").filter((line) => line.includes("\u001B[1m"))).toEqual(["\u001B[1mWith every command\u001B[22m"]);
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

  it("says how to make a branch that is not there yet, also before there is a setup", async () => {
    expect(await cli("new", "feature/x")).toEqual({
      code: 2,
      err: `error: there is no branch "feature/x" yet\nGit makes the branch: \`git switch -c feature/x\`, or \`git worktree add <path> -b feature/x\` for a folder of its own. Then \`branchkit new\` on it`,
      out: "",
    });
  });

  it("says how to name a branch after the name of a checkpoint", async () => {
    for (const verb of ["save", "restore", "rm"]) {
      expect(await cli("checkpoint", verb, "before", "add-sale")).toMatchObject({
        code: 2,
        err: `error: too many arguments for '${verb}'. Expected 1 argument but got 2: before, add-sale.\nFor the database of another branch: \`branchkit checkpoint ${verb} <name> --worktree <branch>\``,
      });
    }

    expect((await cli("checkpoint", "ls", "a", "b")).err).toBe("error: too many arguments for 'ls'. Expected 1 argument but got 2: a, b.");
  });

  it.each([
    ["add branch checkout clone switch fork", ["new"]],
    ["branches log", ["ls"]],
    ["commit save snapshot stash", ["checkpoint"]],
    ["checkpoints snapshots", ["checkpoint"]],
    ["restore revert", ["checkpoint", "undo"]],
    ["fetch rebase", ["sync"]],
    ["push", ["merge"]],
    ["lock", ["protect"]],
    ["pin", ["protect", "use-base", "new"]],
    ["clean cleanup gc", ["prune"]],
    ["base disable ignore share shared skip use use-shared", ["use-base", "new"]],
    ["connection connections doctor info verify which whoami", ["status"]],
    ["dev exec start", ["run"]],
    ["self-update", ["update"]],
    ["settings", ["config"]],
  ])("names a verb that exists instead of %s", async (words, instead) => {
    for (const word of words.split(" ")) {
      const [, advice] = (await cli(word)).err.split("\n");

      expect({ named: [...advice.matchAll(/`branchkit ([a-z-]+)/g)].map(([, verb]) => verb), word }).toEqual({ named: instead, word });
    }

    expect(names(buildProgram(io))).toEqual(expect.arrayContaining(instead));
  });

  it("answers what comes after a group that other tools have", async () => {
    const advice = async (...argv: string[]): Promise<string> => (await cli(...argv)).err.split("\n").slice(1).join("\n");

    expect(await advice("db", "reset")).toBe("Leave `db` out: `branchkit reset`");
    expect(await advice("db", "drop", "add-sale", "--force")).toBe("Leave `db` out: `branchkit rm`");
    expect(await advice("db", "stash")).toBe(await advice("stash"));
    expect(await advice("db")).toBe("`branchkit ls` lists the databases");
    expect(await advice("databases", "--all")).toBe("`branchkit ls` lists the databases");
    expect(await advice("db", "frobnicate")).toBe("");
  });

  it("knows a checkpoint by the name that others have for it", async () => {
    const instead = async (...argv: string[]): Promise<string> =>
      (await cli(...argv)).err.replace(/^[^]*What you save of a branch's database is a checkpoint here: `branchkit (.*)`$/, "$1");

    expect(await instead("snapshot")).toBe("checkpoint save <name>");
    expect(await instead("snapshot", "create", "before-rename")).toBe("checkpoint save before-rename");
    expect(await instead("snapshot", "save", "--json")).toBe("checkpoint save <name>");
    expect(await instead("snapshot", "before rename")).toBe("checkpoint save 'before rename'");
    expect(await instead("snapshot", "restore", "before-rename")).toBe("checkpoint restore before-rename");
    expect(await instead("snapshot", "delete", "before-rename")).toBe("checkpoint rm before-rename");

    for (const argv of [["snapshots"], ["snapshot", "list"], ["snapshots", "ls"]]) {
      expect(await instead(...argv), argv.join(" ")).toBe("checkpoint ls");
    }

    expect((await cli("checkpoint", "before-rename")).err).toBe(
      "error: unknown command 'before-rename'\n`branchkit checkpoint save before-rename` saves the database under that name, `branchkit checkpoint restore before-rename` goes back to it"
    );
  });

  it("runs a word that can only mean one verb, and says so", async () => {
    const dir = mkdtempSync(join(tmpdir(), "branchkit-nogit-"));

    try {
      const { code, err } = await cli("--worktree", dir, "list");

      expect({ code, err }).toEqual({
        code: 2,
        err: expect.stringMatching(/^`list` is the same as `ls`\nerror: .* is not inside a git repository/),
      });

      expect((await cli("checkpoint", "list", "--worktree", dir)).err).toMatch(
        /^`checkpoint list` is the same as `checkpoint ls`\nerror: /
      );

      expect((await cli("--worktree", dir, "list", "--json")).out).toContain("is not inside a git repository");
    } finally {
      rmSync(dir, { recursive: true });
    }

    expect((await cli("help", "delete")).out).toBe((await cli("help", "rm")).out);

    // The help has one name for each.
    for (const word of ["create", "list", "delete", "remove", "upgrade", "pull", "hooks"]) {
      expect(HELP, word).not.toMatch(new RegExp(`^  (?:checkpoint )?${word}\\b`, "m"));
    }
  });
});

describe("on the terminal that it is started from", () => {
  let tty: FakeTty;

  afterEach(() => {
    tty.restore();
    vi.unstubAllEnvs();
  });

  it.each([
    ["y\r", true],
    ["YES\r", true],
    [" yes \r", true],
    ["\r", false],
    ["n\r", false],
    ["yeah\r", false],
    ["yes please\r", false],
  ])("takes only a yes for a yes: %j", async (typed, agreed) => {
    tty = fakeTty();
    const answer = defaultIo().confirm("This DROPS it.");

    await vi.waitFor(() => expect(stripVTControlCharacters(tty.written())).toContain("\n? This DROPS it. Continue? [y/N] "));
    tty.type(typed);
    expect(await answer).toBe(agreed);
  });

  it.each(["\u0003", "\u0004"])("ends the command without a word when the question is left with %j", async (typed) => {
    tty = fakeTty();
    const answer = defaultIo().confirm("This DROPS it.");

    await vi.waitFor(() => expect(stripVTControlCharacters(tty.written())).toContain("[y/N] "));
    tty.type(typed);
    await expect(answer).rejects.toThrow("exited with code 130");
    expect(stripVTControlCharacters(tty.written())).toMatch(/\[y\/N\] .*\n$/);
  });

  it.each([
    ["\r", true],
    ["y\r", true],
    ["n\r", false],
    ["what\r", false],
  ])("takes Enter for a yes where that is easy to take back: %j", async (typed, agreed) => {
    tty = fakeTty();
    const answer = defaultIo().confirm("It stays.", "Add it?", undefined, true);

    await vi.waitFor(() => expect(stripVTControlCharacters(tty.written())).toContain("? It stays. Add it? [Y/n] "));
    tty.type(typed);
    expect(await answer).toBe(agreed);
  });

  it("says what is wrong when it can't ask", async () => {
    tty = fakeTty();

    vi.spyOn(process.stderr, "write").mockImplementation(() => {
      throw new Error("write EIO");
    });

    await expect(defaultIo().confirm("This DROPS it.")).rejects.toThrow("write EIO");
  });

  it("sets questions apart from the rest with an empty line, but not from each other", async () => {
    tty = fakeTty();
    const screen = defaultIo();

    const say = async (prompt: string): Promise<void> => {
      const answer = screen.confirm(prompt, "");

      await vi.waitFor(() => expect(stripVTControlCharacters(tty.written())).toContain(`${prompt} [y/N] `));
      tty.type("y\r");
      await answer;
    };

    screen.err("before");
    await say("One?");
    await say("Two?");
    screen.out("after");
    screen.out("last");
    screen.err("");
    await say("Three?");

    expect(stripVTControlCharacters(tty.written()).replaceAll("\r", "")).toBe(
      "before\n\n? One? [y/N] y\n? Two? [y/N] y\n\nafter\nlast\n\n? Three? [y/N] y\n"
    );
  });

  it("asks another question when it is given one, and nothing at all where nobody can answer", async () => {
    tty = fakeTty();
    const answer = defaultIo().confirm("Public.", "Open it?");

    await vi.waitFor(() => expect(stripVTControlCharacters(tty.written())).toContain("? Public. Open it? [y/N] "));
    tty.type("y\r");
    expect(await answer).toBe(true);
    tty.restore();

    tty = fakeTty({ terminals: ["stdout", "stderr"] });

    await expect(defaultIo().confirm("This DROPS it.")).rejects.toThrow("nothing is done yet. This DROPS it. Ask first, then pass --yes");

    await expect(defaultIo().confirm("This writes it.", undefined, "--yes --plan 1a2b3c4d")).rejects.toThrow(
      "nothing is done yet. This writes it. Ask first, then pass --yes --plan 1a2b3c4d"
    );

    expect(tty.written()).toBe("");
  });

  it("moves, colours and takes the screen over only where that ends up on a terminal", () => {
    const seen = (terminals?: Array<"stderr" | "stdin" | "stdout">): object => {
      tty = fakeTty({ columns: 120, terminals });
      const { color, columns, interactive, loading } = defaultIo();

      tty.restore();

      return { color: Boolean(color), columns, interactive, moves: loading !== undefined };
    };

    const plain = { color: false, columns: undefined, interactive: false, moves: false };

    vi.stubEnv("NO_COLOR", undefined);
    expect(seen()).toEqual({ color: true, columns: 120, interactive: true, moves: true });
    expect(seen(["stdin", "stderr"])).toEqual(plain); // branchkit tree | less
    expect(seen(["stdin", "stdout"])).toEqual({ color: true, columns: 120, interactive: true, moves: false }); // 2> log
    expect(seen(["stdout", "stderr"])).toEqual({ color: true, columns: 120, interactive: false, moves: true }); // < /dev/null
    vi.stubEnv("NO_COLOR", "1");
    expect(seen()).toEqual({ color: false, columns: 120, interactive: true, moves: true });
  });

  it("says on stderr that something is still going, also where that is no terminal", () => {
    vi.useFakeTimers({ now: 0 });
    tty = fakeTty({ terminals: [] });
    const { loading, waiting } = defaultIo();

    waiting?.(() => "table 2 of 3: orders");
    vi.advanceTimersByTime(10_000);
    waiting?.(null);
    vi.advanceTimersByTime(10_000);
    vi.useRealTimers();

    expect({ moves: loading !== undefined, written: tty.written() }).toEqual({ moves: false, written: "  table 2 of 3: orders  ·  10s\n" });
  });

  it("has a color for what is wrong where that ends up on a terminal, also when the result goes to a file", () => {
    const seen = (terminals?: Array<"stderr" | "stdin" | "stdout">): string => {
      tty = fakeTty({ terminals });
      defaultIo().err("error: no such branch");
      tty.restore();

      return tty.written();
    };

    vi.stubEnv("NO_COLOR", undefined);
    expect(seen(["stderr"])).toBe("\u001B[31merror:\u001B[39m no such branch\n");
    expect(seen(["stdout"])).toBe("error: no such branch\n");
    vi.stubEnv("NO_COLOR", "1");
    expect(seen()).toBe("error: no such branch\n");
  });

  it("has no color with --json, also on a terminal", async () => {
    const seen = async (argv: string[]): Promise<string> => {
      tty = fakeTty();
      await runCli(argv);
      tty.restore();

      return tty.written();
    };

    vi.stubEnv("NO_COLOR", undefined);
    expect(await seen(["nope"])).toContain("\u001B[31merror:");
    expect(await seen(["nope", "--json"])).not.toContain("\u001B[");
  });

  it("takes a terminal without a size for one of 80 columns", () => {
    tty = fakeTty({ columns: 0 });
    expect(defaultIo().columns).toBe(80);
  });

  it("picks one of a few with the arrow keys, below what is there already", async () => {
    tty = fakeTty();

    const choices = [
      { label: "One", value: 1 },
      { label: "Two", note: "the second", value: 2 },
    ];

    const picked = defaultIo().choose?.("Which one?", ["A note."], choices);

    await vi.waitFor(() => expect(stripVTControlCharacters(tty.written())).toContain("Which one?"));
    tty.type("\u001B[B\r");
    expect(await picked).toBe(2);
    expect(tty.isRaw()).toBe(false);
    expect(tty.written()).not.toContain("\u001B[?1049h");

    const backedOut = defaultIo().choose?.("Which one?", [], choices, 1);

    tty.type("\u001B");
    expect(await backedOut).toBeNull();
    expect(tty.isRaw()).toBe(false);
  });

  it("puts what it prints on the right stream, one line each", async () => {
    tty = fakeTty({ terminals: [] });
    const [out, err] = [vi.spyOn(process.stdout, "write"), vi.spyOn(process.stderr, "write")];

    expect(await runCli(["tre"])).toBe(2);
    expect(await runCli(["--version"])).toBe(0);
    expect(out.mock.calls).toEqual([["dev\n"]]);
    expect(err.mock.calls).toEqual([["error: unknown command 'tre' — did you mean `tree`? (`branchkit help` lists the commands)\n"]]);
  });
});

describe("the verbs that are about this computer", () => {
  let dir: string;
  const inRepo = (...argv: string[]) => cli("--worktree", dir, ...argv);

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { force: true, recursive: true });
  });

  const folder = (): string => realpathSync(mkdtempSync(join(tmpdir(), "branchkit-program-")));

  it("`hook` adds the git hook to a repository and takes it out", async () => {
    dir = folder();
    execFileSync("git", ["init", "-q", dir]);
    mkdirSync(join(dir, ".git", "hooks"), { recursive: true });
    expect(await inRepo("hook", "install")).toMatchObject({ code: 0, err: "", out: expect.stringContaining("added a git hook") });
    expect(await inRepo("hook", "install", "--json")).toEqual({ code: 0, err: "", out: '{"message":"the git hook is there already"}' });
    expect(await inRepo("hook", "remove")).toEqual({ code: 0, err: "", out: "removed the git hook" });
    // Git runs it for a file that is taken from another branch too.
    expect(await inRepo("hook", "post-checkout", "a", "a", "0")).toEqual({ code: 0, err: "", out: "" });
    // What git runs must not fail git, whatever goes wrong.
    writeFileSync(join(dir, ".git", "branchkit.json"), "{");
    execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"]);
    const { code, err } = await inRepo("hook", "post-checkout", "a", "b", "1");

    expect({ code, err }).toEqual({
      code: 0,
      err: expect.stringMatching(/^branchkit: could not point the env file to this branch's database: the saved setup/),
    });
  });

  it("`skill install` says what it wrote, linked and left alone", async () => {
    dir = folder();
    vi.stubEnv("HOME", dir);
    vi.stubEnv("CODEX_HOME", undefined);
    mkdirSync(join(dir, ".codex", "skills", "branchkit"), { recursive: true });

    const [path, shared, own] = [".claude/skills/branchkit/SKILL.md", ".agents/skills/branchkit", ".codex/skills/branchkit"].map((at) =>
      join(dir, at)
    );

    expect((await cli("skill", "install")).out).toBe(`installed ${path}\nlinked ${shared}\nskipped ${own} (not a link)`);
    expect(existsSync(join(shared, "SKILL.md"))).toBe(true);
    expect(JSON.parse((await cli("skill", "install", "--json")).out)).toEqual({ linked: [shared], path, skipped: [own] });
  });

  it.each(["check", "status"])("`%s --wait` takes a number of seconds only", async (verb) => {
    dir = folder();

    for (const wait of ["soon", "0", "-5"]) {
      expect(await inRepo(verb, `--wait=${wait}`)).toMatchObject({
        code: 2,
        err: expect.stringContaining("give a number of seconds, e.g. 30"),
      });
    }

    expect((await inRepo(verb, "--wait", "0.5")).err).toContain("is not inside a git repository");
  });

  it("`changelog` takes a whole version only, with or without a v", async () => {
    for (const version of ["1.2", "v1.2.3.4", "x1.2.3", "1.2.3-beta"]) {
      expect(await cli("changelog", version)).toMatchObject({ code: 2, err: expect.stringContaining("give a version, e.g. 0.1.1") });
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

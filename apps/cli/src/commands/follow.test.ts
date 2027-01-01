import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { clearGitCaches } from "@branchkit/node/git";
import { recordBranchDb } from "@branchkit/node/worktree-link";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Io } from "../io";
import { runCli } from "../program";
import { settingsPath, writeSettings } from "../settings";
import { followSwitch } from "./follow";

// Nothing listens there: the hook has to do without the server.
const url = (db: string): string => `postgres://me:pw@localhost:1/${db}`;
const DB = "shop_dev_feature_a";

let dir: string;
let repo: string;
const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const env = (file = ".env.local"): string => readFileSync(join(repo, file), "utf8");

/** What the hook says after a switch to `branch`. */
async function follow(branch: string, ...options: string[]): Promise<string[]> {
  const said: string[] = [];

  git(repo, "switch", "-q", ...options, branch);
  await followSwitch({ err: (line: string) => said.push(line) } as unknown as Io, repo, true);

  return said;
}

beforeEach(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-follow-")));
  repo = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  writeFileSync(join(repo, ".gitignore"), ".env*\n");
  git(repo, "add", "-A");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
  writeSettings(await settingsPath(repo), { envKey: "DATABASE_URL", url: url("shop_development") });
  git(repo, "branch", "feature/a");
  await recordBranchDb(repo, "feature/a", [], DB);
});

afterEach(() => {
  rmSync(dir, { force: true, recursive: true });
});

describe("branchkit run on the base, without the server", () => {
  /** What a command gets for these two variables, and what is said about it. */
  async function run(): Promise<{ said: string[]; values: Array<string | null> }> {
    const said: string[] = [];
    const file = join(dir, "values");

    const script = `const { DATABASE_URL: a = null, TOOLS_URL: b = null } = process.env;
      require("node:fs").writeFileSync(${JSON.stringify(file)}, JSON.stringify([a, b]))`;

    clearGitCaches();
    const io = { err: (line: string) => said.push(line) } as unknown as Io;

    expect(await runCli(["--worktree", repo, "run", "--", process.execPath, "-e", script], io)).toBe(0);

    return { said, values: JSON.parse(readFileSync(file, "utf8")) as Array<string | null> };
  }

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("names the variables that say which database, not the ones about the connection", async () => {
    writeSettings(await settingsPath(repo), { envKey: "DATABASE_URL", url: `${url("shop_development")}?sslmode=disable` });
    writeFileSync(join(repo, ".env.local"), `DATABASE_URL=${url(DB)}\n`);
    expect((await run()).said[1]).toBe(`${process.execPath} runs with DATABASE_URL, PGDATABASE set to the base`);
  });

  it("starts the command as it is when nothing leads to a branch's database", async () => {
    vi.stubEnv("DATABASE_URL", undefined);
    writeFileSync(join(repo, ".env.local"), `DATABASE_URL=${url("shop_development")}\nTOOLS_URL=${url("shop_dev_tools")}\n`);
    expect(await run()).toEqual({ said: [], values: [null, null] });
  });

  it("warns on a branch that has no database, when the project has a base and git knows the main branch", async () => {
    vi.stubEnv("DATABASE_URL", undefined);

    const warning = expect.stringMatching(
      /^warning: fix-tax has no database of its own, so it works on the base database shop_development\. /
    );

    git(repo, "switch", "-q", "-c", "fix-tax");
    expect(await run()).toEqual({ said: [warning], values: [null, null] });

    // Without a saved setup it goes by the env file, and not by a variable that can be a branch's.
    const saved = await settingsPath(repo);

    rmSync(saved);
    vi.stubEnv("DATABASE_URL", url(DB));
    expect((await run()).said).toEqual([]);
    writeFileSync(join(repo, ".env"), `DATABASE_URL=${url("shop_development")}\n`);
    expect((await run()).said).toEqual([warning]);
    writeFileSync(join(repo, ".env"), "DATABASE_URL=postgres://db.example.com/shop\n");
    expect((await run()).said).toEqual([]);

    vi.stubEnv("DATABASE_URL", undefined);
    writeSettings(saved, { envKey: "DATABASE_URL", url: url("shop_development") });
    git(repo, "switch", "-q", "--detach");
    expect((await run()).said).toEqual([]);
    git(repo, "switch", "-q", "fix-tax");
    git(repo, "branch", "-m", "main", "trunk");
    git(repo, "config", "init.defaultBranch", "none");
    expect((await run()).said).toEqual([]);
  });

  it("leads what the env file or the shell still leads to a branch's database to the base, and nothing else", async () => {
    vi.stubEnv("DATABASE_URL", undefined);
    vi.stubEnv("TOOLS_URL", url("shop_dev_tools"));
    writeFileSync(join(repo, ".env.local"), `DATABASE_URL=${url(DB)}\n`);
    const inFile = await run();

    expect(inFile.values).toEqual([url("shop_development"), url("shop_dev_tools")]);
    expect(inFile.said[0]).toContain(`warning: DATABASE_URL in .env.local leads to ${DB}, not to shop_development.`);

    // As `eval "$(branchkit env)"` left it, when the env file is right again.
    vi.stubEnv("DATABASE_URL", url(DB));
    writeFileSync(join(repo, ".env.local"), `DATABASE_URL=${url("shop_development")}\n`);
    const inShell = await run();

    expect(inShell.values).toEqual([url("shop_development"), url("shop_dev_tools")]);
    expect(inShell.said[0]).toBe(`warning: DATABASE_URL in this shell leads to ${DB}, not to shop_development`);
  });
});

describe("following a git switch", () => {
  it("says nothing of a setting that it leaves alone, when another file overrides that already", async () => {
    writeFileSync(join(repo, ".env"), `DATABASE_URL=${url("shop_development")}\n`);
    git(repo, "add", "-f", ".env");
    writeFileSync(join(repo, ".env.local"), `DATABASE_URL=${url(DB)}\n`);
    expect(await follow("feature/a")).toEqual([]);
    // Nothing overrides this one, and a new file next to it would end up in git.
    writeFileSync(join(repo, ".gitignore"), "/.env*\n");
    mkdirSync(join(repo, "api"));
    writeFileSync(join(repo, "api", ".env.shared"), `API_DATABASE_URL=${url("shop_development")}\n`);
    git(repo, "add", "-f", "api/.env.shared");
    const said = (await follow("feature/a")).join("\n");

    expect(said).toContain("API_DATABASE_URL in api/.env.shared");
    expect(said).not.toContain("Restart your app");
    expect(env()).toBe(`DATABASE_URL=${url(DB)}\n`);
  });

  it("points the env files to the branch's database and gives them back as they were, without the server", async () => {
    const mine = `# local\nexport DATABASE_URL="${url("shop_development")}?schema=public" # base\nTOOLS=${url("shop_dev_tools")}\n`;

    writeFileSync(join(repo, ".env.local"), mine);

    expect(await follow("feature/a")).toEqual([
      `.env.local: DATABASE_URL → ${DB}`,
      `branchkit: feature/a uses ${DB}. Restart your app, unless you started it with \`branchkit run\`: that does it for you`,
    ]);

    expect(env()).toBe(mine.replace("shop_development", DB));
    expect((await follow("main"))[0]).toBe(".env.local: DATABASE_URL → shop_development");
    expect(env()).toBe(mine);
    // To a branch without one of its own, from one without.
    expect(await follow("other", "-c")).toEqual([]);
  });

  it("follows a branch that was renamed, and not one that `git branch -c` made of it", async () => {
    writeFileSync(join(repo, ".env.local"), `DATABASE_URL=${url("shop_development")}\n`);
    git(repo, "branch", "-c", "feature/a", "copy");
    expect(await follow("copy")).toEqual([]);
    expect(await follow("feature/a")).toHaveLength(2);

    git(repo, "branch", "-D", "copy");
    git(repo, "branch", "-m", "feature/login");
    await follow("main");
    expect((await follow("feature/login"))[0]).toContain(DB);
  });

  it("asks for `branchkit new` when a rename and a copy leave no telling whose the database is, and does not go to the base", async () => {
    writeFileSync(join(repo, ".env.local"), `DATABASE_URL=${url("shop_development")}\n`);
    git(repo, "branch", "-m", "feature/a", "login");
    git(repo, "branch", "-c", "login", "copy");

    expect(await follow("login")).toEqual([
      `branchkit: login and copy have the record of the same database, ${DB}. Run \`branchkit new\` on the one that it belongs to`,
      `.env.local: DATABASE_URL → ${DB}`,
      expect.stringContaining(`login uses ${DB}`),
    ]);
  });

  it("writes the setting where no file has one, and never over one that leads somewhere else", async () => {
    writeFileSync(join(repo, ".env"), "PORT=1\n");
    await follow("feature/a");
    expect(env()).toBe(`DATABASE_URL=${url(DB)}\n`);

    await follow("main");
    const staging = "DATABASE_URL=postgres://staging.example.com/shop\n";

    writeFileSync(join(repo, ".env.local"), staging);

    expect(await follow("feature/a")).toEqual([
      expect.stringMatching(/^warning: DATABASE_URL in \.env\.local still leads to another database .+ start the app with `branchkit run/),
    ]);

    expect(env()).toBe(staging);
  });

  it("says once of a setting for a container that it was left alone, without the advice to use run", async () => {
    const inContainer = (database: string): string => `DATABASE_URL=postgres://me:pw@db:5432/${database}\n`;

    writeFileSync(join(repo, ".env.local"), inContainer("shop_development"));

    expect(await follow("feature/a")).toEqual([
      'note: DATABASE_URL in .env.local was left alone: it leads to shop_development on the host "db"',
    ]);

    expect(env()).toBe(inContainer("shop_development"));

    // Changed by hand to the branch's database, it is right: nothing to say, and it stays.
    await follow("main");
    writeFileSync(join(repo, ".env.local"), inContainer(DB));
    expect(await follow("feature/a")).toEqual([]);
    expect(env()).toBe(inContainer(DB));
  });

  it("leaves a file that already has it as the only one", async () => {
    writeFileSync(join(repo, ".env"), `DATABASE_URL=${url("shop_development")}\n`);
    expect((await follow("feature/a"))[0]).toBe(`.env: DATABASE_URL → ${DB}`);
    expect(() => env()).toThrow("ENOENT");
  });

  it("does nothing on a detached HEAD, in a worktree, for a checkout of files, or without a saved setup", async () => {
    const text = `DATABASE_URL=${url("shop_development")}\n`;

    writeFileSync(join(repo, ".env.local"), text);
    const io = { err: () => expect.unreachable() } as unknown as Io;
    const worktree = join(dir, "wt");

    git(repo, "worktree", "add", "-q", worktree, "feature/a");
    writeFileSync(join(worktree, ".env.local"), text);
    await followSwitch(io, worktree, true);
    expect(readFileSync(join(worktree, ".env.local"), "utf8")).toBe(text);

    git(repo, "worktree", "remove", "--force", worktree);
    git(repo, "switch", "-q", "feature/a");
    await followSwitch(io, repo, false);
    expect(await follow("HEAD", "--detach")).toEqual([]);
    rmSync(await settingsPath(repo));
    expect(await follow("feature/a")).toEqual([]);
    expect(env()).toBe(text);
  });
});

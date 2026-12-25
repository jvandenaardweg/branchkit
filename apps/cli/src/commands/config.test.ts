import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { setOwnTools } from "../own-tools";
import { runCli } from "../program";
import { readSettings, writeSettings } from "../settings";
import { fakeTools } from "../testing/fake-tools";
import { type Config, configLines } from "./config";

const config: Config = {
  allowRemote: { source: "default", value: false },
  autoPrune: { source: "default", value: false },
  base: { source: "saved", value: "shop_development" },
  branchDatabases: "shop_dev_<branch>",
  checkout: "/Users/me/code/shop",
  envFile: { source: "saved", value: ".env.local" },
  envKey: { source: "saved", value: "DATABASE_URL" },
  file: "/Users/me/code/shop/.git/branchkit.json",
  ignoredEnv: null,
  merge: { refs: {}, skip: [] },
  migrations: { path: "prisma/migrations", source: "detected", value: "Prisma" },
  pgTools: { source: "found", value: [16, 18] },
  problem: null,
  project: "shop",
  projectMerge: { refs: {}, skip: [] },
  refused: null,
  saved: true,
  server: { source: "saved", value: "localhost:5432", version: 18 },
  sharedIds: { source: "default", value: false },
  warnings: [],
};

describe("configLines", () => {
  it("lists every value with where it comes from, and points to init", () => {
    expect(configLines(config, false, "/Users/me")).toEqual([
      "shop  setup saved in .git/branchkit.json",
      "",
      "  Base database     shop_development   saved",
      "  Server            localhost:5432     PostgreSQL 18",
      "  Env file          .env.local         saved, in each worktree",
      "  Variable          DATABASE_URL       saved",
      "  Migrations        Prisma             found in prisma/migrations",
      "  pg tools          16, 18             found on this machine",
      "  Remote hosts      refused            default",
      "  Branch databases  shop_dev_<branch>  from the base's name",
      "  Auto-prune        off                default",
      "  Ids of new rows   per database       default",
      "",
      "Change any of these with: branchkit init",
    ]);
  });

  it("lists what merge remembers as it was typed, and how to end that", () => {
    const merge = { refs: { "activity.order_id": "orders" }, skip: ["audit", "it's"] };
    expect(configLines({ ...config, merge }, false, "/Users/me").slice(-6)).toEqual([
      "Every merge has these flags, until branchkit config --forget <table or column>:",
      "  --skip audit",
      String.raw`  --skip 'it'\''s'`,
      "  --ref activity.order_id=orders",
      "",
      "Change any of these with: branchkit init",
    ]);
  });

  it("says what is from the project's file, and what in it does nothing", () => {
    const merge = { refs: { "activity.order_id": "orders" }, skip: ["audit", "sessions"] };
    const lines = configLines(
      {
        ...config,
        envFile: { source: "project", value: "apps/web/.env" },
        envKey: { source: "project", value: "POSTGRES_URL" },
        merge,
        migrations: { path: "db/migrations", source: "project", value: "Prisma" },
        projectMerge: { refs: merge.refs, skip: ["audit"] },
        warnings: ["url in branchkit.json does nothing"],
      },
      false,
      "/Users/me"
    );
    expect(lines).toEqual(
      expect.arrayContaining([
        "  Env file          apps/web/.env      from branchkit.json",
        "  Variable          POSTGRES_URL       from branchkit.json",
        "  Migrations        Prisma             in db/migrations, from branchkit.json",
      ])
    );
    expect(lines.slice(-9)).toEqual([
      "Every merge has these flags, from branchkit.json:",
      "  --skip audit",
      "  --ref activity.order_id=orders",
      "",
      "Every merge has these flags, until branchkit config --forget <table or column>:",
      "  --skip sessions",
      "",
      "! url in branchkit.json does nothing",
      "Change any of these with: branchkit init",
    ]);
  });

  it("names the settings file in full from a linked worktree, where .git is no folder", () => {
    expect(configLines(config, false, "/Users/me", false)[0]).toBe("shop  setup saved in ~/code/shop/.git/branchkit.json");
  });

  it("says what is detected without a saved setup, what is missing, and which $DATABASE_URL lost", () => {
    const lines = configLines(
      {
        ...config,
        allowRemote: { source: "flag", value: true },
        ignoredEnv: "shop_test",
        migrations: null,
        pgTools: { source: "found", value: [] },
        server: { source: "saved", value: "localhost:5432", version: null },
      },
      false,
      "/Users/me"
    );
    const detected = configLines({ ...config, base: null, branchDatabases: null, saved: false, server: null }, false, "/Users/me");
    // Rows without a value are left out, not shown empty.
    const names = detected.slice(2, -2).map((line) => line.trim().split(/ {2,}/)[0]);
    expect(names).toEqual([
      "Base database",
      "Env file",
      "Variable",
      "Migrations",
      "pg tools",
      "Remote hosts",
      "Auto-prune",
      "Ids of new rows",
    ]);

    expect(lines).toContain("  Server            localhost:5432     not reachable right now");
    expect(lines).toContain("  Migrations        none found");
    expect(lines).toContain("  pg tools          none found         found on this machine");
    expect(lines).toContain("  Remote hosts      allowed            from --allow-remote");
    expect(configLines({ ...config, pgTools: { source: "own", value: [19] } }, false, "/Users/me")).toContain(
      "  pg tools          19                 inside Branchkit"
    );
    expect(lines).toContain("! $DATABASE_URL names shop_test: ignored, the saved setup wins");
    // The source that wins is named as the table names it.
    const byFlag = configLines({ ...config, base: { source: "flag", value: "shop" }, ignoredEnv: "shop_test" }, false, "/Users/me");
    expect(byFlag).toContain("! $DATABASE_URL names shop_test: ignored, --url wins");
    expect(detected[0]).toBe("shop  no setup saved: this is what the commands detect");
    expect(detected).toContain("  Base database     not found     run `branchkit init`");
    expect(detected.at(-1)).toBe("Save and change these with: branchkit init");
  });
});

describe("config", () => {
  let repo: string;

  beforeAll(() => {
    repo = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-config-")));
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    // Nothing listens on port 1: the verb has to answer without a server.
    writeFileSync(join(repo, ".env"), "DATABASE_URL=postgres://me:s3cret@localhost:1/shop_development\n");
    vi.stubEnv("DATABASE_URL", "");
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    rmSync(repo, { force: true, recursive: true });
  });

  const run = async (...argv: string[]): Promise<{ code: number; out: string }> => {
    const out: string[] = [];
    const code = await runCli(["--worktree", repo, ...argv], {
      color: false,
      confirm: () => Promise.resolve(false),
      err: (line) => out.push(line),
      out: (line) => out.push(line),
    });
    return { code, out: out.join("\n") };
  };

  it("lists what is there without a connection string, and says how to give one", async () => {
    const bare = join(repo, "bare");
    execFileSync("git", ["init", "-q", "-b", "main", bare]);
    const migration = join(bare, "prisma", "migrations", "20260101000000_init");
    mkdirSync(migration, { recursive: true });
    writeFileSync(join(migration, "migration.sql"), "");
    try {
      const { code, out } = await run("config", "--worktree", bare);
      expect(code).toBe(0);
      expect(out).toMatch(/Base database +not found +run `branchkit init`/);
      expect(JSON.parse((await run("config", "--json", "--worktree", bare)).out)).toMatchObject({
        base: null,
        branchDatabases: null,
        envFile: { source: "detected", value: ".env.local" },
        ignoredEnv: null,
        migrations: { path: "prisma/migrations", source: "detected", value: "Prisma" },
        refused: null,
        server: null,
      });
    } finally {
      rmSync(bare, { recursive: true });
    }
  });

  it("does not contact a host the commands refuse", async () => {
    // A resolvable name would be looked up and connected to; the guard has to stop that first.
    const { code, out } = await run("--url", "postgres://me:s3cret@db.example.com:5432/production", "config");

    expect(code).toBe(0);
    expect(out).toMatch(/Base database +production +from --url/);
    expect(out).toMatch(/Server +db\.example\.com:5432 +not contacted/);
    expect(out).toContain("✗ the connection string points at a remote host");
    expect(out).not.toContain("s3cret");
  });

  it("takes back what merge remembers, by the name of its table or column", async () => {
    const file = join(repo, ".git", "branchkit.json");
    const refs = { "activity.order_id": "orders", "note.item_id": "item" };
    const url = "postgres://localhost:1/shop_development";
    const refusal = (text: string) => ({ code: 2, out: `error: ${text}. Nothing was changed` });
    expect(await run("config", "--forget", "audit")).toEqual(refusal("merge remembers nothing of audit"));
    try {
      writeSettings(file, { envKey: "DB_URL", merge: { refs, skip: ["audit", "sessions"] }, url });
      expect(await run("config", "--forget", "audit,orders", "--forget", "users")).toEqual(
        refusal("merge remembers nothing of orders, users, only of audit, sessions, activity.order_id, note.item_id")
      );
      const { code, out } = await run("config", "--json", "--forget", "audit,activity.order_id");
      expect({ code, merge: (JSON.parse(out) as Config).merge }).toEqual({
        code: 0,
        merge: { refs: { "note.item_id": "item" }, skip: ["sessions"] },
      });
      expect((await run("config", "--forget", "note.item_id", "--forget", "sessions")).out).not.toContain("Every merge");
      // The rest of the setup stays.
      expect(readSettings(file)).toMatchObject({ envKey: "DB_URL", merge: undefined, url });
    } finally {
      rmSync(file);
    }
  });

  it("keeps whether branches share the base's ids, and needs a saved setup for that", async () => {
    const file = join(repo, ".git", "branchkit.json");
    const url = "postgres://127.0.0.1:1/shop_development";
    expect(await run("config", "--shared-ids", "on")).toEqual({
      code: 2,
      out: "error: there is no saved setup to keep this in. Run `branchkit init` first",
    });
    try {
      writeSettings(file, { envKey: "DB_URL", url });
      expect((await run("config")).out).toMatch(/Ids of new rows +per database +default/);
      const { out } = await run("config", "--shared-ids", "on");
      expect(out).toContain("note: this is experimental, and for the branch databases that you make from now on.");
      expect(out).toMatch(/Ids of new rows +shared \(experimental\) +saved/);
      expect(readSettings(file)).toMatchObject({ envKey: "DB_URL", sharedIds: true, url });
      expect((await run("config", "--shared-ids", "off")).out).toMatch(/Ids of new rows +per database +saved/);
      expect(readSettings(file)?.sharedIds).toBe(false);
    } finally {
      rmSync(file);
    }
  });

  it("keeps whether `new` drops what is left over, and needs a saved setup for that", async () => {
    const file = join(repo, ".git", "branchkit.json");
    expect((await run("config", "--auto-prune", "on")).code).toBe(2);
    try {
      writeSettings(file, { envKey: "DB_URL", sharedIds: true, url: "postgres://127.0.0.1:1/shop_development" });
      expect((await run("config")).out).toMatch(/Auto-prune +off +default/);
      expect((await run("config", "--auto-prune", "on")).out).toMatch(/Auto-prune +after 7 days +saved/);
      expect(readSettings(file)).toMatchObject({ autoPrune: true, envKey: "DB_URL", sharedIds: true });
      expect((await run("config", "--auto-prune", "off")).out).toMatch(/Auto-prune +off +saved/);
      expect(readSettings(file)?.autoPrune).toBe(false);
    } finally {
      rmSync(file);
    }
  });

  it("says of each value whether it is saved, asked for now, or found", async () => {
    const file = join(repo, ".git", "branchkit.json");
    const url = "postgres://db.example.com:1/shop_development";
    const json = async (...argv: string[]): Promise<Config> => JSON.parse((await run("config", "--json", ...argv)).out) as Config;
    const sources = ({ allowRemote, base, envFile, envKey, pgTools }: Config): unknown[] =>
      [allowRemote, base, envFile, envKey, pgTools].map((value) => value?.source);
    vi.stubEnv("BRANCHKIT_PG_DIR", "/opt/pg");
    try {
      writeSettings(file, { allowRemote: true, envFile: ".env.mine", envKey: "DB_URL", pgBinDir: "/opt/tools", url });
      const asSaved = await json();
      expect(sources(asSaved)).toEqual(["saved", "saved", "saved", "saved", "env"]);
      expect(asSaved).toMatchObject({
        allowRemote: { value: true },
        envFile: { value: ".env.mine" },
        envKey: { value: "DB_URL" },
        refused: null,
      });
      vi.stubEnv("BRANCHKIT_PG_DIR", "");
      expect(sources(await json("--allow-remote", "--url", url))).toEqual(["flag", "flag", "saved", "saved", "saved"]);
      // That the saved server may be on another machine says nothing of the one that is asked for now.
      const other = await json("--url", url);
      expect([other.allowRemote, other.refused]).toEqual([{ source: "default", value: false }, expect.stringContaining("remote host")]);
      const { out } = await run("config");
      expect(out).toMatch(/Remote hosts +allowed +saved/);
      expect(out).toMatch(/Env file +\.env\.mine +saved, in each worktree/);
    } finally {
      rmSync(file);
      vi.stubEnv("BRANCHKIT_PG_DIR", undefined);
    }
  });

  it("says that the Postgres tools are the ones inside Branchkit, unless others were chosen", async () => {
    const pgTools = async (url: string): Promise<unknown> =>
      (JSON.parse((await run("config", "--json", "--url", url)).out) as Config).pgTools;
    vi.stubEnv("XDG_CACHE_HOME", join(repo, "cache"));
    const inside = fakeTools(join(repo, "inside"), 98);
    setOwnTools({ id: "a", pg_dump: join(inside, "pg_dump"), pg_restore: join(inside, "pg_restore") });
    try {
      expect(await pgTools("postgres://localhost:1/shop")).toEqual({ source: "own", value: [98] });
      // Those can't encrypt.
      expect(await pgTools("postgres://localhost:1/shop?sslmode=require")).toMatchObject({ source: "found" });
      vi.stubEnv("BRANCHKIT_PG_DIR", "/opt/pg");
      expect(await pgTools("postgres://localhost:1/shop")).toMatchObject({ source: "env" });
    } finally {
      setOwnTools(null);
      vi.unstubAllEnvs();
    }
  });

  it.each([
    ["mysql://localhost:1/shop", "must be a postgres:// URL"],
    ["postgres://%zz@localhost:1/shop", "write a % in its user, password or parameters as %25"],
  ])("shows the rest of the setup too when it can't use %s, and says why", async (url, why) => {
    const { code, out } = await run("config", "--json", "--url", url);
    expect(code).toBe(0);
    expect(JSON.parse(out)).toMatchObject({
      envFile: { source: "detected", value: ".env.local" },
      refused: expect.stringContaining(why),
    });
  });

  it("names the database of a $DATABASE_URL that the saved setup overrules, only when that is another one", async () => {
    const file = join(repo, ".git", "branchkit.json");
    const ignored = async (database: string): Promise<unknown> => {
      vi.stubEnv("DATABASE_URL", `postgres://localhost:1/${database}`);
      return (JSON.parse((await run("config", "--json")).out) as Config).ignoredEnv;
    };
    try {
      writeSettings(file, { envFile: ".env", envKey: "DATABASE_URL", url: "postgres://localhost:1/shop_development" });
      expect([await ignored("other"), await ignored("shop_development")]).toEqual(["other", null]);
      expect((await run("config")).out).toContain("  setup saved in .git/branchkit.json\n");
    } finally {
      rmSync(file);
      vi.stubEnv("DATABASE_URL", "");
    }
  });

  it("says why a saved setup can't be read, and what is used without it", async () => {
    const file = join(repo, ".git", "branchkit.json");
    writeFileSync(file, "{");
    try {
      const { code, out } = await run("config");
      expect(code).toBe(0);
      expect(out).toContain("the setup can't be read");
      expect(out).toContain(`✗ the saved setup in ${file} is not valid (not JSON)`);
      expect(out).toMatch(/Base database +shop_development +from your env file/);
    } finally {
      rmSync(file);
    }
  });

  it("goes by the project's file, and shows the rest when that can't be read", async () => {
    const file = join(repo, "branchkit.json");
    const json = async (): Promise<Config> => JSON.parse((await run("config", "--json")).out) as Config;
    writeFileSync(join(repo, ".env.shared"), "POSTGRES_URL=postgres://me:s3cret@localhost:1/shared\n");
    try {
      writeFileSync(
        file,
        JSON.stringify({ envFile: ".env.shared", envKey: "POSTGRES_URL", merge: { skip: ["audit"] }, migrations: "db", url: "x" })
      );
      expect(await json()).toMatchObject({
        base: { source: "dotenv", value: "shared" },
        envFile: { source: "project", value: ".env.shared" },
        envKey: { source: "project", value: "POSTGRES_URL" },
        merge: { refs: {}, skip: ["audit"] },
        migrations: null,
        problem: null,
        projectMerge: { refs: {}, skip: ["audit"] },
        saved: false,
        warnings: [
          `url in ${file} does nothing: everyone sets that for themselves, with \`branchkit init\` or \`branchkit config\``,
          "there are no Prisma or Drizzle migrations for Postgres in db, which branchkit.json names as their folder",
        ],
      });
      mkdirSync(join(repo, "db", "drizzle", "meta"), { recursive: true });
      writeFileSync(join(repo, "db", "drizzle", "meta", "_journal.json"), "{}");
      expect((await json()).migrations).toEqual({ path: "db/drizzle", source: "project", value: "Drizzle" });

      writeFileSync(file, "{");
      const { code, out } = await run("config");
      expect(code).toBe(0);
      expect(out).toContain("the setup can't be read");
      expect(out).toContain(`✗ ${file} is not valid JSON`);
      expect(out).toMatch(/Base database +shop_development +from your env file/);
    } finally {
      rmSync(file);
      rmSync(join(repo, "db"), { recursive: true });
      rmSync(join(repo, ".env.shared"));
    }
  });

  it("puts what a team can share in the project's file, and leaves the saved setup as it is", async () => {
    const [file, saved] = [join(repo, "branchkit.json"), join(repo, ".git", "branchkit.json")];
    const url = "postgres://localhost:1/shop_development";
    const shared = (): unknown => JSON.parse(readFileSync(file, "utf8"));
    const nothing = { code: 2, out: expect.stringMatching(/^error: there is nothing to share: your team already has /) };
    const own = {
      autoPrune: true,
      envFile: ".env.mine",
      envKey: "DB_URL",
      merge: { refs: { "note.item_id": "item" }, skip: ["audit"] },
      url,
    };
    try {
      expect((await run("config", "--share")).out).toBe(
        "error: there is nothing to share yet. Run `branchkit init` first, which saves a setup"
      );
      writeSettings(saved, { envKey: "DATABASE_URL", url });
      expect(await run("config", "--share")).toEqual(nothing);

      writeSettings(saved, { envKey: "NODE_OPTIONS", url });
      expect((await run("config", "--share")).out).toContain("error: envKey in branchkit.json is NODE_OPTIONS, which has no word");
      expect(existsSync(file)).toBe(false);

      // Through a link, the password in the saved setup would end up in a file to commit.
      symlinkSync(join(".git", "branchkit.json"), file);
      writeSettings(saved, own);
      expect(await run("config", "--share")).toEqual({
        code: 2,
        out: `error: ${file} is a link: it has to be a file of the project itself`,
      });
      expect(lstatSync(file).isSymbolicLink()).toBe(true);
      rmSync(file);

      const before = readFileSync(saved, "utf8");
      const first = await run("config", "--share");
      expect(first.code).toBe(0);
      expect(first.out).toContain(
        "note: branchkit.json now has envKey, envFile, merge. Commit it, and everyone who works on this project has the same"
      );
      expect(first.out).toContain("note: add .env.mine to .gitignore too.");
      expect(first.out).toMatch(/Variable +DB_URL +from branchkit\.json/);
      expect(shared()).toEqual({ envFile: ".env.mine", envKey: "DB_URL", merge: own.merge });
      expect(readFileSync(saved, "utf8")).toBe(before);
      expect(await run("config", "--share")).toEqual(nothing);

      // Only what the project does not say yet is added, to what is there.
      writeFileSync(file, JSON.stringify({ envKey: "TEAM_URL", later: 1, merge: { skip: ["sessions"] } }));
      writeFileSync(join(repo, ".gitignore"), ".env*\n");
      const second = await run("config", "--share", "--json");
      expect(second.out).toContain("note: branchkit.json now has envFile, merge.");
      expect(second.out).not.toContain(".gitignore");
      expect(shared()).toEqual({
        envFile: ".env.mine",
        envKey: "TEAM_URL",
        later: 1,
        merge: { refs: { "note.item_id": "item" }, skip: ["sessions", "audit"] },
      });
    } finally {
      rmSync(file, { force: true });
      rmSync(saved, { force: true });
      rmSync(join(repo, ".gitignore"), { force: true });
    }
  });

  it("has nowhere to share it in a bare repository", async () => {
    const bare = join(repo, "bare.git");
    execFileSync("git", ["init", "-q", "--bare", bare]);
    try {
      writeSettings(join(bare, "branchkit.json"), { envKey: "DB_URL", url: "postgres://localhost:1/shop_development" });
      expect(await run("config", "--share", "--worktree", bare)).toEqual({
        code: 2,
        out: "error: a bare repository has no files to commit. Run this in one of its worktrees",
      });
    } finally {
      rmSync(bare, { recursive: true });
    }
  });

  it("forgets only what is saved here, and says what the project's file still has", async () => {
    const [file, saved] = [join(repo, "branchkit.json"), join(repo, ".git", "branchkit.json")];
    try {
      writeFileSync(file, JSON.stringify({ merge: { refs: { "note.item_id": "item" }, skip: ["audit"] } }));
      writeSettings(saved, { envKey: "DB_URL", merge: { refs: {}, skip: ["audit", "log"] }, url: "postgres://localhost:1/shop" });
      expect(await run("config", "--forget", "log,note.item_id")).toEqual({
        code: 2,
        out: "error: note.item_id: that is in the project's branchkit.json. Take it out there, for everyone. Nothing was changed",
      });
      const { code, out } = await run("config", "--forget", "audit");
      expect(code).toBe(0);
      expect(out).toContain("note: every merge still goes by audit: the project's branchkit.json has it too");
      expect(readSettings(saved)?.merge).toEqual({ refs: {}, skip: ["log"] });
    } finally {
      rmSync(file);
      rmSync(saved);
    }
  });

  it("looks no further when $DATABASE_URL, which is asked whose it is, can't be reached", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://localhost:1/other");
    try {
      expect(JSON.parse((await run("config", "--json")).out)).toMatchObject({ base: { source: "env", value: "other" }, ignoredEnv: null });
    } finally {
      vi.stubEnv("DATABASE_URL", "");
    }
  });

  it("answers with the server down and nothing saved, and never prints the password", async () => {
    const human = await run("config");
    const json = await run("config", "--json");

    expect([human.code, json.code]).toEqual([0, 0]);
    expect(human.out).toContain("no setup saved: this is what the commands detect");
    expect(human.out).toMatch(/Base database +shop_development +from your env file/);
    expect(human.out).toMatch(/Server +localhost:1 +not reachable right now/);
    expect(human.out).toMatch(/Env file +\.env +detected in this worktree/);
    expect(human.out).toMatch(/Migrations +none found/);
    expect(JSON.parse(json.out)).toMatchObject({
      base: { source: "dotenv", value: "shop_development" },
      branchDatabases: "shop_dev_<branch>",
      // Where the primary checkout has it, which is where `new` changes it.
      envFile: { source: "detected", value: ".env" },
      envKey: { source: "default", value: "DATABASE_URL" },
      file: join(repo, ".git", "branchkit.json"),
      migrations: null,
      saved: false,
      server: { value: "localhost:1", version: null },
    });
    expect(`${human.out}${json.out}`).not.toContain("s3cret");
  });
});

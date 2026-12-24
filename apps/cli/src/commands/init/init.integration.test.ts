/**
 * The guided setup where things are not in place: no connection string, no usable tools, a server that refuses. With a
 * real Postgres of its own (testcontainers) and real git worktrees. Needs Docker and pg_dump/pg_restore on PATH; skips
 * (never fails) without them.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { startPostgres } from "@branchkit/core/testing/postgres-container";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { defaultIo, runCli } from "../../program";
import { type FakeTty, fakeTty } from "../../testing/fake-tty";
import { clear, guided, key, type } from "../../testing/guided";
import { programsIn } from "../../testing/on-path";
import { systemPgMajor } from "../../testing/system-pg";
import { needsInit } from "./init";
import { Setup } from "./setup";

const machine = vi.hoisted(() => ({ hasTools: true, port: "1" }));
/** The versioned installs of the tools on this machine, which are found without PATH. */
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const isHidden = (path: unknown): boolean => !machine.hasTools && /^\/(?:opt\/homebrew|usr|Applications)\//.test(String(path));
  return {
    ...fs,
    existsSync: (path: string) => !isHidden(path) && fs.existsSync(path),
    readdirSync: (path: string) => (isHidden(path) ? [] : fs.readdirSync(path)),
  };
});
/** The server on the usual port of this machine is the one of this test. */
vi.mock("@branchkit/node/pg-client", async (original) => {
  const client = await original<typeof import("@branchkit/node/pg-client")>();
  return {
    ...client,
    createConnector: (...[url, options]: Parameters<typeof client.createConnector>) =>
      client.createConnector(url.replace("localhost:5432", `localhost:${machine.port}`), options),
  };
});

const major = systemPgMajor();
const suite = major === null ? describe.skip : describe;

suite("the setup against a real Postgres", () => {
  let container: StartedPostgreSqlContainer;
  let tmp: string;
  let repo: string;
  let feature: string;
  let tty: FakeTty | undefined;

  function uriFor(db: string, user?: { name: string; password: string }): string {
    const url = new URL(container.getConnectionUri());
    url.pathname = `/${db}`;
    url.username = user?.name ?? url.username;
    url.password = user?.password ?? url.password;
    return url.toString();
  }
  async function sql(db: string, text: string): Promise<Record<string, unknown>[]> {
    const client = new Client({ connectionString: uriFor(db) });
    await client.connect();
    try {
      return (await client.query(text)).rows as Record<string, unknown>[];
    } finally {
      await client.end();
    }
  }
  const dbNames = async (): Promise<string[]> =>
    (await sql("postgres", "SELECT datname FROM pg_database")).map((row) => String(row.datname));
  const git = (...args: string[]): string => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  const settingsFile = (): string => join(repo, ".git", "branchkit.json");
  const settings = (): Record<string, unknown> => JSON.parse(readFileSync(settingsFile(), "utf8")) as Record<string, unknown>;

  /** The CLI off a terminal. */
  async function cli(...argv: string[]): Promise<{ code: number; err: string; out: string }> {
    const [err, out]: [string[], string[]] = [[], []];
    const io = {
      color: false,
      confirm: () => Promise.resolve(false),
      err: (line: string) => err.push(line),
      out: (line: string) => out.push(line),
    };
    return { code: await runCli([...argv, "--worktree", feature], io), err: err.join("\n"), out: out.join("\n") };
  }

  /** Have only what `dir` has, and git: no other tools, wherever they are installed. */
  function onlyToolsIn(dir: string): void {
    machine.hasTools = false;
    vi.stubEnv("PATH", `${dir}:/usr/bin:/bin`);
  }
  const versionTool = (version: number): Record<string, string> => ({
    pg_dump: `echo "pg_dump (PostgreSQL) ${version}.1"`,
    pg_restore: "cat > /dev/null",
  });
  const installed = dirname(realpathSync(execFileSync("sh", ["-c", "command -v pg_dump"], { encoding: "utf8" }).trim()));
  /** The real tools, in a folder where nothing looks by itself. */
  const realTools = (): string => {
    const bin = join(tmp, "pg", "bin");
    mkdirSync(bin, { recursive: true });
    for (const tool of ["pg_dump", "pg_restore"]) {
      symlinkSync(join(installed, tool), join(bin, tool));
    }
    return bin;
  };

  beforeAll(async () => {
    container = await startPostgres(major as number);
    await sql("postgres", 'CREATE DATABASE "shop"');
    await sql("shop", "CREATE TABLE item (id int); INSERT INTO item VALUES (1), (2);");
    await sql("postgres", "DROP DATABASE test");
    await sql("postgres", `CREATE ROLE postgres LOGIN SUPERUSER PASSWORD '${container.getPassword()}'`);
  }, 180_000);
  afterAll(async () => {
    await container?.stop();
  });

  beforeEach(() => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-init-")));
    repo = join(tmp, "repo");
    feature = join(tmp, "feature");
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    writeFileSync(join(repo, ".gitignore"), ".env*\n");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
    git("worktree", "add", "-q", "-b", "feature", feature);
    for (const name of ["DATABASE_URL", "BRANCHKIT_PG_DIR", "CODEX_HOME"]) {
      vi.stubEnv(name, "");
    }
    vi.stubEnv("XDG_CACHE_HOME", join(tmp, "cache"));
    vi.stubEnv("HOME", join(tmp, "home"));
    machine.port = "1";
  });
  afterEach(async () => {
    tty?.restore();
    tty = undefined;
    machine.hasTools = true;
    vi.unstubAllEnvs();
    rmSync(tmp, { force: true, recursive: true });
    for (const name of (await dbNames()).filter((db) => db.startsWith("shop_") || db.startsWith("other"))) {
      await sql("postgres", `DROP DATABASE "${name}" WITH (FORCE)`);
    }
  });

  /** Past the offers for coding agents. */
  const skipAgents = key("down", "down", "return");

  describe("without a connection string", () => {
    it("finds the server on the usual port, with the user Postgres itself makes when yours has no access", async () => {
      machine.port = new URL(container.getConnectionUri()).port;
      vi.stubEnv("PGPASSWORD", container.getPassword());
      const { frames, saved } = await guided(
        [...key("return", "return", "return"), ...skipAgents],
        { worktree: feature },
        { snapshot: false }
      );

      const list = frames.find((frame) => frame.includes("Which database do your branches start from?")) ?? "";
      expect(list).toContain(`PostgreSQL ${major} on localhost:5432`);
      expect(list).toMatch(/❯ shop +[\d.]+ MB, 1 table\b/);
      expect(saved).toBe(true);
      expect(settings()).toMatchObject({ url: "postgres://postgres@localhost:5432/shop" });
    });

    it("asks for a URL when there is none there either, and says what is wrong with each until one works", async () => {
      const { frames, saved } = await guided(
        [
          ...key("return"),
          // It starts with where a server usually is.
          ...key("return"),
          clear,
          ...key("return"),
          ...type("postgres://db.example.com/"),
          ...key("return"),
          clear,
          ...type("shop"),
          ...key("return"),
          clear,
          ...type(uriFor("shop")),
          ...key("return", "return"),
          ...skipAgents,
        ],
        { worktree: feature },
        { snapshot: false }
      );

      const drawn = frames.join("");
      expect(frames.find((frame) => frame.includes("Base database URL"))).toContain("postgres://localhost:5432/ ");
      expect(drawn).toContain("Could not connect to Postgres at localhost:1");
      expect(drawn).toContain("Type a value, or press Esc to go back.");
      expect(drawn).toContain("remote host");
      expect(drawn).toContain("connection string must be a postgres:// URL");
      expect(saved).toBe(true);
      expect(settings()).toMatchObject({ url: uriFor("shop") });
    });

    it("can be left at every question, with nothing saved", async () => {
      const { err, frames, outcome } = await guided(key("return", "escape", "e", "return", "escape", "escape", "q"), { worktree: feature });

      expect(frames.filter((frame) => frame.includes("Base database URL"))).toHaveLength(2);
      expect(frames.find((frame) => frame.includes("What do you want to change?"))).toMatch(/Base database +not found/);
      expect(err).toEqual(["nothing saved — run `branchkit init` to set this repo up"]);
      expect(outcome).toBe("skipped");
      expect(existsSync(settingsFile())).toBe(false);
      expect(await cli("init")).toEqual({
        code: 2,
        err: "error: no base database found — pass --url postgres://user:password@localhost:5432/database",
        out: "",
      });
    });
  });

  it("waits for a server that has no database for a base yet", async () => {
    const bare = await startPostgres(major as number);
    const url = new URL(bare.getConnectionUri());
    url.pathname = "/";
    try {
      const client = new Client({ connectionString: bare.getConnectionUri().replace(/\/test$/, "/postgres") });
      await client.connect();
      await client.query("DROP DATABASE test");
      const { frames } = await guided([...key("return"), clear, ...type(url.toString()), ...key("return", "escape", "q")], {
        worktree: feature,
      });
      await client.end();
      expect(frames.join("")).toContain(
        "No database on this server can be a base yet. Create your app's database first, then name it in the URL."
      );
    } finally {
      await bare.stop();
    }
  }, 60_000);

  it("keeps the base when a switch to a typed one is cancelled, and asks again", async () => {
    await sql("postgres", 'CREATE DATABASE "other"');
    expect((await cli("init", "--url", uriFor("shop"))).code).toBe(0);
    const { frames, saved } = await guided(
      [
        ...key("e", "return", "down", "down", "return"),
        clear,
        ...type(uriFor("other")),
        ...key("return", "down", "return", "escape", "escape", "q"),
      ],
      { worktree: feature }
    );
    expect(frames.join("")).toContain("This leaves the databases of shop behind");
    expect(frames.filter((frame) => frame.includes("Which database do your branches start from?")).length).toBeGreaterThan(3);
    expect(saved).toBe(false);
    expect(settings()).toMatchObject({ url: uriFor("shop") });
  }, 60_000);

  it("tries the connection again on Enter, for a server or database that was not there yet", async () => {
    const { frames, saved } = await guided(
      [...key("return"), () => sql("postgres", 'CREATE DATABASE "other"'), ...key("return", "return"), ...skipAgents],
      { url: uriFor("other"), worktree: feature },
      { snapshot: false }
    );
    expect(frames.filter((frame) => frame.includes('There is no database "other" on this server.'))).toHaveLength(2);
    expect(saved).toBe(true);
    expect(settings()).toMatchObject({ url: uriFor("other") });
  });

  describe("when the tools that copy a database are missing", () => {
    // An app that is running: without one, Postgres can make the first copy itself.
    let app: Client;
    beforeEach(async () => {
      app = new Client({ connectionString: uriFor("shop") });
      await app.connect();
    });
    afterEach(() => app.end());

    it("installs them on a yes, says why that failed, and builds the snapshot with them the second time", async () => {
      const bin = join(tmp, "bin");
      // Stands in for Homebrew: fails first, and then has the real tools.
      programsIn(bin, {
        brew: `[ "$*" = "install postgresql@${major}" ] || exit 9
if [ ! -e "${tmp}/tried" ]; then touch "${tmp}/tried"; echo "no network"; exit 1; fi
ln -s "${installed}/pg_dump" "${installed}/pg_restore" "${bin}"`,
      });
      onlyToolsIn(bin);
      const { frames, out, saved } = await guided([...key("return"), ...skipAgents, ...key("return", "return")], {
        url: uriFor("shop"),
        worktree: feature,
      });

      const drawn = frames.join("");
      expect(drawn).toContain(`Snapshots need pg_dump and pg_restore ${major}`);
      expect(drawn).toContain(`None found, the server is ${major}.`);
      expect(drawn).toContain(`brew install postgresql@${major} exited with code 1`);
      expect(saved).toBe(true);
      expect(out.join("\n")).toContain("Built the first snapshot, shop_snapshot");
      expect(await sql("shop_snapshot", "SELECT count(*)::int AS count FROM item")).toEqual([{ count: 2 }]);
    }, 60_000);

    it("takes them from a folder, once that has the right version, and remembers it", async () => {
      onlyToolsIn(programsIn(join(tmp, "old"), versionTool(12)));
      const tools = realTools();
      const { frames, out, saved } = await guided(
        [
          ...key("return"),
          ...skipAgents,
          ...key("return"),
          ...type(join(tmp, "nothing")),
          ...key("return"),
          clear,
          ...type(join(tmp, "old")),
          // Backed out, and in again.
          ...key("return", "escape", "return"),
          ...type(dirname(tools)),
          ...key("return"),
        ],
        { url: uriFor("shop"), worktree: feature }
      );

      const drawn = frames.join("");
      expect(drawn).toContain(`Only version 12 found, the server is ${major}.`);
      // Without Homebrew there is nothing that could install them.
      expect(drawn).not.toContain("Install it now");
      expect(drawn).toContain("There is no working pg_dump and pg_restore in that folder.");
      expect(drawn).toContain(`Those are version 12, and the server is ${major}.`);
      expect(saved).toBe(true);
      expect(settings()).toMatchObject({ pgBinDir: tools });
      expect(out.join("\n")).toContain("Built the first snapshot, shop_snapshot");
    }, 60_000);

    it("saves the setup without a snapshot when that is skipped, and off a terminal says what is missing", async () => {
      onlyToolsIn(programsIn(join(tmp, "none"), {}));
      const { out, saved } = await guided([...key("return"), ...skipAgents, ...key("down", "return")], {
        url: uriFor("shop"),
        worktree: feature,
      });
      expect(saved).toBe(true);
      expect(out.join("\n")).not.toContain("snapshot");

      const scripted = await cli("init");
      expect(scripted).toMatchObject({
        code: 0,
        err: expect.stringContaining(`warning: no snapshot built — Postgres ${major} client tools`),
      });
      expect(await dbNames()).not.toContain("shop_snapshot");
    });

    it("changes which ones are used from the menu, and back", async () => {
      onlyToolsIn(programsIn(join(tmp, "old"), versionTool(12)));
      const tools = realTools();
      const toTools = key("e", "down", "down", "down", "return");
      const first = await guided(
        [
          ...toTools,
          ...key("escape", "return", "down", "return", "escape", "return", "down", "return"),
          ...type(tools),
          ...key("return", "return", "return"),
          ...skipAgents,
        ],
        { url: uriFor("shop"), worktree: feature },
        { snapshot: false }
      );
      const menus = first.frames.filter((frame) => frame.includes("What do you want to change?"));
      expect(menus[0]).toMatch(/pg tools +version 12\r?\n/);
      expect(menus.at(-1)).toMatch(new RegExp(`pg tools +version 12, ${major}, with `));
      expect(first.frames.join("")).toContain(`Snapshots need version ${major}, the server's.`);
      expect(settings()).toMatchObject({ pgBinDir: tools });

      // It starts on the one in use.
      const back = await guided([...toTools, ...key("up", "return", "return", "return"), ...skipAgents, ...key("down", "return")], {
        worktree: feature,
      });
      expect(back.saved).toBe(true);
      expect(settings()).not.toHaveProperty("pgBinDir");

      vi.stubEnv("BRANCHKIT_PG_DIR", join(tmp, "own"));
      const own = await guided(key("e", "escape", "q"), { worktree: feature });
      expect(own.frames.join("")).toMatch(/pg tools +from \$BRANCHKIT_PG_DIR/);
    });

    it("keeps the setup when the copy fails, and says how to go on", async () => {
      onlyToolsIn(
        programsIn(join(tmp, "broken"), {
          ...versionTool(major as number),
          pg_dump: `[ "$1" = --version ] || { echo "pg_dump: error: disk full" >&2; exit 1; }\necho "pg_dump (PostgreSQL) ${major}.1"`,
        })
      );
      const failure = "the setup is saved, but building the first snapshot failed: pg_dump exited with code 1";
      await expect(guided([...key("return"), ...skipAgents], { url: uriFor("shop"), worktree: feature })).rejects.toThrow(
        `${failure} — pg_dump: error: disk full — \`branchkit new\` tries it again`
      );
      expect(settings()).toMatchObject({ url: uriFor("shop") });
      // Without a terminal the reason is a line of its own.
      expect(await cli("init")).toEqual({
        code: 1,
        err: `→ refresh shop_snapshot from shop (full copy)\npg_dump: error: disk full\nerror: ${failure} — \`branchkit new\` tries it again`,
        out: "",
      });
    });
  });

  describe("the env file", () => {
    it("has to be another one when git tracks it", async () => {
      writeFileSync(join(feature, ".env.local"), "PORT=3000\n");
      execFileSync("git", ["-C", feature, "add", "-f", ".env.local"]);
      const { frames, saved } = await guided(
        // Backed out once; then the third in the list.
        [...key("return", "escape", "return", "down", "down", "return", "return"), ...skipAgents],
        { url: uriFor("shop"), worktree: feature },
        { envPath: ".env.local", snapshot: false }
      );
      const list = frames.find((frame) => frame.includes("Where should each worktree get its database URL?")) ?? "";
      expect(list).toMatch(/❯ \.env\.local +tracked by git or a link, can't be used/);
      expect(list).toMatch(/\.envrc +for direnv, /);
      expect(saved).toBe(true);
      expect(settings()).toMatchObject({ injection: { targetFile: ".envrc" } });
    });

    it("keeps the old line in a worktree where the new one can't be written", async () => {
      expect((await cli("init", "--url", uriFor("shop"), "--env-path", ".env.local")).code).toBe(0);
      expect((await cli("new")).code).toBe(0);
      const before = readFileSync(join(feature, ".env.local"), "utf8");
      const hotfix = join(tmp, "hotfix");
      git("worktree", "add", "-q", "-b", "hotfix", hotfix);
      writeFileSync(join(feature, ".env.next"), "PORT=3000\n");
      execFileSync("git", ["-C", feature, "add", "-f", ".env.next"]);
      const { out } = await guided([...key("return", "return"), ...skipAgents], { worktree: hotfix }, { envPath: ".env.next" });
      expect(out.join("\n")).toContain("1 worktree kept the old line: the new one could not be written there");
      expect(readFileSync(join(feature, ".env.local"), "utf8")).toBe(before);
      expect(readFileSync(join(feature, ".env.next"), "utf8")).toBe("PORT=3000\n");
    }, 60_000);
  });

  it("leaves the menu about other machines as it was on esc", async () => {
    const { frames } = await guided(key("e", "down", "down", "down", "down", "return", "escape", "escape", "q"), {
      url: uriFor("shop"),
      worktree: feature,
    });
    expect(frames.findLast((frame) => frame.includes("What do you want to change?"))).toMatch(/❯ Remote hosts +refused/);
  });

  it("lists what a user may not look into, without a size or a number of tables", async () => {
    await sql("postgres", 'CREATE DATABASE "other_private"');
    await sql("postgres", 'REVOKE CONNECT ON DATABASE "other_private" FROM PUBLIC');
    await sql("postgres", "CREATE ROLE app LOGIN CREATEDB PASSWORD 'app'");
    try {
      const { frames } = await guided(key("e", "return", "escape", "escape", "q"), {
        url: uriFor("shop", { name: "app", password: "app" }),
        worktree: feature,
      });
      const list = frames.find((frame) => frame.includes("Which database do your branches start from?")) ?? "";
      expect(list).toMatch(/\n {2}other_private *\r?\n/);
      expect(list).toMatch(/❯ shop +[\d.]+ MB, 1 table\b/);
    } finally {
      await sql("postgres", "DROP ROLE app");
    }
  });

  it("starts by itself the first time, on the terminal, and goes on to the databases", async () => {
    writeFileSync(join(repo, ".env"), `DATABASE_URL=${uriFor("shop")}\n`);
    tty = fakeTty({ columns: 120, rows: 40 });
    const globals = { json: false, worktree: feature, yes: false };
    expect([await needsInit(globals), await needsInit({ ...globals, url: "x" }), await needsInit({ ...globals, yes: true })]).toEqual([
      true,
      false,
      false,
    ]);
    const done = runCli(["--worktree", feature], defaultIo());
    const press = async (shown: string, ...keys: string[]): Promise<void> => {
      await vi.waitFor(() => expect(tty?.written()).toContain(shown), { timeout: 20_000 });
      for (const pressed of keys) {
        tty?.type(pressed);
      }
    };
    await press("Use this setup?", "\r");
    await press("Do you use an AI coding agent?", "\u001B[B", "\u001B[B", "\r");
    await press("\u001B[?1049h", "q");
    expect(await done).toBe(0);
    expect(tty.isRaw()).toBe(false);
    expect(tty.written().endsWith("\u001B[?1049l")).toBe(true);
    expect(settings()).toMatchObject({ url: uriFor("shop") });
    expect(await dbNames()).toContain("shop_snapshot");
    expect(await needsInit(globals)).toBe(false);
  }, 60_000);

  it("never saves a base that was not found or can't be used", async () => {
    const setup = await Setup.open({ json: false, worktree: feature, yes: false }, {});
    expect(() => setup.save()).toThrow("no base database chosen");
    const wrong = await Setup.open({ json: false, url: uriFor("nope"), worktree: feature, yes: false }, {});
    expect(() => wrong.save()).toThrow('There is no database "nope" on this server.');
    expect(existsSync(settingsFile())).toBe(false);
  });
});

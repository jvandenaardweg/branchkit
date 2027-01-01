/**
 * The guided setup where things are not in place: no connection string, no usable tools, a server that refuses. With a
 * real Postgres of its own (testcontainers) and real git worktrees. Needs Docker and pg_dump/pg_restore on PATH; skips
 * (never fails) without them.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { isIgnored } from "@branchkit/core/env-injection";
import { startPostgres } from "@branchkit/core/testing/postgres-container";
import { Client } from "pg";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { allowCommands } from "../../agents";
import { setOwnTools } from "../../own-tools";
import { majorOfTool, toolDirsByMajor, versionedBinDirs } from "../../pg-tools";
import { defaultIo, runCli } from "../../program";
import { installSkill } from "../../skill";
import { fakeTools } from "../../testing/fake-tools";
import { type FakeTty, fakeTty } from "../../testing/fake-tty";
import { clear, guided, key, type } from "../../testing/guided";
import { programsIn } from "../../testing/on-path";
import { useServer } from "../../testing/server";
import { systemPgMajor, toolsCanBeMissing } from "../../testing/system-pg";
import { needsInit } from "./init";
import { Setup } from "./setup";

const machine = vi.hoisted(() => ({ hasTools: true, hidesVersion: false, port: "1" }));

vi.mock("node:fs", async (original) => {
  const { withoutInstalls } = await import("../../testing/on-path");

  return withoutInstalls(await original(), () => !machine.hasTools);
});

/** The server on the usual port of this machine is the one of this test. */
vi.mock("@branchkit/node/pg-client", async (original) => {
  const client = await original<typeof import("@branchkit/node/pg-client")>();

  return {
    ...client,
    createConnector: (...[url, options]: Parameters<typeof client.createConnector>) =>
      client.createConnector(url.replace("localhost:5432", `localhost:${machine.port}`), options),
    serverMajorVersion: async (...args: Parameters<typeof client.serverMajorVersion>) =>
      machine.hidesVersion ? null : await client.serverMajorVersion(...args),
  };
});

const major = systemPgMajor();
const suite = major === null ? describe.skip : describe;

suite("the setup against a real Postgres", () => {
  const { sql, uriFor } = useServer(major as number);
  let tmp: string;
  let repo: string;
  let feature: string;
  let tty: FakeTty | undefined;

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

  const onPath = dirname(realpathSync(execFileSync("sh", ["-c", "command -v pg_dump"], { encoding: "utf8" }).trim()));
  // On Debian and Ubuntu that is where their wrapper is, and not the tools.
  const installed = toolDirsByMajor([onPath, ...versionedBinDirs()], majorOfTool).get(major as number) as string;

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
    await sql("postgres", 'CREATE DATABASE "shop"');
    await sql("shop", "CREATE TABLE item (id int); INSERT INTO item VALUES (1), (2);");
    await sql("postgres", "DROP DATABASE test");
    await sql("postgres", `CREATE ROLE postgres LOGIN SUPERUSER PASSWORD '${new URL(uriFor("postgres")).password}'`);
  }, 180_000);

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
    machine.hidesVersion = false;
    vi.unstubAllEnvs();
    rmSync(tmp, { force: true, recursive: true });

    for (const name of (await dbNames()).filter((db) => db.startsWith("shop_") || db.startsWith("other"))) {
      await sql("postgres", `DROP DATABASE "${name}" WITH (FORCE)`);
    }
  });

  /** Have the server on the usual port, with its password at hand. */
  function onUsualPort(): void {
    const { password, port } = new URL(uriFor("postgres"));

    machine.port = port;
    vi.stubEnv("PGPASSWORD", password);
  }

  /** Past the offer: nothing for coding agents. */
  const skipOffers = key("down", "down", "return");

  describe("without a connection string", () => {
    it("finds the server on the usual port, with the user Postgres itself makes when yours has no access", async () => {
      onUsualPort();

      const { frames, saved } = await guided(
        [...key("return", "return", "return"), ...skipOffers],
        { worktree: feature },
        { snapshot: false }
      );

      const list = frames.find((frame) => frame.includes("Which database do your branches start from?")) ?? "";

      expect(list).toContain(`PostgreSQL ${major} on localhost:5432`);
      expect(list).toMatch(/❯ shop +[\d.]+ MB, 1 table\b/);
      expect(saved).toBe(true);
      expect(settings()).toMatchObject({ url: "postgres://postgres@localhost:5432/shop" });
    });

    it("lists the databases with Postgres' own functions, also when the server's database has another with the same name", async () => {
      onUsualPort();
      const other = "public.shobj_description(oid, text)";

      await sql("postgres", `CREATE FUNCTION ${other} RETURNS text LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'not of Postgres'; END $$`);

      try {
        const { frames } = await guided(key("return", "escape", "q"), { worktree: feature });

        expect(frames.join("")).toContain("Which database do your branches start from?");
      } finally {
        await sql("postgres", `DROP FUNCTION ${other}`);
      }
    });

    it("asks for a URL when that server has no database to pick yet", async () => {
      onUsualPort();
      await sql("postgres", "ALTER DATABASE shop ALLOW_CONNECTIONS false");

      try {
        const { frames } = await guided(key("return", "escape", "q"), { worktree: feature });

        expect(frames.join("")).not.toContain("Which database do your branches start from?");
        expect(frames.find((frame) => frame.includes("Base database URL"))).toMatch(/postgres:\/\/\w+@localhost:5432\//);
      } finally {
        await sql("postgres", "ALTER DATABASE shop ALLOW_CONNECTIONS true");
      }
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
          ...skipOffers,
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

    it("goes on to the usual server when none of the databases that the packages name is the one", async () => {
      for (const name of ["shop", "jobs"]) {
        mkdirSync(join(repo, "apps", name), { recursive: true });
        writeFileSync(join(repo, "apps", name, ".env"), `DATABASE_URL=${uriFor(name)}\n`);
      }

      const { frames, saved } = await guided(key("return", "down", "down", "return", "escape", "q"), { worktree: feature });

      expect(frames.find((frame) => frame.includes("name several"))).toMatch(/❯ jobs +localhost:\d+, from apps\/jobs\/\.env/);
      expect(frames.join("")).toContain("Base database URL");
      expect(saved).toBe(false);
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
        ...key("return", "n", "return", "escape", "escape", "q"),
      ],
      { worktree: feature }
    );

    expect(frames.join("")).toContain("Leave the databases of shop behind?");
    expect(frames.filter((frame) => frame.includes("Which database do your branches start from?")).length).toBeGreaterThan(3);
    expect(saved).toBe(false);
    expect(settings()).toMatchObject({ url: uriFor("shop") });
  }, 60_000);

  it("tries the connection again on Enter, for a server or database that was not there yet", async () => {
    const { frames, saved } = await guided(
      [...key("return"), () => sql("postgres", 'CREATE DATABASE "other"'), ...key("return", "return"), ...skipOffers],
      { url: uriFor("other"), worktree: feature },
      { snapshot: false }
    );

    expect(frames.filter((frame) => frame.includes('There is no database "other" on this server.'))).toHaveLength(2);
    expect(saved).toBe(true);
    expect(settings()).toMatchObject({ url: uriFor("other") });
  });

  describe.runIf(toolsCanBeMissing)("when the tools that copy a database are missing", () => {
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

      const { frames, out, saved } = await guided([...key("return"), ...skipOffers, ...key("return", "return")], {
        url: uriFor("shop"),
        worktree: feature,
      });

      const drawn = frames.join("");

      expect(drawn).toContain(`How do you want to get pg_dump and pg_restore ${major} or newer?`);
      expect(drawn).toContain(`None found. The server is ${major}.`);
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
          ...skipOffers,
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

      expect(drawn).toContain(`Only 12 found. The server is ${major}.`);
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

      const { out, saved } = await guided([...key("return"), ...skipOffers, ...key("down", "return")], {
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

    it("names the ones inside Branchkit in the menu, where it has them", async () => {
      const inside = fakeTools(join(tmp, "inside"), 98);

      setOwnTools({ id: "a", pg_dump: join(inside, "pg_dump"), pg_restore: join(inside, "pg_restore") });

      try {
        const { frames } = await guided(key("e", "down", "down", "down", "return", "escape", "escape", "q"), {
          url: uriFor("shop"),
          worktree: feature,
        });

        expect(frames.join("")).toMatch(/The ones inside Branchkit +version 98/);
        expect(frames.join("")).not.toContain("The ones on this machine");
      } finally {
        setOwnTools(null);
      }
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
          ...skipOffers,
        ],
        { url: uriFor("shop"), worktree: feature },
        { snapshot: false }
      );

      const menus = first.frames.filter((frame) => frame.includes("What do you want to change?"));

      expect(menus[0]).toMatch(/pg tools +version 12\r?\n/);
      expect(menus.at(-1)).toMatch(new RegExp(`pg tools +version 12, ${major}, with `));
      expect(first.frames.join("")).toContain(`Snapshots need version ${major}, the server's, or a newer one.`);
      expect(settings()).toMatchObject({ pgBinDir: tools });

      // It starts on the one in use.
      const back = await guided([...toTools, ...key("up", "return", "return", "return"), ...skipOffers, ...key("down", "return")], {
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

      await expect(guided([...key("return"), ...skipOffers], { url: uriFor("shop"), worktree: feature })).rejects.toThrow(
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
        [...key("return", "escape", "return", "down", "down", "return", "return"), ...skipOffers],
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
      const { out } = await guided([...key("return", "return"), ...skipOffers], { worktree: hotfix }, { envPath: ".env.next" });

      expect(out.join("\n")).toContain("1 worktree kept the old line: the new one could not be written there");
      expect(readFileSync(join(feature, ".env.local"), "utf8")).toBe(before);
      expect(readFileSync(join(feature, ".env.next"), "utf8")).toBe("PORT=3000\n");
    }, 60_000);
  });

  /** Edit the comment of a database: what it says about itself. */
  async function editMeta(name: string, fields: Record<string, string | undefined>): Promise<void> {
    const [{ comment }] = await sql(
      "postgres",
      `SELECT shobj_description(oid, 'pg_database') AS comment FROM pg_database WHERE datname = '${name}'`
    );

    await sql(
      "postgres",
      `COMMENT ON DATABASE "${name}" IS '${JSON.stringify({ ...(JSON.parse(String(comment)) as object), ...fields })}'`
    );
  }

  const lastWith = ({ frames }: { frames: string[] }, text: string): string => frames.findLast((frame) => frame.includes(text)) ?? "";
  const save = { url: "", worktree: "" };

  describe("in the menu", () => {
    beforeEach(() => {
      Object.assign(save, { url: uriFor("shop"), worktree: feature });
    });

    it("keeps where the base came from when the same one is picked again", async () => {
      writeFileSync(join(repo, ".env"), `DATABASE_URL=${uriFor("shop")}\n`);
      const { frames } = await guided(key("e", "return", "return", "return", "q"), { worktree: feature });
      const summaries = frames.filter((frame) => frame.includes("Use this setup?")).map((frame) => frame.slice(frame.indexOf("\n")));

      expect(summaries).toHaveLength(2);
      expect(summaries[1]).toBe(summaries[0]);
      expect(summaries[0]).toMatch(/Base database +shop +.*from .env/);
    });

    it("moves with j and k too, and passes over a key that does nothing", async () => {
      const menus = (await guided(key("x", "e", "j", "x", "j", "k", "escape", "q"), save)).frames.filter((frame) =>
        frame.includes("What do you want to change?")
      );

      expect(menus.map((frame) => /❯ (\w+(?: \w+)?)/.exec(frame)?.[1])).toEqual([
        "Base database",
        "Env file",
        "Env file",
        "Variable",
        "Env file",
      ]);
    });

    it("goes back to finding the env file in each worktree", async () => {
      const chosen = await guided(key("e", "down", "return", "up", "up", "up", "up", "return", "return", "q"), save, {
        envPath: ".env.next",
      });

      expect(lastWith(chosen, "Where should each worktree")).toMatch(/❯ Detect it in each worktree +\.env\S* here/);
      expect(chosen.frames.find((frame) => frame.includes("Use this setup?"))).toMatch(/Env file +\.env\.next +in each worktree/);
      expect(lastWith(chosen, "Use this setup?")).toMatch(/Env file +\.env\S* +detected in each worktree/);
    });

    it("keeps the variable's name on esc", async () => {
      const kept = await guided([...key("e", "down", "down", "return"), clear, ...type("DB_URL"), ...key("escape", "escape", "q")], save);

      expect(lastWith(kept, "What do you want to change?")).toMatch(/❯ Variable +DATABASE_URL/);
    });

    it.runIf(toolsCanBeMissing)("sets the tools and other machines without a base too", async () => {
      onlyToolsIn(join(tmp, "none"));
      const keys = key("e", "down", "down", "down", "return", "down", "return");

      const all = await guided([...keys, ...type(realTools()), ...key("return", "up", "return", "y", "return", "escape", "q")], {
        worktree: feature,
      });

      const menus = all.frames.filter((frame) => frame.includes("What do you want to change?"));

      expect(menus[0]).toMatch(/Base database +not found/);
      expect(menus[0]).toMatch(/pg tools +none found/);
      expect(menus[0]).toMatch(/Remote hosts +refused/);
      const tools = lastWith(all, "Which pg_dump and pg_restore?");

      expect(tools).toMatch(/The ones on this machine +none found/);
      expect(tools).not.toContain("Snapshots need version");
      expect(menus.at(-1)).toMatch(new RegExp(`pg tools +version ${major}, with .*pg/bin`));
      expect(menus.at(-1)).toMatch(/Remote hosts +allowed/);
      const remote = lastWith(all, "May the base database be on another machine?");

      expect(remote).toContain("Allow it only for a server whose data you can lose.");
      expect(all.saved).toBe(false);
    });
  });

  it("goes on without the version of a server that does not tell it", async () => {
    machine.hidesVersion = true;

    const { frames } = await guided(key("e", "return", "escape", "down", "down", "down", "return", "escape", "escape", "q"), {
      url: uriFor("shop"),
      worktree: feature,
    });

    expect(frames[0]).toMatch(/Base database +shop/);
    expect(frames[0]).not.toMatch(/Server +PostgreSQL/);
    expect(frames.find((frame) => frame.includes("Which database do your branches start from?"))).toMatch(/\n.*Postgres on localhost:\d+/);
    expect(frames.find((frame) => frame.includes("Which pg_dump and pg_restore?"))).not.toContain("Snapshots need version");
  });

  it("says in the summary what can't be right, and which migrations it found", async () => {
    mkdirSync(join(repo, "prisma", "migrations", "20260101000000_init"), { recursive: true });
    writeFileSync(join(repo, "prisma", "migrations", "20260101000000_init", "migration.sql"), "");
    const { frames } = await guided(key("q"), { url: "nonsense", worktree: feature }, { envPath: "../elsewhere/.env" });

    expect(frames[0]).toMatch(/Base database +\(no database\)/);
    expect(frames[0]).toMatch(/✗ .*connection string/);
    expect(frames[0]).toMatch(/Migrations +Prisma +prisma\/migrations/);
    expect(frames[0]).toMatch(/Env file +\.\.\/elsewhere\/\.env[^\n]*\n +✗ /);
  });

  it("takes the server's own database when an app keeps its tables there", async () => {
    await sql("postgres", "CREATE TABLE kept (id int)");

    try {
      const { code, err, out } = await cli("init", "--url", uriFor("postgres"), "--no-snapshot", "--json");

      expect(code, err).toBe(0);
      expect(JSON.parse(out)).toMatchObject({ base: "postgres", snapshotBuilt: false });
    } finally {
      await sql("postgres", "DROP TABLE kept");
    }
  });

  it("finds the env file itself where a setup written by hand does not say which", async () => {
    writeFileSync(settingsFile(), JSON.stringify({ injection: { autoDetect: true, key: "DB_URL", mode: "file" }, url: uriFor("shop") }));
    const setup = await Setup.open({ json: false, worktree: feature, yes: false }, {});

    expect(setup.draft).toMatchObject({ base: { name: "shop", source: "saved" }, envFile: null, envKey: "DB_URL" });
  });

  describe("the base it starts with", () => {
    const opened = async (url?: string): Promise<Setup["draft"]["base"]> =>
      (await Setup.open({ json: false, url, worktree: feature, yes: false }, {})).draft.base;

    it("is not the branch database a shell still has, also when that is not there", async () => {
      writeFileSync(join(repo, ".env"), `DATABASE_URL=${uriFor("shop")}\n`);
      vi.stubEnv("DATABASE_URL", uriFor("shop_dev_feature"));
      expect(await opened()).toMatchObject({ name: "shop", problem: null, source: "dotenv" });
      expect((await cli("init", "--url", uriFor("shop"))).code).toBe(0);
      expect((await cli("new", "--yes", "--url", uriFor("shop"))).code).toBe(0);
      rmSync(settingsFile());
      expect(await opened()).toMatchObject({ name: "shop", problem: null, source: "dotenv" });
      // Another one that is not there is a mistake to show, and so is one that is asked for.
      vi.stubEnv("DATABASE_URL", uriFor("nope"));
      expect(await opened()).toMatchObject({ name: "nope", problem: expect.stringContaining("no database"), source: "env" });
      expect(await opened(uriFor("shop_dev_gone"))).toMatchObject({ name: "shop_dev_gone", source: "flag" });
    }, 60_000);

    it("may be on another machine when that was saved, and only that one", async () => {
      const url = "postgres://db.invalid/shop";

      const saveUrl = (fields: object): void =>
        writeFileSync(
          settingsFile(),
          JSON.stringify({ injection: { autoDetect: true, key: "DATABASE_URL", mode: "file" }, url, ...fields })
        );

      saveUrl({});
      expect((await opened())?.problem).toContain("remote host");
      saveUrl({ allowRemote: true });
      expect((await opened())?.problem).not.toContain("remote host");
      expect((await opened(url))?.problem).toContain("remote host");
    });
  });

  describe("a setup that replaces another one", () => {
    it("counts the checkpoints that stay behind with the branches", async () => {
      await sql("postgres", 'CREATE DATABASE "other"');

      for (const argv of [
        ["init", "--url", uriFor("shop")],
        ["new", "--yes"],
        ["checkpoint", "save", "before"],
      ]) {
        const { code, err } = await cli(...argv);

        expect(code, err).toBe(0);
      }

      const { out } = await cli("init", "--url", uriFor("other"), "--no-snapshot");

      expect(out).toMatch(/Left behind, of shop: .*1 branch database.*1 checkpoint/);
      await sql("postgres", "DROP DATABASE ckpt_shop_dev_feature_before");
    }, 60_000);

    it("just switches when the old server is gone", async () => {
      writeFileSync(
        settingsFile(),
        JSON.stringify({ injection: { autoDetect: true, key: "DATABASE_URL", mode: "file" }, url: "postgres://localhost:1/old" })
      );

      const { code, err, out } = await cli("init", "--url", uriFor("shop"), "--no-snapshot");

      expect(code, err).toBe(0);
      expect(out).not.toContain("Left behind");
      expect(settings()).toMatchObject({ url: uriFor("shop") });
    });

    it("builds the snapshot again only when the one that is there is of another base", async () => {
      const init = async (db: string): Promise<unknown> => {
        const { code, err, out } = await cli("init", "--url", uriFor(db), "--json");

        expect(code, err).toBe(0);

        return (JSON.parse(out) as { snapshotBuilt: boolean }).snapshotBuilt;
      };

      await sql("postgres", 'CREATE DATABASE "shop_development"');
      expect(await init("shop")).toBe(true);
      // One from before a snapshot said what it is of: of the base that was saved then, or of this one.
      await editMeta("shop_snapshot", { clonedFrom: undefined });
      expect(await init("shop")).toBe(false);
      rmSync(settingsFile());
      expect(await init("shop")).toBe(false);
      expect(await init("shop_development")).toBe(true);
    }, 60_000);

    it("says what stays in the env files of the worktrees, also in one that is on the shared database", async () => {
      const hotfix = join(tmp, "hotfix");

      git("worktree", "add", "-q", "-b", "hotfix", hotfix);
      expect((await cli("init", "--url", uriFor("shop"))).code).toBe(0);
      expect((await cli("new", "--yes")).code).toBe(0);

      const other = async (...argv: string[]): Promise<string> => {
        const err: string[] = [];
        const io = { color: false, confirm: () => Promise.resolve(false), err: (line: string) => err.push(line), out: () => undefined };

        expect(await runCli([...argv, "--worktree", hotfix], io), err.join("\n")).toBe(0);

        return err.join("\n");
      };

      await other("new", "--yes");
      await other("rm", "--yes");
      const line = "database URL as DATABASE_URL in .env.local — `branchkit new` there writes DATABASE_URL in .env.next";

      await other("use-base");
      expect(await other("init", "--env-path", ".env.next", "--no-snapshot")).toContain(`note: 2 worktrees still have their ${line}`);

      expect((await cli("new", "--yes")).code).toBe(0);
      rmSync(join(feature, ".env.local"));
      expect((await cli("init", "--env-path", ".env.next", "--no-snapshot")).err).toBe("");
      expect(await other("init", "--env-path", ".env.last", "--no-snapshot")).toContain("note: 1 worktree still has its database URL as");

      // Nothing can be told of them while the setup that was just saved can't be read back.
      const setup = await Setup.open({ json: false, worktree: feature, yes: false }, { envPath: ".env.other" });

      setup.save();
      writeFileSync(settingsFile(), "broken");
      expect(await setup.oldEnvLines()).toEqual([]);
    }, 60_000);

    it("does not say that it redirects a database of the user that is named like a branch's", async () => {
      await sql("postgres", 'CREATE DATABASE "shop_dev_test"');
      const lines = { DATABASE_URL: "shop", DIRECT_URL: "shop", OLD_URL: "shop_dev_old", TEST_DATABASE_URL: "shop_dev_test" };
      const text = Object.entries(lines).map(([name, db]) => `${name}=${uriFor(db)}\n`);

      writeFileSync(join(repo, ".env"), text.join(""));
      // Nor of one that a test run still has to make.
      writeFileSync(join(repo, ".env.test"), `DIRECT_URL=${uriFor("shop_dev_test_2")}\n`);
      writeFileSync(join(repo, ".env.testing"), `DIRECT_URL=${uriFor("shop_dev_test_3")}\n`);
      const setup = await Setup.open({ json: false, worktree: feature, yes: false }, {});

      expect((await setup.summary()).alsoRedirected).toEqual({ files: [".env"], keys: ["DIRECT_URL", "OLD_URL"] });
    });

    it("leaves a line that leads to a database of the user that is named like a branch's", async () => {
      await sql("postgres", 'CREATE DATABASE "shop_dev_test"');
      expect((await cli("init", "--url", uriFor("shop"))).code).toBe(0);
      expect((await cli("new", "--yes")).code).toBe(0);
      const setup = await Setup.open({ json: false, worktree: feature, yes: false }, { envPath: ".env.next" });

      setup.save();
      const lines = await setup.oldEnvLines();

      expect(lines).toHaveLength(1);
      const mine = `DATABASE_URL=${uriFor("shop_dev_test")}\n`;

      writeFileSync(join(feature, ".env.local"), mine);
      expect.soft(await setup.oldEnvLines()).toEqual([]);
      // Changed while it was asked.
      expect.soft(await setup.moveEnvLines(lines)).toBe(0);
      expect(existsSync(join(feature, ".env.local")) && readFileSync(join(feature, ".env.local"), "utf8")).toBe(mine);
    }, 60_000);

    it("counts only the lines that were still there to move", async () => {
      expect((await cli("init", "--url", uriFor("shop"))).code).toBe(0);
      expect((await cli("new", "--yes")).code).toBe(0);
      const setup = await Setup.open({ json: false, worktree: feature, yes: false }, { envPath: ".env.next" });

      setup.save();
      const lines = await setup.oldEnvLines();

      expect(lines).toHaveLength(1);
      rmSync(join(feature, ".env.local"));
      expect(await setup.moveEnvLines(lines)).toBe(0);
      expect(readFileSync(join(feature, ".env.next"), "utf8")).toContain(uriFor("shop_dev_feature"));
    }, 60_000);
  });

  it("adds what git should ignore to a file that is not there, or does not end its last line", async () => {
    const exclude = join(repo, ".git", "info", "exclude");

    writeFileSync(join(repo, ".gitignore"), "");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-am", "ignore nothing");
    git("-C", feature, "merge", "-q", "main");
    const answers = [...key("return"), ...skipOffers];
    const opts = { snapshot: false };

    rmSync(dirname(exclude), { force: true, recursive: true });
    const first = await guided([...answers], { url: uriFor("shop"), worktree: feature }, opts);

    expect(first.saved).toBe(true);
    const [rule] = readFileSync(exclude, "utf8").split("\n");

    expect(rule).toMatch(/^\/\.env/);
    expect(readFileSync(exclude, "utf8")).toBe(`${rule}\n`);
    writeFileSync(exclude, "*.log");
    await guided([...answers], { url: uriFor("shop"), worktree: feature }, opts);
    expect(readFileSync(exclude, "utf8")).toBe(`*.log\n${rule}\n`);
  }, 60_000);

  it("asks two questions the first time, and nothing about what stays off", async () => {
    await sql("postgres", 'CREATE DATABASE "other"');
    await sql("other", "CREATE TABLE sale (id serial PRIMARY KEY)");
    const setUp = { url: uriFor("other"), worktree: feature };
    const { frames, out } = await guided(key("return", "return"), setUp, { snapshot: false });
    const lines = (frames.at(-2) ?? "").split("\r\n");
    const title = "? Do you use an AI coding agent?";

    expect(lines.slice(lines.indexOf(title), -2)).toEqual([
      title,
      "It then asks you before its work touches the database: a branched database, or the shared one?",
      "Yes installs the Branchkit skill and lets Claude Code run its safe commands without asking. It also puts a note in AGENTS.md and CLAUDE.md,",
      "for you to commit.",
      "",
      "❯ Yes, set it up",
      "  Only the skill  changes nothing in this project",
      "  No              `branchkit skill install` does it later",
    ]);

    expect(frames.join("")).not.toMatch(/Give new rows ids|Drop left-over|Add a note/);
    expect(out.join("\n")).toContain("Added the database note to AGENTS.md and CLAUDE.md");
    expect(readFileSync(join(feature, "CLAUDE.md"), "utf8")).toBe("@AGENTS.md\n");
    expect(settings()).not.toHaveProperty("autoPrune");
    expect(settings()).not.toHaveProperty("sharedIds");

    // What somebody turned on stays on.
    await cli("config", "--auto-prune", "on");
    await cli("config", "--shared-ids", "on");
    expect((await guided(key("return"), setUp, { snapshot: false })).saved).toBe(true);
    expect(settings()).toMatchObject({ autoPrune: true, sharedIds: true });
  }, 60_000);

  it("has the repo that the env file is in ignore it, which can be a nested one", async () => {
    const api = join(feature, "api");

    execFileSync("git", ["init", "-q", api]);
    const setUp = { url: uriFor("shop"), worktree: feature };
    const { out } = await guided([...key("return"), ...skipOffers], setUp, { envPath: "api/.env.local", snapshot: false });
    const exclude = join(realpathSync(api), ".git", "info", "exclude");

    expect(out.join("\n")).toContain(`Git now ignores api/.env.local, by a line in ${exclude}`);
    expect(readFileSync(exclude, "utf8")).toMatch(/^\/\.env\.local$/m);
    expect(isIgnored(feature, "api/.env.local")).toBe(true);

    // The repo around it tracks a file in there, so it would take a new one along too.
    writeFileSync(join(api, "a.txt"), "");
    execFileSync("git", ["-C", api, "add", "a.txt"]);
    rmSync(join(api, ".git"), { recursive: true });
    execFileSync("git", ["-C", feature, "add", "api/a.txt"]);
    execFileSync("git", ["init", "-q", api]);
    const { out: both } = await guided([...key("return"), ...skipOffers], setUp, { envPath: "api/b.env", snapshot: false });
    const outer = join(realpathSync(repo), ".git", "info", "exclude");

    expect(both.join("\n")).toContain(`Git now ignores api/b.env, by a line in ${exclude} and ${outer}`);
    expect(isIgnored(feature, "api/b.env")).toBe(true);

    writeFileSync(join(api, ".gitignore"), "!c.env\n");
    const { out: still } = await guided([...key("return"), ...skipOffers], setUp, { envPath: "api/c.env", snapshot: false });

    expect(still.join("\n")).toMatch(/Git still does not ignore api\/c\.env.+a rule in \.gitignore takes it along/);

    // A folder in the project that git takes for a repo is not one: its files stay as they are.
    const planted = join(feature, "[id]");

    execFileSync("git", ["init", "-q", "--bare", planted]);
    const before = readFileSync(join(planted, "info", "exclude"), "utf8");
    const { out: own } = await guided([...key("return"), ...skipOffers], setUp, { envPath: "[id]/app.env", snapshot: false });

    expect(own.join("\n")).toContain(`Git now ignores [id]/app.env, by a line in ${join(realpathSync(repo), ".git", "info", "exclude")}`);
    expect(readFileSync(join(planted, "info", "exclude"), "utf8")).toBe(before);
    expect(isIgnored(feature, "[id]/app.env")).toBe(true);
  }, 60_000);

  it("has git ignore the env file without a terminal too, where nobody sees the summary", async () => {
    const exclude = join(repo, ".git", "info", "exclude");
    const before = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";

    // Nothing of the project ignores an env file.
    writeFileSync(join(feature, ".gitignore"), "");
    const { code, out } = await cli("init", "--url", uriFor("shop"), "--no-snapshot", "--yes");

    expect(code).toBe(0);
    expect(out).toContain(`Git now ignores .env.local, by a line in ${exclude}`);
    expect(readFileSync(exclude, "utf8")).toBe(`${before}/.env.local\n`);
    expect(isIgnored(feature, ".env.local")).toBe(true);

    // With --json the object is all there is, and a second run has nothing left to change.
    const again = await cli("init", "--url", uriFor("shop"), "--env-path", ".env.next", "--no-snapshot", "--json");

    expect(Object.keys(JSON.parse(again.out) as object)).toEqual(["base", "envFile", "envKey", "file", "snapshotBuilt"]);
    expect(readFileSync(exclude, "utf8")).toBe(`${before}/.env.local\n/.env.next\n`);
    expect((await cli("init", "--no-snapshot")).out).not.toContain("Git now ignores");
  }, 60_000);

  it("without a terminal, says what goes wrong with that and leaves a file that the project names to new", async () => {
    const exclude = join(repo, ".git", "info", "exclude");
    const setUp = ["init", "--url", uriFor("shop"), "--no-snapshot", "--yes"];

    writeFileSync(join(feature, ".gitignore"), "");

    // Git reads a rule without the space at its end, unless that is escaped.
    expect((await cli(...setUp, "--env-path", ".env.mine ")).out).toContain(`Git now ignores .env.mine , by a line in ${exclude}`);
    expect(readFileSync(exclude, "utf8")).toMatch(/^\/\.env\.mine\\ $/m);
    expect([isIgnored(feature, ".env.mine "), isIgnored(feature, ".env.mine")]).toEqual([true, false]);

    // The setup is saved by then, so the run goes on.
    chmodSync(exclude, 0o444);
    const failed = await cli(...setUp, "--env-path", ".env.other");

    chmodSync(exclude, 0o644);
    expect(failed.code).toBe(0);

    expect(failed.out).toMatch(
      /^Git does not ignore \.env\.other yet, which gets the connection string: EACCES.+\. Add it to \.gitignore/m
    );

    expect(settings()).toMatchObject({ injection: { targetFile: ".env.other" } });

    // Nobody here chose the file that the project names: it has to be in .gitignore for everyone.
    writeFileSync(join(feature, "branchkit.json"), JSON.stringify({ envFile: ".env.shared" }));
    expect((await cli(...setUp)).out).not.toContain(".env.shared");
    expect(readFileSync(exclude, "utf8")).not.toContain(".env.shared");
    expect(await cli("new")).toMatchObject({ code: 2, err: expect.stringContaining("add it to .gitignore") });
  }, 60_000);

  it("offers only the note in the next project, and begins a file for it where there is none", async () => {
    installSkill();
    allowCommands();
    const at = { url: uriFor("shop"), worktree: feature };
    const { frames } = await guided(key("return", "escape"), at, { snapshot: false });

    expect(frames.join("")).not.toContain("AI coding agent");
    expect(lastWith({ frames }, "Add a note to")).toContain("This creates AGENTS.md and CLAUDE.md.");
    expect(existsSync(join(feature, "AGENTS.md"))).toBe(false);
    const { out } = await guided(key("return", "return"), at, { snapshot: false });

    expect(out.join("\n")).toContain("Added the database note to AGENTS.md and CLAUDE.md");

    writeFileSync(join(feature, "AGENTS.md"), "# Agents\n");
    const existing = await guided(key("return", "escape"), at, { snapshot: false });

    expect(lastWith(existing, "Add a note to AGENTS.md?")).toContain("This adds eight lines at the end.");
  }, 60_000);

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

    // The next time it goes to the databases at once.
    tty.restore();
    tty = fakeTty({ columns: 120, rows: 40 });
    machine.hidesVersion = true;
    const again = runCli(["--worktree", feature], defaultIo());

    await press("not chosen yet", "q");
    expect(await again).toBe(0);
    expect(tty.written()).not.toContain("Use this setup?");
    expect(tty.written()).toMatch(/localhost:\d+/);
    expect(tty.written()).not.toContain("PostgreSQL");
  }, 60_000);

  it.each([
    ["goes on to the databases when the setup is skipped", "q", true],
    ["does not go on after ctrl+c", "\u0003", false],
  ])(
    "%s",
    async (_title, pressed, goesOn) => {
      writeFileSync(join(repo, ".env"), `DATABASE_URL=${uriFor("shop")}\n`);
      const terminal = fakeTty({ columns: 120, rows: 40 });

      tty = terminal;
      const shows = (text: string): Promise<void> => vi.waitFor(() => expect(terminal.written()).toContain(text), { timeout: 20_000 });
      const done = runCli(["--worktree", feature], defaultIo());

      await shows("Use this setup?");
      terminal.type(pressed);

      if (goesOn) {
        await shows("\u001B[?1049h");
        terminal.type("q");
      }

      await done;
      expect(terminal.written().includes("\u001B[?1049h")).toBe(goesOn);
      expect(existsSync(settingsFile())).toBe(false);
    },
    60_000
  );

  it("never saves a base that was not found or can't be used", async () => {
    const setup = await Setup.open({ json: false, worktree: feature, yes: false }, {});

    expect(() => setup.save()).toThrow("no base database chosen");
    const wrong = await Setup.open({ json: false, url: uriFor("nope"), worktree: feature, yes: false }, {});

    expect(() => wrong.save()).toThrow('There is no database "nope" on this server.');
    expect(existsSync(settingsFile())).toBe(false);
  });
});

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  changeSettings,
  injectionFor,
  injectionProblem,
  parseProjectFile,
  readSettings,
  settingsPath,
  shownSettingsPath,
  writeProjectFile,
  writeSettings,
} from "./settings";

const tmp = (): string => realpathSync(mkdtempSync(join(tmpdir(), "bk-settings-")));
const URL = "postgres://me:secret@localhost:5432/shop_development";

describe("saved settings", () => {
  it("live in the shared git directory, the same file from every worktree", async () => {
    const repo = join(tmp(), "repo");
    const worktree = join(repo, "..", "feature");
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "init"]);
    execFileSync("git", ["-C", repo, "worktree", "add", "-q", "-b", "feature", worktree]);

    expect(await settingsPath(repo)).toBe(join(repo, ".git", "branchkit.json"));
    expect(await settingsPath(worktree)).toBe(join(repo, ".git", "branchkit.json"));
    await expect(settingsPath(tmp())).rejects.toThrow(/not inside a git repository/);
  });

  it("round-trip, readable by the user alone", () => {
    const path = join(tmp(), "branchkit.json");
    expect(readSettings(path)).toBeNull();
    const settings = { envFile: "apps/web/.env.local", envKey: "POSTGRES_URL", pgBinDir: "/opt/pg/bin", url: URL };
    writeFileSync(path, "{}", { mode: 0o644 });
    writeSettings(path, settings);

    expect(readSettings(path)).toEqual(settings);
    expect(statSync(path).mode % 0o1000).toBe(0o600);
    expect(readFileSync(path, "utf8")).toContain("POSTGRES_URL");
  });

  it("keep the format that every version reads and writes", () => {
    const path = join(tmp(), "branchkit.json");
    // As 0.5.0 wrote them: `init`, and `init --env-path apps/web/.envrc --env-key PG_URL` with every other setting.
    const files = [
      { injection: { mode: "file", key: "DATABASE_URL", targetFile: ".env.local", format: "dotenv", autoDetect: true }, url: URL },
      {
        allowRemote: true,
        autoPrune: true,
        injection: { autoDetect: false, format: "shell", key: "PG_URL", mode: "file", targetFile: "apps/web/.envrc" },
        merge: { refs: { "post.author": "user" }, skip: ["log"] },
        pgBinDir: "/opt/pg/bin",
        sharedIds: false,
        url: URL,
      },
    ];
    for (const file of files) {
      writeFileSync(path, JSON.stringify(file));
      expect(changeSettings(path, () => ({}))).toBe(true);
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(file);
    }
    expect(readSettings(path)).toMatchObject({ envFile: "apps/web/.envrc", envKey: "PG_URL" });
  });

  it("are shown by their path in the main checkout where that leads to them, else by the whole one", () => {
    const path = "/code/shop/.git/branchkit.json";
    expect(shownSettingsPath(path, "/code/shop", true)).toBe(".git/branchkit.json");
    expect(shownSettingsPath(path, "/code/shop", false)).toBe(path);
    expect(shownSettingsPath("/repos/shop.git/branchkit.json", "/code/shop", true)).toBe("/repos/shop.git/branchkit.json");
  });

  it("go on without a folder of tools that is no text", () => {
    const path = join(tmp(), "branchkit.json");
    writeFileSync(path, JSON.stringify({ injection: injectionFor(null, "DATABASE_URL"), pgBinDir: 16, url: URL }));
    expect(readSettings(path)?.pgBinDir).toBeUndefined();
  });

  it("leave out what is no table's name in the choices for a merge", () => {
    const path = join(tmp(), "branchkit.json");
    const saved = { injection: injectionFor(null, "DATABASE_URL"), url: URL };
    const mergeIn = (merge: unknown): unknown => {
      writeFileSync(path, JSON.stringify({ ...saved, merge }));
      return readSettings(path)?.merge;
    };
    expect(mergeIn({ refs: { "post.author": "user", "post.other": 1 }, skip: ["log", null] })).toEqual({
      refs: { "post.author": "user" },
      skip: ["log"],
    });
    expect(mergeIn({ refs: { "post.other": 1 }, skip: "log" })).toBeUndefined();
  });

  it.each([
    ["broken JSON", "{", /not JSON/],
    ["null", "null", /no connection string/],
    ["a connection string that is none", JSON.stringify({ url: "localhost" }), /postgres:\/\//],
    ["env settings without a variable", JSON.stringify({ injection: { mode: "file", targetFile: ".env" }, url: URL }), /requires a key/],
    ["no connection string", JSON.stringify({ injection: injectionFor(null, "DATABASE_URL") }), /no connection string/],
    ["a file outside the worktree", JSON.stringify({ injection: injectionFor("../.env", "DATABASE_URL"), url: URL }), /relative path/],
    ["a shell command", JSON.stringify({ injection: { command: "touch pwned", mode: "command" }, url: URL }), /unsupported/],
  ])("refuses %s, pointing at init", (_case, content, reason) => {
    const path = join(tmp(), "branchkit.json");
    writeFileSync(path, content);
    expect(() => readSettings(path)).toThrow(reason);
    expect(() => readSettings(path)).toThrow(/branchkit init/);
  });
});

describe("injection settings", () => {
  it("exports the variable in an .envrc, and detects the file when none is named", () => {
    expect(injectionFor(".envrc", "DATABASE_URL")).toMatchObject({ autoDetect: false, format: "shell", targetFile: ".envrc" });
    expect(injectionFor("./apps/web/.env", "PG_URL")).toMatchObject({ format: "dotenv", targetFile: "apps/web/.env" });
    expect(injectionFor(null, "PG_URL")).toMatchObject({ autoDetect: true, key: "PG_URL" });
  });

  it("rejects paths outside the worktree and impossible variable names", () => {
    expect(injectionProblem(".env.local", "DATABASE_URL")).toBeNull();
    expect(injectionProblem("/etc/env", "DATABASE_URL")).toMatch(/relative path/);
    expect(injectionProblem(null, "MY-URL")).toMatch(/not a valid variable name/);
  });
});

describe("the project's file", () => {
  const parse = (content: unknown) => parseProjectFile(JSON.stringify(content), "branchkit.json");

  it("can have everything that is true for a whole team, or nothing", () => {
    const merge = { refs: { "activity.product_id": "products" }, skip: ["audit"] };
    const all = { envFile: "apps/web/.env.local", envKey: "POSTGRES_URL", merge, migrations: "packages/db/prisma/migrations" };
    expect(parse(all)).toEqual({ content: all, settings: all, warnings: [] });
    expect(parse({})).toEqual({ content: {}, settings: {}, warnings: [] });
    expect(parse({ merge: { skip: ["audit"] } }).settings.merge).toEqual({ refs: {}, skip: ["audit"] });
    expect(parse({ merge: { refs: merge.refs } }).settings.merge).toEqual({ refs: merge.refs, skip: [] });
    expect(parse({ merge: {} }).settings.merge).toBeUndefined();
  });

  it("does nothing with what everyone sets for themselves, nor with what it does not know, and says so", () => {
    const own = {
      allowRemote: true,
      autoPrune: true,
      injection: { command: "rm -rf /", mode: "command" },
      pgBinDir: "/tmp",
      sharedIds: true,
    };
    const { settings, warnings } = parse({ ...own, constructor: 1, envKey: "POSTGRES_URL", "seed\u001B[2J": "x", url: URL });
    expect(settings).toEqual({ envKey: "POSTGRES_URL" });
    expect(warnings).toEqual([
      ...Object.keys(own).map(
        (key) => `${key} in branchkit.json does nothing: everyone sets that for themselves, with \`branchkit init\` or \`branchkit config\``
      ),
      '"constructor" in branchkit.json does nothing: this version of Branchkit does not know it',
      String.raw`"seed\x1b[2J" in branchkit.json does nothing: this version of Branchkit does not know it`,
      "url in branchkit.json does nothing: everyone sets that for themselves, with `branchkit init` or `branchkit config`",
    ]);
    expect(warnings.join("")).not.toContain("secret");
  });

  it.each([
    [{ envKey: "NOT OK" }, "envKey in branchkit.json is not a valid variable name"],
    [{ envKey: 1 }, "envKey in branchkit.json is not a valid variable name"],
    [{ envFile: "/etc/env" }, "envFile in branchkit.json is not a path inside the project"],
    [{ envFile: "../.env" }, "envFile in branchkit.json is not a path inside the project"],
    [{ envFile: " " }, "envFile in branchkit.json is not a path inside the project"],
    [{ envFile: ".env\nlocal" }, "envFile in branchkit.json is not a path inside the project"],
    [{ envFile: null }, "envFile in branchkit.json is not a path inside the project"],
    [{ migrations: "../db" }, "migrations in branchkit.json is not a path inside the project"],
    [{ merge: ["audit"] }, "merge in branchkit.json is not like {"],
    [{ merge: { skip: "audit" } }, "merge in branchkit.json is not like {"],
    [{ merge: { skip: [1] } }, "merge in branchkit.json is not like {"],
    [{ merge: { refs: [] } }, "merge in branchkit.json is not like {"],
    [{ merge: { refs: { product_id: "products" } } }, "merge in branchkit.json is not like {"],
    [{ merge: { refs: { "activity.product_id": "" } } }, "merge in branchkit.json is not like {"],
    [{ merge: { refs: { "a.\u001B": "products" } } }, "merge in branchkit.json is not like {"],
    [["envKey"], "branchkit.json has no settings"],
    [null, "branchkit.json has no settings"],
  ])("is refused as a whole with %j", (content, why) => {
    expect(() => parse(content)).toThrow(why);
  });

  it.each(["PATH", "LD_PRELOAD", "NODE_OPTIONS", "BASH_ENV", "PSQLRC", "PSQL_PAGER", "PG_CONFIG", "PGSERVICEFILE", "CURL_HOME"])(
    "is refused with %s as the variable, which could steer what `run` starts",
    (envKey) => {
      expect(() => parse({ envKey })).toThrow(`envKey in branchkit.json is ${envKey}, which has no word such as URL or DATABASE in it`);
    }
  );

  it.each(["DATABASE_URL", "databaseUrl", "PGURL", "POSTGRES_URL_NON_POOLING", "SHOP_DB_DSN", "PRIMARY_DATABASE", "DB_CONNECTION_STRING"])(
    "can have %s as the variable",
    (envKey) => {
      expect(parse({ envKey }).settings.envKey).toBe(envKey);
    }
  );

  it("is written with the rest of what it had, for everyone to read", () => {
    const path = join(tmp(), "branchkit.json");
    writeProjectFile(path, { envKey: "OLD", later: [1] }, { envKey: "NEW", merge: { refs: {}, skip: ["audit"] } });
    expect(readFileSync(path, "utf8")).toBe(`${JSON.stringify({ envKey: "NEW", later: [1], merge: { skip: ["audit"] } }, null, 2)}\n`);
    writeProjectFile(path, { merge: { later: 1, skip: ["old"] } }, { merge: { refs: { "note.item_id": "item" }, skip: ["old", "audit"] } });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      merge: { later: 1, refs: { "note.item_id": "item" }, skip: ["old", "audit"] },
    });
    writeProjectFile(path, { merge: { skip: ["old"] } }, { envKey: "NEW" });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ envKey: "NEW", merge: { skip: ["old"] } });
    expect(statSync(path).mode % 0o1000).toBe(0o644);
  });
});

/**
 * A project without worktrees: a Postgres of its own (testcontainers) and, new for each test, a repo on the base
 * `shop_development`.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RefusalError } from "@branchkit/core/errors";
import { clearGitCaches } from "@branchkit/node/git";
import { afterAll, afterEach, beforeAll, beforeEach, vi } from "vitest";

import type { Io } from "../io";
import { runCli } from "./documented-cli";
import type { Ran } from "./project";
import { type Server, useServer } from "./server";

export interface Shop {
  /** Run the CLI; without `confirm` there is no terminal to ask on. What it asks is in `err` too. */
  cli(argv: string[], io?: Partial<Io>): Promise<Ran>;
  git(cwd: string, ...args: string[]): string;
  removeWorktree(path: string): string;
  repo: string;
  sql(text: string, db?: string): Promise<Record<string, unknown>[]>;
  /** The folder that all of it is in. */
  tmp: string;
  uriFor: Server["uriFor"];
}

/** The project, for all tests of a suite. */
export function useShop(major: number): Shop {
  const server = useServer(major);

  const shop: Shop = {
    async cli(argv, { confirm = () => Promise.reject(new RefusalError("pass --yes", { code: "NEEDS_YES" })), ...more } = {}) {
      const [err, out]: [string[], string[]] = [[], []];

      const io: Io = {
        color: false,
        confirm: (...asked) => {
          err.push(asked[0]);

          return confirm(...asked);
        },
        err: (line) => err.push(line),
        out: (line) => out.push(line),
        ...more,
      };

      clearGitCaches();

      return { code: await runCli(argv, io), err: err.join("\n"), out: out.join("\n") };
    },
    git: (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }),
    removeWorktree: (path) => shop.git(shop.repo, "worktree", "remove", "--force", path),
    repo: "",
    sql: (text, db = "postgres") => server.sql(db, text),
    tmp: "",
    uriFor: server.uriFor,
  };

  beforeAll(() => {
    vi.stubEnv("DATABASE_URL", "");
    vi.stubEnv("BRANCHKIT_PG_DIR", "");
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  beforeEach(async () => {
    const { git, sql, uriFor } = shop;
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-shop-")));
    const repo = join(tmp, "repo");

    Object.assign(shop, { repo, tmp });
    vi.stubEnv("HOME", join(tmp, "home"));
    vi.stubEnv("XDG_CACHE_HOME", join(tmp, "cache"));
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    writeFileSync(join(repo, ".gitignore"), ".env*\n");
    writeFileSync(join(repo, ".env"), `DATABASE_URL=${uriFor("shop_development")}\n`);
    git(repo, "add", "-A");
    git(repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
    await sql('CREATE DATABASE "shop_development"');
  });

  afterEach(async () => {
    const { sql } = shop;

    rmSync(shop.tmp, { force: true, recursive: true });

    for (const { datname } of await sql("SELECT datname FROM pg_database WHERE datname LIKE 'shop%' OR datname LIKE 'ckpt%'")) {
      await sql(`ALTER DATABASE "${String(datname)}" IS_TEMPLATE false`);
      await sql(`DROP DATABASE "${String(datname)}" WITH (FORCE)`);
    }
  });

  return shop;
}

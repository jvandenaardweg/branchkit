/**
 * Tests in a Rails project. In every environment Rails takes DATABASE_URL over the database in `config/database.yml`, so
 * with a URL for development the tests run on that database, where loading the fixtures replaces the rows.
 */
import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";

import { orElse } from "./connections";
import { readEnvValue, readText } from "./env-refs";

const CONFIG = join("config", "database.yml");

/** The `config/database.yml` that a command in `cwd` goes by, up to the root of the worktree; null when it is no Rails project. */
export function railsConfig(root: string, cwd: string): string | null {
  const file = join(cwd, CONFIG);

  if (existsSync(file)) {
    return file;
  }

  // `cwd` can be outside of the worktree, where the way up never meets its root.
  return cwd === root || dirname(cwd) === cwd ? null : railsConfig(root, dirname(cwd));
}

const IN_TEST = /^(?:RAILS|RACK)_ENV=test$/;
const TEST_PROGRAM = /^(?:rspec|cucumber|parallel_(?:rspec|test|cucumber))$/;
const TEST_TASK = /^(?:t|test|spec|cucumber|db:test|parallel)(?::|$)/;

/**
 * Whether `command` runs in the test environment of Rails, as far as the command itself says: a script or `sh -c` can start
 * tests too, and those can't be told from one that needs the database of the branch.
 */
export function isRailsTest(command: string[], environment: Record<string, string | undefined>): boolean {
  const mode = environment.RAILS_ENV || environment.RACK_ENV;

  if (mode === "test" || command.some((word) => IN_TEST.test(word))) {
    return true;
  }

  // Behind `bundle exec`, `ruby` or `spring`, too.
  const at = command.findIndex((word) => /^(?:rails|rake)$/.test(basename(word)) || TEST_PROGRAM.test(basename(word)));

  if (at === -1) {
    return false;
  }

  const program = basename(command[at]);
  const task = command.slice(at + 1).find((word) => !(word.startsWith("-") || word.includes("=")));

  // Without a task, rake runs the tests.
  return TEST_PROGRAM.test(program) || (task === undefined ? program === "rake" && command.length === at + 1 : TEST_TASK.test(task));
}

/** What `config/database.yml` says under `test:`. */
const testSection = (config: string): string => /^test:.*\n((?:[ \t]+.*\n|[ \t]*(?:#.*)?\n)*)/m.exec(`${readText(config)}\n`)?.[1] ?? "";

/** Whether the tests have an explicit `url`, which is all that Rails takes over DATABASE_URL. One that only names a variable can be empty. */
function hasOwnUrl(config: string): boolean {
  const url = /^[ \t]+url:[ \t]*([^\s#].*)$/m.exec(testSection(config))?.[1] ?? "";

  return url.includes("://") && !/["']DATABASE_URL["']/.test(url);
}

/** What to add to `config`, so that the tests keep a database of their own. */
export function ownUrlLine(root: string, config: string): string {
  const name = /^[ \t]+database:[ \t]*["']?([\w-]+)["']?[ \t]*(?:#.*)?$/m.exec(testSection(config))?.[1] ?? "<your test database>";

  return `\`url: postgresql:///${name}\` under \`test:\` in ${relative(root, config)}`;
}

/** The DATABASE_URL that the tests of the project of `config` get from its `.env`, which the gem dotenv reads for them too; null when they don't. */
export function dotenvTestUrl(config: string): string | null {
  const app = dirname(dirname(config));

  const [inTest, url] = [[".env.test.local", ".env.test"], [".env"]].map((files) =>
    files.map((file) => readEnvValue(join(app, file), "DATABASE_URL")).find((value) => value !== null)
  );

  return url === undefined || inTest !== undefined || hasOwnUrl(config) || !/^ +dotenv\b/m.test(readText(join(app, "Gemfile.lock")))
    ? null
    : url;
}

const foldersIn = (dir: string): string[] =>
  orElse([], () => readdirSync(dir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && !(entry.name.startsWith(".") || entry.name === "node_modules"))
    .map((entry) => join(dir, entry.name));

/**
 * How to keep the tests of the Rails projects in the worktree at `root` off the database that `key` leads to. Looks as deep as
 * `apps/api`, and names no project where they are.
 */
export function railsTestNotes(root: string, key: string): string[] {
  if (key !== "DATABASE_URL") {
    return [];
  }

  const folders = foldersIn(root);
  const configs = [root, ...folders, ...folders.flatMap(foldersIn)].map((dir) => join(dir, CONFIG));

  return configs
    .filter((config) => existsSync(config) && !hasOwnUrl(config))
    .map(
      (config) =>
        `Rails uses DATABASE_URL for your tests too, and they replace the rows in that database. Add ${ownUrlLine(root, config)}, and they keep their own`
    );
}

/**
 * A hint for Rails projects. In every environment Rails takes DATABASE_URL over the database in `config/database.yml`, so with a
 * URL for development the tests run on that database, where loading the fixtures replaces the rows. Only the project can change
 * that: `run` can't tell which commands start tests, so it treats them as any other.
 */
import { join } from "node:path";

import { readText } from "./env-refs";

/**
 * How to keep the tests of the Rails project at `root` off the database that `key` leads to. Null when it is no Rails project,
 * or when its tests have an explicit `url`, which is all that Rails takes over DATABASE_URL.
 */
export function railsTestNote(root: string, key: string): string | null {
  const yaml = readText(join(root, "config", "database.yml"));

  if (yaml === "" || key !== "DATABASE_URL") {
    return null;
  }

  const tests = /^test:.*\n((?:[ \t]+.*\n|[ \t]*(?:#.*)?\n)*)/m.exec(`${yaml}\n`)?.[1] ?? "";
  const url = /^[ \t]+url:[ \t]*([^\s#].*)$/m.exec(tests)?.[1] ?? "";

  // `ENV["…"]` can be empty, as git ignores the env files that a new worktree lacks. `ENV.fetch` stops the tests then.
  if (/:\/\/|ENV\.fetch/.test(url) && !/["']DATABASE_URL["']/.test(url)) {
    return null;
  }

  const name = /^[ \t]+database:[ \t]*["']?([\w-]+)["']?[ \t]*(?:#.*)?$/m.exec(tests)?.[1] ?? "<your test database>";

  return `Rails uses DATABASE_URL for your tests too, and they replace the rows in that database. Put \`url: postgresql:///${name}\` under \`test:\` in config/database.yml, and they keep their own`;
}

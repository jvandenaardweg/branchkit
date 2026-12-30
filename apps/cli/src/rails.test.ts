import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { railsTestNote } from "./rails";

describe("railsTestNote", () => {
  function noteFor(yaml: string | null, key = "DATABASE_URL"): string | null {
    const root = mkdtempSync(join(tmpdir(), "branchkit-rails-"));

    if (yaml !== null) {
      mkdirSync(join(root, "config"));
      writeFileSync(join(root, "config", "database.yml"), yaml);
    }

    return railsTestNote(root, key);
  }

  it("gives the line that keeps the tests on their own database", () => {
    const made =
      "development:\n  database: shop_dev\n  url: postgresql:///shop_dev\n\n# Is erased.\ntest:\n  <<: *default\n  database: shop_test\n";

    const note =
      "Rails uses DATABASE_URL for your tests too, and they replace the rows in that database. Put `url: postgresql:///shop_test` under `test:` in config/database.yml, and they keep their own";

    expect(noteFor(made)).toBe(note);
    expect(noteFor(`${made}\nproduction:\n  url: postgresql:///shop\n`)).toBe(note);
  });

  it.each([
    ["the name is worked out", 'test:\n  database: shop_test<%= ENV["TEST_ENV_NUMBER"] %>\n'],
    ["the tests get the same variable", 'test:\n  url: <%= ENV.fetch("DATABASE_URL", "postgresql:///shop_test") %>\n'],
    ["they get a variable that can be empty", 'test:\n  url: <%= ENV["TEST_DATABASE_URL"] %>\n'],
    ["there are no tests in it", "development:\n  database: shop_dev"],
    ["the line is a comment", "test:\n  # url: postgresql:///shop_test\n"],
    ["it has no value", "test:\n  url:\n  adapter: postgresql\n"],
  ])("leaves the name to the user when %s", (_, yaml) => {
    expect(noteFor(yaml)).toContain("postgresql:///<your test database>");
  });

  it("has nothing to say when the tests have a URL, or can't get this one", () => {
    expect(noteFor("test:\n\n  # Ours.\n  database: shop_test\n  url: postgresql:///shop_test")).toBeNull();
    expect(noteFor('test:\n  url: <%= ENV.fetch("TEST_DATABASE_URL", "postgresql:///shop_test") %>\n')).toBeNull();
    expect(noteFor('test:\n  url: <%= ENV.fetch("TEST_DATABASE_URL") %>\n')).toBeNull();
    expect(noteFor("test:\n  database: shop_test\n", "DEV_DATABASE_URL")).toBeNull();
    expect(noteFor(null)).toBeNull();
  });
});

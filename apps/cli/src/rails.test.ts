import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

import { dotenvTestUrl, isRailsTest, railsConfig, railsTestNotes } from "./rails";

/** A folder with `files` in it. */
function folder(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "branchkit-rails-"));

  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }

  return root;
}

describe("isRailsTest", () => {
  it.each([
    "bin/rails test",
    "rails t test/models/product_test.rb",
    "bin/rails test:system",
    "bin/rails db:test:prepare",
    "bundle exec rspec spec/models",
    "bundle exec rake",
    "rake -j4 spec",
    "ruby bin/rails -v test",
    "parallel_rspec spec",
    "env RAILS_ENV=test bin/rails db:migrate",
    "bin/rails db:migrate RAILS_ENV=test",
  ])("knows %s", (command) => {
    expect(isRailsTest(command.split(" "), {})).toBe(true);
  });

  it.each([
    "bin/rails server",
    "bin/rails",
    "bin/rails generate model test",
    "bin/rails runner rspec",
    "bundle exec rake db:migrate",
    "rake -T",
    "npm test",
    "bin/rails db:migrate RAILS_ENV=development",
  ])("leaves %s", (command) => {
    expect(isRailsTest(command.split(" "), { RAILS_ENV: "" })).toBe(false);
  });

  it("goes by the environment as Rails does", () => {
    expect(isRailsTest(["bin/rails", "db:migrate"], { RAILS_ENV: "test" })).toBe(true);
    expect(isRailsTest(["bin/rails", "db:migrate"], { RACK_ENV: "test" })).toBe(true);
    expect(isRailsTest(["bin/rails", "db:migrate"], { RACK_ENV: "test", RAILS_ENV: "development" })).toBe(false);
  });
});

describe("railsConfig", () => {
  it("finds the config of the app that a command is in", () => {
    const root = folder({ "api/app/models/.keep": "", "api/config/database.yml": "", "web/.keep": "" });
    const config = join(root, "api/config/database.yml");

    expect(railsConfig(root, join(root, "api"))).toBe(config);
    expect(railsConfig(root, join(root, "api/app/models"))).toBe(config);
    expect(railsConfig(root, join(root, "web"))).toBeNull();
    expect(railsConfig(root, "/")).toBeNull();
  });
});

describe("railsTestNotes", () => {
  const notesFor = (yaml: string, key = "DATABASE_URL"): string[] => railsTestNotes(folder({ "config/database.yml": yaml }), key);

  const noteOn = (line: string): string =>
    `Rails uses DATABASE_URL for your tests too, and they replace the rows in that database. Add ${line}, and they keep their own`;

  it("gives the line that keeps the tests on their own database", () => {
    const made =
      "development:\n  database: shop_dev\n  url: postgresql:///shop_dev\n\n# Is erased.\ntest:\n  <<: *default\n  database: shop_test\n";

    const note = noteOn("`url: postgresql:///shop_test` under `test:` in config/database.yml");

    expect(notesFor(made)).toEqual([note]);
    expect(notesFor(`${made}\nproduction:\n  url: postgresql:///shop\n`)).toEqual([note]);
  });

  it("finds the projects in folders", () => {
    const yaml = "test:\n  database: shop_test\n";
    const at = (dir: string): string => `${dir}/config/database.yml`;
    const root = folder({ [at("api")]: yaml, [at("apps/shop")]: yaml, [at("node_modules/a")]: yaml, [at(".cache/b")]: yaml });

    expect(railsTestNotes(root, "DATABASE_URL")).toEqual(
      ["api", "apps/shop"].map((dir) => noteOn(`\`url: postgresql:///shop_test\` under \`test:\` in ${at(dir)}`))
    );
  });

  it.each([
    ["the name is worked out", 'test:\n  database: shop_test<%= ENV["TEST_ENV_NUMBER"] %>\n'],
    ["the tests get the same variable", 'test:\n  url: <%= ENV.fetch("DATABASE_URL", "postgresql:///shop_test") %>\n'],
    ["they get a variable that can be empty", 'test:\n  url: <%= ENV["TEST_DATABASE_URL"] %>\n'],
    ["there are no tests in it", "development:\n  database: shop_dev"],
    ["the line is a comment", "test:\n  # url: postgresql:///shop_test\n"],
    ["it has no value", "test:\n  url:\n  adapter: postgresql\n"],
  ])("leaves the name to the user when %s", (_, yaml) => {
    expect(notesFor(yaml).join("\n")).toContain("postgresql:///<your test database>");
  });

  it("has nothing to say when the tests have a URL, or can't get this one", () => {
    expect(notesFor("test:\n\n  # Ours.\n  database: shop_test\n  url: postgresql:///shop_test")).toEqual([]);
    expect(notesFor('test:\n  url: <%= ENV.fetch("TEST_DATABASE_URL", "postgresql:///shop_test") %>\n')).toEqual([]);
    expect(notesFor("test:\n  database: shop_test\n", "DEV_DATABASE_URL")).toEqual([]);
    expect(railsTestNotes(join(folder({}), "gone"), "DATABASE_URL")).toEqual([]);
  });
});

describe("dotenvTestUrl", () => {
  const url = "postgres://localhost/shop_dev";

  const project = {
    ".env": `DATABASE_URL=${url}\n`,
    "Gemfile.lock": "GEM\n  specs:\n    dotenv (3.2.0)\n",
    "config/database.yml": "test:\n  database: shop_test\n",
  };

  const urlFor = (files: Record<string, string>): string | null => dotenvTestUrl(join(folder(files), "config/database.yml"));

  it("is what the tests read from .env", () => {
    expect(urlFor(project)).toBe(url);
    expect(urlFor({ ...project, ".env.test": "RAILS_LOG_LEVEL=debug\n" })).toBe(url);
  });

  it.each([
    ["nothing reads the file", { "Gemfile.lock": "GEM\n  specs:\n    rails (8.1.4)\n" }],
    ["it doesn't set it", { ".env": "PORT=3000\n" }],
    ["a file for tests comes first", { ".env.test": "DATABASE_URL=postgres://localhost/shop_test\n" }],
    ["the tests have a URL of their own", { "config/database.yml": "test:\n  url: postgresql:///shop_test\n" }],
  ])("is null when %s", (_, files) => {
    expect(urlFor({ ...project, ...files })).toBeNull();
  });
});

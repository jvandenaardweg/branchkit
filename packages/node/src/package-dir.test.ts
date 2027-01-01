import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { writeFiles } from "@branchkit/core/testing/write-files";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { alembicCommand, alembicConfigs, checkoutWith, commandDir, djangoCommand, packageDir, pipenvDir } from "./package-dir";

describe("the package of a migrations folder", () => {
  let root = "";

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "branchkit-package-"));

    await writeFiles(root, {
      "drizzle.config.ts": "",
      "package.json": "",
      "packages/shop/drizzle.config.json": "",
      "packages/shop/drizzle/meta/_journal.json": "",
      "packages/shop/package.json": "",
      "packages/two/drizzle-auth.config.ts": "",
      "packages/two/drizzle-shop.config.ts": "",
      "packages/two/drizzle/meta/_journal.json": "",
      "packages/users/prisma/migrations/migration_lock.toml": "",
    });
  });

  afterAll(() => {
    rmSync(root, { force: true, recursive: true });
  });

  it("has the tool's command run where its nearest config is, or else in the package", () => {
    expect(commandDir(root, "packages/shop/drizzle", "drizzle")).toEqual({ configs: 1, dir: "packages/shop" });
    expect(commandDir(root, "packages/two/drizzle", "drizzle")).toEqual({ configs: 2, dir: "packages/two" });
    expect(commandDir(root, "packages/users/prisma/migrations", "drizzle")).toEqual({ configs: 1, dir: "." });
    expect(commandDir(root, "packages/shop/drizzle", "prisma")).toEqual({ configs: 0, dir: "packages/shop" });
  });

  it("looks for a folder in one checkout after the other", () => {
    expect(checkoutWith([join(root, "packages/users"), join(root, "packages/shop")], "drizzle")).toBe(join(root, "packages/shop"));
    expect(checkoutWith([root], "drizzle")).toBeUndefined();
  });

  it("has Alembic run where its config is, and with what the project starts Python programs with", async () => {
    await writeFiles(root, {
      "api/alembic.ini": "",
      "api/app/alembic/script.py.mako": "",
      "api/app/pyproject.toml": "",
      "api/uv.lock": "",
      "none/alembic/script.py.mako": "",
      "one/Pipfile": "",
      "one/alembic/script.py.mako": "",
      "one/poetry.lock": "",
      "one/pyproject.toml": "",
      "own/alembic/alembic.ini": "[alembic]\nscript_location = %(here)s\n",
      "site/migrations/alembic.ini": "# script_location = x\n",
      "site/pyproject.toml": "",
    });

    const of = (folder: string) => [alembicCommand(root, folder), commandDir(root, folder, "alembic").dir];

    expect(of("api/app/alembic")).toEqual(["uv run alembic upgrade head", "api"]);
    expect(of("one/alembic")).toEqual(["poetry run alembic upgrade head", "one"]);
    expect(of("none/alembic")).toEqual(["alembic upgrade head", "none"]);
    // Flask-Migrate has its config in the folder itself, and runs where the app is.
    expect(of("site/migrations")).toEqual(["flask db upgrade", "site"]);
    expect(of("own/alembic")).toEqual(["alembic upgrade head", "own/alembic"]);

    expect(alembicConfigs(root, "api/app/alembic")).toEqual(["api/alembic.ini", "api/pyproject.toml"]);
    expect(alembicConfigs(root, "site/migrations")).toEqual(["site/migrations/alembic.ini"]);

    expect([djangoCommand(root, "api"), commandDir(root, "api", "django").dir]).toEqual(["uv run python manage.py migrate", "api"]);
    expect([djangoCommand(root, "."), commandDir(root, ".", "django").dir]).toEqual(["python manage.py migrate", "."]);
    expect(pipenvDir(root, join(root, "one/alembic"))).toBe(join(root, "one"));
    expect(pipenvDir(root, join(root, "none"))).toBe(root);
    expect(pipenvDir(root, root)).toBe(root);
  });

  it("is where the nearest package.json is, also of a folder that this checkout lacks", () => {
    expect(packageDir(root, "packages/shop/drizzle")).toBe("packages/shop");
    expect(packageDir(root, "packages/shop/gone/drizzle")).toBe("packages/shop");
    expect(packageDir(root, "packages/users/prisma/migrations")).toBe(".");
    expect(packageDir(join(root, "packages/users"), "prisma/migrations")).toBe(".");
  });
});

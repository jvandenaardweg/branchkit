import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { writeFiles } from "@branchkit/core/testing/write-files";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { commandDir, packageDir } from "./package-dir";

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

  it("is where the nearest package.json is, also of a folder that this checkout lacks", () => {
    expect(packageDir(root, "packages/shop/drizzle")).toBe("packages/shop");
    expect(packageDir(root, "packages/shop/gone/drizzle")).toBe("packages/shop");
    expect(packageDir(root, "packages/users/prisma/migrations")).toBe(".");
    expect(packageDir(join(root, "packages/users"), "prisma/migrations")).toBe(".");
  });
});

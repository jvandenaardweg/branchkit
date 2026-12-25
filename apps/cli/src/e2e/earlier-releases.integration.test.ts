/**
 * A project that somebody began with an earlier release, after an update of Branchkit: the databases, the settings and the git
 * hook in it are the ones that release made. The releases come from GitHub, and stay in node_modules.
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { computerIn, quote } from "../testing/computer";
import { PROGRAM, TOOLS_OF_PROGRAM } from "../testing/one-file";
import { useServer } from "../testing/server";
import { systemPgMajor } from "../testing/system-pg";

const major = systemPgMajor();

/** The checksum of what each release has for Node. Add one that writes something else than the one before it. */
const RELEASES = [
  ["0.1.1", "0f81e037df377dfe78a984b8ef63328c0b50d0f184f6781fc678a988643ac967"],
  ["0.2.0", "9d05a2677289267b8ee513dbef0a7c603c0d26f3ccb89db5d43f5369fa10746f"],
  ["0.3.0", "8c7174bef8aa9619126b9d08933e035d229e581cd9748045a84811c3fce2e422"],
  ["0.4.0", "f36c5abc86a9eaf37850a59f726f7a0270b63a2f0c2e8806905aa5e82e405a12"],
] as const;

/** The file for Node of a release. */
async function fileOf(version: string, sha256: string): Promise<string> {
  const dir = join(import.meta.dirname, "..", "..", "node_modules", ".cache", "branchkit-releases");
  const file = join(dir, `${version}.cjs`);
  const isRight = (body: Buffer): boolean => createHash("sha256").update(body).digest("hex") === sha256;
  try {
    if (isRight(readFileSync(file))) {
      return file;
    }
  } catch {
    // Not here yet.
  }
  const response = await fetch(`https://github.com/jvandenaardweg/branchkit/releases/download/v${version}/branchkit.cjs`);
  const body = Buffer.from(await response.arrayBuffer());
  expect(isRight(body), `GitHub answered ${response.status} with ${body.length} bytes, which are not ${version}`).toBe(true);
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${file}.${process.pid}`, body);
  renameSync(`${file}.${process.pid}`, file);
  return file;
}

describe.skipIf(major === null)("a project from an earlier release", () => {
  const { sql, uriFor } = useServer(major as number);
  let tmp: string;

  beforeAll(() => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-earlier-")));
  });
  afterAll(() => {
    rmSync(tmp, { force: true, recursive: true });
  });

  // 0.1.1 has no tools of its own, and refuses those of the program for an older server than this.
  it.concurrent.each(RELEASES.slice(PROGRAM !== null && (major as number) < 17 ? 1 : 0))(
    "works on as before: %s",
    async (version, sha256) => {
      const base = `shop${version.replaceAll(".", "")}`;
      const dir = join(tmp, base);
      const [main, sale, tax, docs] = ["shop", "add-sale", "fix-tax", "docs"].map((name) => join(dir, name));
      const [saleDb, taxDb, cartDb] = ["add_sale", "fix_tax", "new_cart"].map((name) => `${base}_dev_${name}`);
      const { git, install, ok, run } = computerIn(dir);
      const json = async (path: string, line: string): Promise<Record<string, unknown>> =>
        JSON.parse(await ok(path, `branchkit ${line} --json`)) as Record<string, unknown>;
      const rows = async (db: string): Promise<string> =>
        (await sql(db, "SELECT * FROM product ORDER BY id")).map(({ id, name }) => `${String(id)} ${String(name)}`).join(", ");
      const names = async (): Promise<string[]> =>
        (await sql("postgres", `SELECT datname FROM pg_database WHERE datname LIKE '%${base}%'`)).map(({ datname }) => String(datname));

      mkdirSync(main);
      git(main, "init", "-q", "-b", "main");
      writeFileSync(join(main, ".gitignore"), ".env*\n");
      writeFileSync(join(main, ".env"), `DATABASE_URL=${uriFor(base)}\n`);
      git(main, "add", "-A");
      git(main, "commit", "-q", "-m", "init");
      await sql("postgres", `CREATE DATABASE ${base}`);
      await sql(base, "CREATE TABLE product (id serial PRIMARY KEY, name text); INSERT INTO product (name) VALUES ('lamp'), ('chair')");

      // What the earlier release does: a copy, a fork of it, a worktree that stays on the base, a branch in the main folder, a
      // merge and a checkpoint. The first one had no branches outside worktrees, and no merge.
      const isFirst = version === "0.1.1";
      const older = `exec ${quote(process.execPath)} ${quote(await fileOf(version, sha256))}`;
      const own = await ok(main, "branchkit --help");
      const back = install(PROGRAM === null ? older : `PATH=${quote(TOOLS_OF_PROGRAM)}:"$PATH" ${older}`);
      expect(await ok(main, "branchkit --version")).toContain(version);
      await ok(main, "branchkit init");
      for (const path of [sale, tax, docs]) {
        git(main, "worktree", "add", "-q", "-b", path.replace(`${dir}/`, ""), path);
      }
      await ok(sale, "branchkit new");
      await ok(tax, "branchkit new --from add-sale");
      await ok(docs, "branchkit use-base");
      await sql(saleDb, "UPDATE product SET name = 'small lamp' WHERE id = 1");
      if (!isFirst) {
        await ok(main, "branchkit hook install");
        git(main, "switch", "-q", "-c", "new-cart");
        await ok(main, "branchkit new");
        git(main, "switch", "-q", "main");
        await ok(main, "branchkit merge add-sale --yes");
      }
      await ok(sale, "branchkit checkpoint save before");
      await sql(saleDb, "INSERT INTO product (name) VALUES ('rug')");
      await sql(base, "UPDATE product SET name = 'big chair' WHERE id = 2");

      // After the update every folder is on the database that it was on.
      back();
      expect(await ok(main, "branchkit --help")).toBe(own);
      const { databases } = await json(main, "tree");
      expect((databases as { name: string }[]).map(({ name }) => name)).toEqual(
        expect.arrayContaining([base, saleDb, taxDb, `ckpt_${saleDb}_before`, `${base}_snapshot`])
      );
      for (const [path, database] of [
        [main, base],
        [sale, saleDb],
        [tax, taxDb],
        [docs, base],
      ]) {
        expect(await json(path, "status")).toMatchObject({ database });
      }
      if (!isFirst) {
        git(main, "switch", "-q", "new-cart");
        expect(readFileSync(join(main, ".env"), "utf8")).toBe(`DATABASE_URL=${uriFor(cartDb)}\n`);
        expect(await json(main, "status")).toMatchObject({ database: cartDb });
        git(main, "switch", "-q", "main");
        expect(readFileSync(join(main, ".env"), "utf8")).toBe(`DATABASE_URL=${uriFor(base)}\n`);
      }

      await ok(sale, "branchkit checkpoint restore before --yes");
      expect(await rows(saleDb)).toBe("1 small lamp, 2 chair");
      await sql(saleDb, "INSERT INTO product (name) VALUES ('desk')");
      const merged = "1 small lamp, 2 big chair, 3 desk";
      const merge = await run(main, "branchkit merge add-sale --yes");
      if (isFirst) {
        // It kept nothing of what the branch began with.
        expect(merge).toMatchObject({ code: 2, err: expect.stringContaining("there is no record of the data") });
        expect(await rows(base)).toBe("1 lamp, 2 big chair");
      } else {
        expect(merge).toMatchObject({ code: 0 });
        expect(await rows(base)).toBe(merged);
        await ok(main, "branchkit merge --undo --yes");
        expect(await rows(base)).toBe("1 small lamp, 2 big chair");
        await ok(main, "branchkit merge add-sale --yes");
        await ok(tax, "branchkit merge main --yes");
        expect(await rows(taxDb)).toBe(merged);
      }

      await ok(tax, "branchkit reset --yes");
      expect(await rows(taxDb)).toBe(await rows(base));
      await sql(taxDb, "UPDATE product SET name = 'old lamp' WHERE id = 1");
      const promoted = await rows(taxDb);
      const { backup } = await json(tax, "promote --yes");
      expect(await rows(base)).toBe(promoted);
      expect(await json(docs, "new")).toMatchObject({ database: `${base}_dev_docs` });
      expect(await rows(`${base}_dev_docs`)).toBe(promoted);

      for (const path of [sale, tax, docs]) {
        git(main, "worktree", "remove", "--force", path);
      }
      git(main, "branch", "-q", "-D", ...(isFirst ? ["docs"] : ["docs", "new-cart"]));
      await ok(main, "branchkit prune --yes");
      expect((await names()).toSorted()).toEqual([base, backup, `${base}_snapshot`]);
    },
    300_000
  );
});

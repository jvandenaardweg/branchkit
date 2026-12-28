/**
 * A project that somebody began with an earlier release, after an update of Branchkit: the databases, the settings and the git
 * hook in it are the ones that release made. The releases come from GitHub, and stay in node_modules.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { quoted } from "../output/text";
import { computerIn } from "../testing/computer";
import { PROGRAM, TOOLS_OF_PROGRAM } from "../testing/one-file";
import { makeProducts } from "../testing/products";
import { useServer } from "../testing/server";
import { systemPgMajor } from "../testing/system-pg";

const major = systemPgMajor();

interface Release {
  /** The oldest server that it takes the tools of the program for: it has none of its own. */
  oldestPostgres?: number;
  /** The checksum of what it has for Node. */
  sha256: string;
  version: string;
}

/** Add one that writes something else than the one before it. */
const RELEASES: Release[] = [
  { oldestPostgres: 17, sha256: "0f81e037df377dfe78a984b8ef63328c0b50d0f184f6781fc678a988643ac967", version: "0.1.1" },
  { sha256: "9d05a2677289267b8ee513dbef0a7c603c0d26f3ccb89db5d43f5369fa10746f", version: "0.2.0" },
  { sha256: "8c7174bef8aa9619126b9d08933e035d229e581cd9748045a84811c3fce2e422", version: "0.3.0" },
  { sha256: "f36c5abc86a9eaf37850a59f726f7a0270b63a2f0c2e8806905aa5e82e405a12", version: "0.4.0" },
];

/** The file for Node of a release. */
async function fileOf({ sha256, version }: Release): Promise<string> {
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

  const url = `https://github.com/jvandenaardweg/branchkit/releases/download/v${version}/branchkit.cjs`;
  const download = `${file}.${process.pid}`;

  mkdirSync(dir, { recursive: true });
  // The Macs of GitHub can't always reach a server the first time.
  await promisify(execFile)("curl", ["-fsSL", "--connect-timeout", "20", "--retry", "5", "--retry-all-errors", "-o", download, url]);
  expect(isRight(readFileSync(download)), `what GitHub gave is not ${version}`).toBe(true);
  renameSync(download, file);

  return file;
}

describe.skipIf(major === null)("a project from an earlier release", () => {
  const server = useServer(major as number);
  const { sql, uriFor } = server;
  let tmp: string;

  beforeAll(() => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-earlier-")));
  });

  afterAll(() => {
    rmSync(tmp, { force: true, recursive: true });
  });

  it.concurrent.each(RELEASES.filter(({ oldestPostgres = 0 }) => PROGRAM === null || (major as number) >= oldestPostgres))(
    "works on as before: $version",
    async (release) => {
      const { version } = release;
      const base = `shop${version.replaceAll(".", "")}`;
      const dir = join(tmp, base);
      const [main, sale, tax, login] = ["shop", "add-sale", "fix-tax", "add-login"].map((name) => join(dir, name));
      const [saleDb, taxDb, cartDb] = ["add_sale", "fix_tax", "new_cart"].map((name) => `${base}_dev_${name}`);
      const computer = computerIn(dir);
      const { git, install, json, ok, run } = computer;
      const { dbNames, rows } = await makeProducts(computer, server, main, base, uriFor(base));

      // What the earlier release does: a copy, a fork of it, a worktree that stays on the base, a branch in the main folder, a
      // merge and a checkpoint. The first one had no branches outside worktrees, and no merge.
      const isFirst = version === "0.1.1";
      const older = `exec ${quoted(process.execPath)} ${quoted(await fileOf(release))}`;
      const help = await ok(main, "branchkit --help");

      install(PROGRAM === null ? older : `PATH=${quoted(TOOLS_OF_PROGRAM)}:"$PATH" ${older}`);
      expect(await ok(main, "branchkit --version")).toContain(version);
      await ok(main, "branchkit init");

      for (const path of [sale, tax, login]) {
        git(main, "worktree", "add", "-q", "-b", path.replace(`${dir}/`, ""), path);
      }

      await ok(sale, "branchkit new");
      await ok(tax, "branchkit new --from add-sale");
      await ok(login, "branchkit use-base");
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
      install();
      expect(await ok(main, "branchkit --help")).toBe(help);
      const { databases } = await json(main, "tree");

      expect((databases as { name: string }[]).map(({ name }) => name)).toEqual(
        expect.arrayContaining([base, saleDb, taxDb, `ckpt_${saleDb}_before`, `${base}_snapshot`])
      );

      for (const [path, database] of [
        [main, base],
        [sale, saleDb],
        [tax, taxDb],
        [login, base],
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
      expect(await json(login, "new")).toMatchObject({ database: `${base}_dev_add_login` });
      expect(await rows(`${base}_dev_add_login`)).toBe(promoted);

      for (const path of [sale, tax, login]) {
        git(main, "worktree", "remove", "--force", path);
      }

      git(main, "branch", "-q", "-D", ...(isFirst ? ["add-login"] : ["add-login", "new-cart"]));
      await ok(main, "branchkit prune --yes");
      expect(await dbNames()).toEqual([base, backup, `${base}_snapshot`]);
    },
    600_000
  );
});

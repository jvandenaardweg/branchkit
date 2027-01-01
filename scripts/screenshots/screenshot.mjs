// Takes the screenshots for a pull request. README.md next to this file says how to use it.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { shootDesktop, shootWebsite } from "./pages.mjs";
import { putPictures } from "./put.mjs";
import { openShop } from "./shop.mjs";
import { shootTerminal } from "./terminal.mjs";

const REPO = join(import.meta.dirname, "../..");
/** The one that the tests of the website use. */
const { chromium } = createRequire(join(REPO, "apps/www/package.json"))("playwright-core");
const OUT = join(REPO, ".screenshots");

const USAGE = `pnpm screenshot cli <name> [--in <branch>] [--setup <line>] [--rows <count>] [--ref <ref>] <step>...
pnpm screenshot desktop <name> [--ref <ref>] <screen>
pnpm screenshot web <name> [--ref <ref>] <path>
pnpm screenshot put <pull request> <picture>...`;

/** The Chrome of this computer. A cloud session has none, but it has the Chromium of Playwright. */
function openBrowser() {
  const executablePath = [process.env.CHROME_PATH, "/opt/pw-browsers/chromium"].find((path) => path && existsSync(path));

  return chromium.launch({
    // Playwright would end this script at once, with the rest still there.
    handleSIGHUP: false,
    handleSIGINT: false,
    handleSIGTERM: false,
    // Chrome refuses to start as root with its sandbox, and in a container there is nobody else.
    args: process.getuid() === 0 ? ["--no-sandbox"] : [],
    ...(executablePath ? { executablePath } : { channel: "chrome" }),
  });
}

/** A checkout of `ref` until this script ends, or this one. */
function checkout(ref) {
  if (ref === undefined) {
    return REPO;
  }

  const temp = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-ref-")));
  const root = join(temp, "branchkit");
  const quiet = (file, args) => execFileSync(file, args, { cwd: REPO, stdio: "pipe" });

  process.once("exit", () => {
    try {
      quiet("git", ["worktree", "remove", "--force", root]);
    } catch {
      // It was never made, such as for a ref that isn't there.
    }

    rmSync(temp, { force: true, recursive: true });
  });

  quiet("git", ["worktree", "add", "--detach", root, ref]);
  quiet("pnpm", ["--dir", root, "install", "--frozen-lockfile", "--ignore-scripts", "--prefer-offline"]);

  return root;
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    in: { default: "add-sale", type: "string" },
    ref: { type: "string" },
    rows: { default: "40", type: "string" },
    setup: { type: "string" },
  },
});

const [kind, name, ...rest] = positionals;

const KINDS = {
  cli: async (browser, { path, root }) => {
    const shop = await openShop(root);

    if (values.setup) {
      shop.run(values.in, values.setup);
    }

    await shootTerminal(browser, { cwd: shop.folderOf(values.in), env: shop.env, path, rows: Number(values.rows), steps: rest });
  },
  desktop: (browser, { path, root }) => shootDesktop(browser, { path, root, where: rest[0] }),
  web: (browser, { path, root }) => shootWebsite(browser, { path, root, where: rest[0] }),
};

async function main() {
  if (kind === "put") {
    return putPictures(name, rest);
  }

  mkdirSync(OUT, { recursive: true });
  await KINDS[kind](await openBrowser(), { path: join(OUT, name), root: checkout(values.ref) });

  return `Saved ${name} in .screenshots. Look at each picture before you put it in a pull request.`;
}

if (rest.length === 0 || !(kind === "put" || kind in KINDS)) {
  console.error(USAGE);
  process.exit(1);
}

// What was made for a picture is removed on "exit", so also after an error or Ctrl+C.
for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"]) {
  process.once(signal, () => process.exit(1));
}

try {
  console.log(await main());
  process.exit();
} catch (error) {
  // pnpm says what went wrong on stdout.
  console.error([error.message, error.stdout].filter(Boolean).join("\n"));
  process.exit(1);
}

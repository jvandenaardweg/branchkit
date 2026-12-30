/** Which package of a project a folder with migrations belongs to. The folders here are relative to the checkout, which is ".". */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** `folder` and the folders above it that are in the checkout at `root`, that one last. */
function upFrom(root: string, folder: string): string[] {
  const parts = folder.split("/");

  return [...parts.map((_, index) => parts.slice(0, parts.length - index).join("/")).filter((path) => existsSync(join(root, path))), "."];
}

/** The nearest folder above `folder` with a `package.json`. */
export function packageDir(root: string, folder: string): string {
  return upFrom(root, folder).find((path) => existsSync(join(root, path, "package.json"))) ?? ".";
}

/**
 * Where a command of `tool` for the migrations in `folder` runs: in the nearest folder above it with a config of the tool, such as
 * `drizzle.config.ts`, and how many that has. Without any, in that of the package.
 */
export function commandDir(root: string, folder: string, tool: "drizzle" | "prisma"): { configs: number; dir: string } {
  for (const dir of upFrom(root, folder)) {
    const configs = readdirSync(join(root, dir)).filter((name) => name.startsWith(tool) && name.includes(".config.")).length;

    if (configs > 0) {
      return { configs, dir };
    }
  }

  return { configs: 0, dir: packageDir(root, folder) };
}

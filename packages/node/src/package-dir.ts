/** Which package of a project a folder with migrations belongs to. The folders here are relative to the checkout, which is ".". */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix, relative } from "node:path";

/** `folder` and the folders above it that are in the checkout at `root`, that one last. */
function upFrom(root: string, folder: string): string[] {
  const parts = folder.split("/");

  return [...parts.map((_, index) => parts.slice(0, parts.length - index).join("/")).filter((path) => existsSync(join(root, path))), "."];
}

/** The nearest of `folder` and those above it with the file `name`. */
const nearestWith = (root: string, folder: string, name: string): string | undefined =>
  upFrom(root, folder).find((path) => existsSync(join(root, path, name)));

/** The first of the checkouts `dirs` that has `folder`. */
export const checkoutWith = (dirs: string[], folder: string): string | undefined => dirs.find((dir) => existsSync(join(dir, folder)));

/** The nearest folder above `folder` with a `package.json`. */
export function packageDir(root: string, folder: string): string {
  return nearestWith(root, folder, "package.json") ?? ".";
}

/** The folder with the Pipfile for a command in `cwd`, a folder in the checkout at `root`. */
export const pipenvDir = (root: string, cwd: string): string => join(root, nearestWith(root, relative(root, cwd), "Pipfile") ?? ".");

/** The config of Alembic. It can be in the folder with the migrations itself. */
export const ALEMBIC_CONFIG = "alembic.ini";

/** What starts a program of a Python project, by the lock file that the project has. */
const PYTHON_RUNNERS = [
  ["uv.lock", "uv run "],
  ["poetry.lock", "poetry run "],
  ["pdm.lock", "pdm run "],
  ["Pipfile.lock", "pipenv run "],
];

const hasOwnConfig = (root: string, folder: string): boolean => existsSync(join(root, folder, ALEMBIC_CONFIG));

/** Whether Flask-Migrate made the migrations in `folder`. Its config doesn't say where those are, which only its own command can do without. */
const isFlask = (root: string, folder: string): boolean =>
  hasOwnConfig(root, folder) && !/^script_location\s*=/m.test(readFileSync(join(root, folder, ALEMBIC_CONFIG), "utf8"));

/** The files that can have Alembic's settings for the migrations in `folder`. */
export const alembicConfigs = (root: string, folder: string): string[] =>
  isFlask(root, folder)
    ? [`${folder}/${ALEMBIC_CONFIG}`]
    : [ALEMBIC_CONFIG, "pyproject.toml"].map((name) => posix.join(alembicDir(root, folder), name));

/** What starts Python for the code in `folder`. */
function pythonRunner(root: string, folder: string): string {
  const files = new Set(upFrom(root, folder).flatMap((dir) => readdirSync(join(root, dir))));

  return PYTHON_RUNNERS.find(([lock]) => files.has(lock))?.[1] ?? "";
}

/** The command that runs what a database lacks of the migrations in `folder`, which is Alembic's. */
export const alembicCommand = (root: string, folder: string): string =>
  `${pythonRunner(root, folder)}${isFlask(root, folder) ? "flask db upgrade" : "alembic upgrade head"}`;

/** The same for Django, whose `manage.py` is in `folder`. */
export const djangoCommand = (root: string, folder: string): string => `${pythonRunner(root, folder)}python manage.py migrate`;

/** Where that command runs. Since 1.16, the config can also be in `pyproject.toml`. */
function alembicDir(root: string, folder: string): string {
  const above = dirname(folder);
  const [beside] = upFrom(root, above);

  if (isFlask(root, folder)) {
    return beside;
  }

  if (hasOwnConfig(root, folder)) {
    return folder;
  }

  return nearestWith(root, above, ALEMBIC_CONFIG) ?? nearestWith(root, above, "pyproject.toml") ?? beside;
}

/** The tools whose command runs in a folder of its own. */
export type MigrationTool = "alembic" | "django" | "drizzle" | "prisma";

/**
 * Where a command of `tool` for the migrations in `folder` runs: in the nearest folder above it with a config of the tool, such as
 * `drizzle.config.ts`, and how many that has. Without any, in that of the package. Alembic never has to be told which config: it is always one.
 */
export function commandDir(root: string, folder: string, tool: MigrationTool = "prisma"): { configs: number; dir: string } {
  if (tool === "django") {
    return { configs: 1, dir: folder };
  }

  if (tool === "alembic") {
    return { configs: 1, dir: alembicDir(root, folder) };
  }

  for (const dir of upFrom(root, folder)) {
    const configs = readdirSync(join(root, dir)).filter((name) => name.startsWith(tool) && name.includes(".config.")).length;

    if (configs > 0) {
      return { configs, dir };
    }
  }

  return { configs: 0, dir: packageDir(root, folder) };
}

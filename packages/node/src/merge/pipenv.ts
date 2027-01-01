/** `pipenv run` puts the `.env` beside the Pipfile over the variables that it is started with. */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** In single quotes, python-dotenv only changes these two. */
const quoted = (value: string): string => `'${value.replaceAll(/[\\']/g, String.raw`\$&`)}'`;

/**
 * Calls `run` with the variables for `command`. For pipenv those lead to a copy of its `.env` with the ones of `env` at the end, where they win.
 * `dir`: the folder with the Pipfile.
 */
export async function withPipenvFile(
  command: string,
  dir: string,
  env: Record<string, string>,
  run: (env: Record<string, string>) => Promise<void>
): Promise<void> {
  if (!command.startsWith("pipenv run ")) {
    return run(env);
  }

  const file = process.env.PIPENV_DOTENV_LOCATION ?? join(dir, ".env");
  const own = existsSync(file) ? readFileSync(file, "utf8") : "";
  const lines = Object.entries(env).map(([name, value]) => `${name}=${quoted(value)}`);
  const temp = mkdtempSync(join(tmpdir(), "branchkit-env-"));
  const copy = join(temp, ".env");

  try {
    writeFileSync(copy, [own, ...lines, ""].join("\n"), { mode: 0o600 });

    return await run({ ...env, PIPENV_DOTENV_LOCATION: copy });
  } finally {
    rmSync(temp, { force: true, recursive: true });
  }
}

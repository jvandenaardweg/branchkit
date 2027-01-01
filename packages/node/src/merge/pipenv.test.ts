import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { withPipenvFile } from "./pipenv";

const env = { DATABASE_URL: String.raw`postgres://me:it's\a@localhost/copy` };
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bk-pipenv-"));
  vi.stubEnv("PIPENV_DOTENV_LOCATION", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { force: true, recursive: true });
});

/** What is in the file that pipenv would load, and where that was. */
async function load(command: string): Promise<{ file?: string; text?: string }> {
  let file: string | undefined;
  let text: string | undefined;

  await withPipenvFile(command, dir, env, (given) => {
    expect(given).toMatchObject(env);
    file = given.PIPENV_DOTENV_LOCATION;
    text = file && readFileSync(file, "utf8");

    return Promise.resolve();
  });

  return { file, text };
}

const OURS = String.raw`DATABASE_URL='postgres://me:it\'s\\a@localhost/copy'`;

it("gives pipenv its own .env with our variables last, and removes that copy", async () => {
  expect((await load("pipenv run alembic upgrade head")).text).toBe(`\n${OURS}\n`);

  writeFileSync(join(dir, ".env"), "DATABASE_URL=branch\nSECRET=x");
  const { file, text } = await load("pipenv run alembic upgrade head");

  expect(text).toBe(`DATABASE_URL=branch\nSECRET=x\n${OURS}\n`);
  expect(existsSync(file as string)).toBe(false);

  writeFileSync(join(dir, "other.env"), "SECRET=y");
  vi.stubEnv("PIPENV_DOTENV_LOCATION", join(dir, "other.env"));
  expect((await load("pipenv run alembic upgrade head")).text).toBe(`SECRET=y\n${OURS}\n`);
});

it("leaves another command as it is", async () => {
  expect(await load("uv run alembic upgrade head")).toEqual({ file: undefined, text: undefined });
});

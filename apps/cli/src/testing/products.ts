/**
 * The project of the end-to-end tests: a repo on a base with two products, a lamp and a chair.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Computer } from "./computer";
import type { Server } from "./server";

export interface Products {
  /** The databases on the server with the name of the base in theirs. */
  dbNames(): Promise<string[]>;
  /** The products in `db`: `1 lamp, 2 chair`. */
  rows(db: string): Promise<string>;
}

/** Make the repo at `path`, whose env file leads to `url`, and the database `base`. */
export async function makeProducts({ git }: Computer, { sql }: Server, path: string, base: string, url: string): Promise<Products> {
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, ".gitignore"), ".env*\n");
  writeFileSync(join(path, ".env"), `DATABASE_URL=${url}\n`);
  git(path, "init", "-q", "-b", "main");
  git(path, "add", "-A");
  git(path, "commit", "-q", "-m", "init");
  await sql("postgres", `CREATE DATABASE ${base}`);
  await sql(base, "CREATE TABLE product (id serial PRIMARY KEY, name text); INSERT INTO product (name) VALUES ('lamp'), ('chair')");

  return {
    dbNames: async () =>
      (await sql("postgres", `SELECT datname FROM pg_database WHERE datname LIKE '%${base}%' ORDER BY datname`)).map(({ datname }) =>
        String(datname)
      ),
    rows: async (db) =>
      (await sql(db, "SELECT * FROM product ORDER BY id")).map(({ id, name }) => `${String(id)} ${String(name)}`).join(", "),
  };
}

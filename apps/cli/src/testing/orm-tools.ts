/**
 * Prisma and Drizzle, for a test that works on a project with the real ones: what their own init writes, how somebody makes a
 * migration with them, and what they say of a database. They are installed in tests/fixtures.
 */
import { readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type Computer, ended } from "./computer";

export interface OrmTool {
  /** Fails unless the database that DATABASE_URL leads to is exactly what the code says. */
  check(computer: Computer, path: string, prefix?: string): Promise<void>;
  /** What a new project has, by path. */
  files: Record<string, string>;
  /** The package in tests/fixtures that has it. */
  fixture: string;
  /** The oldest Postgres that it works with, where that is newer than the oldest of Branchkit. */
  from?: number;
  /** Write a migration for what changed in the schema, and run it: with `prefix`, such as `branchkit run -- `, before each command. */
  migrate(computer: Computer, path: string, name: string, prefix?: string): Promise<void>;
  name: string;
  /** Runs what is not on the database yet. */
  runs: string;
  /** Where the schema is, and what a column looks like in it. */
  schema: { column(name: string): string; file: string };
  /** Finish a `git merge` that stopped at files that the tool writes, which both branches changed. */
  settle?(computer: Computer, path: string): Promise<void>;
}

const DOTENV = 'import "dotenv/config";\n';

const PRISMA_MODELS = `
model Product {
  id    Int    @id @default(autoincrement())
  name  String @unique
  price Int

  @@map("product")
}

model Customer {
  id   Int    @id @default(autoincrement())
  name String

  @@map("customer")
}
`;

/** `prisma migrate dev` wants somebody at a terminal. */
async function inTerminal(computer: Computer, path: string, line: string): Promise<void> {
  const { code, out } = await ended(computer.start(path, line, { terminal: "120x40" }));
  if (code !== 0) {
    throw new Error(`${line} ended with ${code}:\n${out}`);
  }
}

const prisma6: OrmTool = {
  async check(computer, path, prefix = "") {
    await computer.ok(path, `${prefix}npx prisma migrate status`);
    const both = "--from-schema-datasource prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma";
    await computer.ok(path, `${prefix}npx prisma migrate diff ${both} --exit-code`);
  },
  files: {
    "prisma/schema.prisma": `datasource db {\n  provider = "postgresql"\n  url      = env("DATABASE_URL")\n}\n${PRISMA_MODELS}`,
  },
  fixture: "prisma-app",
  migrate: (computer, path, name, prefix = "") => inTerminal(computer, path, `${prefix}npx prisma migrate dev --name ${name}`),
  name: "Prisma 6",
  runs: "npx prisma migrate deploy",
  schema: { column: (name) => `${name} Int?`, file: "prisma/schema.prisma" },
};

const prisma7: OrmTool = {
  ...prisma6,
  async check(computer, path, prefix = "") {
    await computer.ok(path, `${prefix}npx prisma migrate status`);
    const both = "--from-config-datasource --to-schema prisma/schema.prisma";
    await computer.ok(path, `${prefix}npx prisma migrate diff ${both} --exit-code`);
  },
  files: {
    "prisma.config.ts": `${DOTENV}import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: { url: process.env["DATABASE_URL"] },
});
`,
    "prisma/schema.prisma": `datasource db {\n  provider = "postgresql"\n}\n${PRISMA_MODELS}`,
  },
  fixture: "prisma-7-app",
  name: "Prisma 7",
};

const prisma8: OrmTool = {
  check: async (computer, path, prefix = "") => void (await computer.ok(path, `${prefix}npx prisma db verify`)),
  files: {
    "prisma.config.ts": `${DOTENV}import { defineConfig as ormConfig } from "@prisma/orm-postgres/config";
import { definePrismaConfig } from "prisma/config";

export default definePrismaConfig({
  orm: ormConfig({ contract: "./prisma/schema.prisma", db: { connection: process.env["DATABASE_URL"]! } }),
});
`,
    "prisma/schema.prisma": `// use prisma-8\n\ncapabilities {\n  +postgres15\n  +postgresDriver\n}\n${PRISMA_MODELS}`,
  },
  fixture: "prisma-8-app",
  from: 15,
  async migrate(computer, path, name, prefix = "") {
    await computer.ok(path, "npx prisma contract emit");
    await computer.ok(path, `npx prisma migration plan --name ${name}`);
    await computer.ok(path, `${prefix}npx prisma db migrate`);
  },
  name: "Prisma 8",
  runs: "npx prisma db migrate",
  schema: { column: (name) => `${name} Int?`, file: "prisma/schema.prisma" },
  // Both branches planned from the same contract, so what they came to is one migration away from either: for the database of
  // this branch, and for the base, which has the other one's.
  async settle(computer, path) {
    computer.git(path, "checkout", "--ours", ".");
    await computer.ok(path, "npx prisma contract emit");
    const [other] = computer
      .git(path, "diff", "--name-only", "--diff-filter=A", "HEAD", "--", "migrations/app/*/migration.json")
      .split("\n");
    await computer.ok(path, "npx prisma migration plan --name with_main");
    await computer.ok(path, `npx prisma migration plan --name for_main --from ${other.replace("/migration.json", "")}`);
  },
};

interface Journal {
  entries: { idx: number; tag: string; when: number }[];
}

interface Snapshot {
  id: string;
  tables: Record<string, unknown>;
}

const drizzle: OrmTool = {
  async check(computer, path, prefix = "") {
    const said = await computer.ok(path, `${prefix}npx drizzle-kit push --verbose`);
    if (!said.includes("No changes detected")) {
      throw new Error(`the database was not what the code says:\n${said}`);
    }
  },
  files: {
    "drizzle.config.ts": `${DOTENV}import { defineConfig } from "drizzle-kit";

export default defineConfig({
  out: "./drizzle",
  schema: "./src/db/schema.ts",
  dialect: "postgresql",
  dbCredentials: { url: process.env.DATABASE_URL! },
});
`,
    "src/db/schema.ts": `import { integer, pgTable, serial, text } from "drizzle-orm/pg-core";

export const product = pgTable("product", {
  id: serial().primaryKey(),
  name: text().notNull().unique(),
  price: integer().notNull(),
});

export const customer = pgTable("customer", {
  id: serial().primaryKey(),
  name: text().notNull(),
});
`,
  },
  fixture: "drizzle-app",
  async migrate(computer, path, name, prefix = "") {
    await computer.ok(path, `npx drizzle-kit generate --name ${name}`);
    await computer.ok(path, `${prefix}npx drizzle-kit migrate`);
  },
  name: "Drizzle",
  runs: "npx drizzle-kit migrate",
  schema: { column: (name) => `${name}: integer(),`, file: "src/db/schema.ts" },
  // The journal gets the migrations of both, in the order that they were made in, and the newest snapshot what both changed.
  settle(computer, path) {
    const [ours, theirs] = ["HEAD", "MERGE_HEAD"].map((ref) => {
      const read = (name: string): unknown => JSON.parse(computer.git(path, "show", `${ref}:drizzle/meta/${name}`));
      return { journal: read("_journal.json") as Journal, snapshot: read("0001_snapshot.json") as Snapshot };
    });
    const all = new Map([...theirs.journal.entries, ...ours.journal.entries].map((entry) => [entry.tag, entry]));
    const entries = [...all.values()].sort((a, b) => a.when - b.when).map((entry, idx) => ({ ...entry, idx }));
    const product = "public.product";
    const tables = { ...ours.snapshot.tables, [product]: theirs.snapshot.tables[product] };
    for (const [name, content] of Object.entries({
      "_journal.json": { ...ours.journal, entries },
      "0001_snapshot.json": theirs.snapshot,
      "0002_snapshot.json": { ...ours.snapshot, prevId: theirs.snapshot.id, tables },
    })) {
      writeFileSync(join(path, "drizzle", "meta", name), JSON.stringify(content, null, 2));
    }
    return Promise.resolve();
  },
};

export const ORM_TOOLS: OrmTool[] = [prisma6, prisma7, prisma8, drizzle];

/** What `npm install` does in a checkout. */
export function installIn(path: string, { fixture }: OrmTool): void {
  const root = join(import.meta.dirname, "..", "..", "..", "..");
  symlinkSync(join(root, "tests", "fixtures", fixture, "node_modules"), join(path, "node_modules"));
}

/** Add an optional number to `table` in the schema of the checkout at `path`, after its last column. */
export function addColumn(path: string, { schema }: OrmTool, table: "customer" | "product", name: string): void {
  const file = join(path, schema.file);
  const text = readFileSync(file, "utf8");
  const [at, last] = table === "product" ? [0, /^( +)price\b.*$/m] : [text.search(/customer/i), /^( +)name\b.*$/m];
  const added = text.slice(at).replace(last, (line, indent: string) => `${line}\n${indent}${schema.column(name)}`);
  writeFileSync(file, text.slice(0, at) + added);
}

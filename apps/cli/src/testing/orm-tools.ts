/**
 * Prisma and Drizzle, for a test that works on a project with the real ones: what their own init writes, how somebody makes a
 * migration with them, and what they say of a database. They are installed in tests/fixtures.
 */
import { readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Computer } from "./computer";

export interface OrmTool {
  /** Fails unless the database that DATABASE_URL leads to is exactly what the code says. */
  check(computer: Computer, path: string, prefix?: string): Promise<void>;
  /** What a new project has, by path. */
  files: Record<string, string>;
  /** The package in tests/fixtures that has it. */
  fixture: string;
  /** The oldest Postgres that it works with, where that is newer than the oldest of Branchkit. */
  oldestPostgres?: number;
  /** Write a migration for what changed in the schema, and run it: with `prefix`, such as `branchkit run -- `, before each command. */
  migrate(computer: Computer, path: string, name: string, prefix?: string): Promise<void>;
  name: string;
  /** Runs what is not on the database yet. */
  applyCommand: string;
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
  const { code, out } = await computer.sit(path, line, "120x40").ended;

  if (code !== 0) {
    throw new Error(`${line} ended with ${code}:\n${out}`);
  }
}

/** Compare what `both` names: the database, and the schema in the code. */
const checkWith =
  (both: string): OrmTool["check"] =>
  async (computer, path, prefix = "") => {
    await computer.ok(path, `${prefix}npx prisma migrate status`);
    await computer.ok(path, `${prefix}npx prisma migrate diff ${both} --exit-code`);
  };

const prisma6: OrmTool = {
  check: checkWith("--from-schema-datasource prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma"),
  files: {
    "prisma/schema.prisma": `datasource db {\n  provider = "postgresql"\n  url      = env("DATABASE_URL")\n}\n${PRISMA_MODELS}`,
  },
  fixture: "prisma-app",
  migrate: (computer, path, name, prefix = "") => inTerminal(computer, path, `${prefix}npx prisma migrate dev --name ${name}`),
  name: "Prisma 6",
  applyCommand: "npx prisma migrate deploy",
  schema: { column: (name) => `${name} Int?`, file: "prisma/schema.prisma" },
};

const prisma7: OrmTool = {
  ...prisma6,
  check: checkWith("--from-config-datasource --to-schema prisma/schema.prisma"),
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
  oldestPostgres: 15,
  async migrate(computer, path, name, prefix = "") {
    await computer.ok(path, "npx prisma contract emit");
    await computer.ok(path, `npx prisma migration plan --name ${name}`);
    await computer.ok(path, `${prefix}npx prisma db migrate`);
  },
  name: "Prisma 8",
  applyCommand: "npx prisma db migrate",
  schema: prisma6.schema,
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
  entries: object[];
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
  applyCommand: "npx drizzle-kit migrate",
  schema: { column: (name) => `${name}: integer(),`, file: "src/db/schema.ts" },
  // The migration of this branch goes after the other one, with a snapshot of what the merged schema is.
  async settle(computer, path) {
    const meta = join(path, "drizzle", "meta");
    const read = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));
    const { entries: ours } = JSON.parse(computer.git(path, "show", "HEAD:drizzle/meta/_journal.json")) as Journal;

    computer.git(path, "checkout", "--theirs", "drizzle/meta");
    const theirs = read(join(meta, "_journal.json")) as Journal;
    const { id } = read(join(meta, "0001_snapshot.json")) as { id: string };

    await computer.ok(path, "npx drizzle-kit generate --dialect postgresql --schema src/db/schema.ts --out ../merged");
    const merged = read(join(path, "..", "merged", "meta", "0000_snapshot.json")) as object;
    const entries = [...theirs.entries, { ...ours[1], idx: 2 }];

    writeFileSync(join(meta, "_journal.json"), JSON.stringify({ ...theirs, entries }, null, 2));
    writeFileSync(join(meta, "0002_snapshot.json"), JSON.stringify({ ...merged, prevId: id }, null, 2));
  },
};

/** Since 1.0, two branches don't write the same file, so there is nothing to settle. */
const drizzle1: OrmTool = { ...drizzle, fixture: "drizzle-1-app", name: "Drizzle 1", settle: undefined };

/** The same, in a project that gave the table in which Drizzle notes its migrations another name. */
const withOwnLog = (tool: OrmTool): OrmTool => ({
  ...tool,
  files: {
    ...tool.files,
    "drizzle.config.ts": tool.files["drizzle.config.ts"].replace(
      "  out:",
      '  migrations: { schema: "audit", table: "Change log" },\n  out:'
    ),
  },
  name: `${tool.name} audit`,
});

export const ORM_TOOLS: OrmTool[] = [prisma6, prisma7, prisma8, drizzle, drizzle1, withOwnLog(drizzle), withOwnLog(drizzle1)];

/** The same project before and after an upgrade that gives the migrations other names. */
export const DRIZZLE_UPGRADE = { after: drizzle1, before: drizzle };

/** What `npm install` does in a checkout, also over another version. */
export function installIn(path: string, { fixture }: OrmTool): void {
  const root = join(import.meta.dirname, "..", "..", "..", "..");

  rmSync(join(path, "node_modules"), { force: true });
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

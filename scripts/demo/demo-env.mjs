#!/usr/bin/env node
/**
 * Demo environment for product screenshots — fictional projects only.
 *
 * Builds a throwaway Postgres cluster (port 5433) plus five made-up project repos
 * under ~/Demo, with one "hero" project (Helpdeck) fully staged: worktrees in every
 * migration state, seed data, backups, orphans, and a data diff. The other four
 * projects exist so the sidebar looks populated. Nothing here touches the real
 * dev cluster on 5432 or the real app config (the app is launched with
 * BRANCHKIT_USER_DATA pointing into the demo dir — see `app` below and
 * scripts/demo/README.md).
 *
 * Usage: node scripts/demo/demo-env.mjs <command>
 *   up                        build everything (refuses if the demo root already exists)
 *   nuke                      stop the cluster and delete the demo root
 *   pg start|stop|status      control the demo cluster
 *   stage <s> / unstage <s>   toggle a situation: origin-drift | slug-collision | outage
 *   app [fresh]               launch the desktop app (dev), isolated + auto-seeded with
 *                             the five projects; "fresh" = empty state (onboarding shots)
 *   info                      print paths, URLs and the demo databases
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEMO_ROOT = process.env.BRANCHKIT_DEMO_ROOT ?? join(homedir(), "Demo");
const INFRA = join(DEMO_ROOT, ".branchkit-demo");
const PGDATA = join(INFRA, "pgdata");
const PGLOG = join(INFRA, "pg.log");
const ORIGINS = join(INFRA, "origins");
const APP_DATA = join(INFRA, "app-data");
const PGPORT = "5433";
const PGUSER = "demo";

const HERO = "helpdeck";
const HERO_DIR = join(DEMO_ROOT, HERO);
const HERO_DB = "helpdeck_development";
const url = (db) => `postgres://${PGUSER}@localhost:${PGPORT}/${db}`;

// ---------------------------------------------------------------- shell helpers

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: "utf8", stdio: ["pipe", "pipe", "inherit"], ...opts });
}

let pgBinDir = null;

function pgBin(name) {
  if (pgBinDir === null) {
    try {
      run("initdb", ["--version"]);
      pgBinDir = "";
    } catch (error) {
      const brew = "/opt/homebrew/opt/postgresql@18/bin";

      if (!existsSync(join(brew, "initdb"))) {
        throw new Error("initdb not found — install postgresql (brew install postgresql@18)", { cause: error });
      }

      pgBinDir = brew;
    }
  }

  return pgBinDir ? join(pgBinDir, name) : name;
}

function psql(db, sql) {
  return run(pgBin("psql"), ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-h", "localhost", "-p", PGPORT, "-U", PGUSER, "-d", db, "-c", sql]);
}

/** Multi-statement SQL via stdin so CREATE INDEX etc. auto-commit per statement. */
function psqlScript(db, sql) {
  return run(pgBin("psql"), ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-h", "localhost", "-p", PGPORT, "-U", PGUSER, "-d", db, "-f", "-"], {
    input: sql,
  });
}

function createDb(name, template) {
  psql("postgres", `CREATE DATABASE ${name}${template ? ` TEMPLATE ${template}` : ""};`);
}

function comment(db, meta) {
  psql("postgres", `COMMENT ON DATABASE ${db} IS '${JSON.stringify(meta)}';`);
}

function git(dir, args, env = {}) {
  return run("git", ["-C", dir, ...args], { env: { ...process.env, ...env } });
}

function commitAll(dir, message, { name, email, when }) {
  git(dir, ["add", "-A"]);
  const date = when.toISOString();

  git(dir, ["commit", "-q", "-m", message], {
    GIT_AUTHOR_NAME: name,
    GIT_AUTHOR_EMAIL: email,
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_NAME: name,
    GIT_COMMITTER_EMAIL: email,
    GIT_COMMITTER_DATE: date,
  });
}

function write(base, files) {
  for (const [rel, content] of Object.entries(files)) {
    const path = join(base, rel);

    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
}

const daysAgo = (n) => new Date(Date.now() - n * 86_400_000);
const hoursAgo = (n) => new Date(Date.now() - n * 3_600_000);
const minutesAgo = (n) => new Date(Date.now() - n * 60_000);
const stamp = (d) => d.toISOString().replace(/[-T:]/g, "").slice(0, 14);
const sha256 = (s) => createHash("sha256").update(s).digest("hex");

// ---------------------------------------------------------------- prisma ledger

const LEDGER_DDL = `CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
  "id" varchar(36) NOT NULL PRIMARY KEY,
  "checksum" varchar(64) NOT NULL,
  "finished_at" timestamptz,
  "migration_name" varchar(255) NOT NULL,
  "logs" text,
  "rolled_back_at" timestamptz,
  "started_at" timestamptz NOT NULL DEFAULT now(),
  "applied_steps_count" integer NOT NULL DEFAULT 0
);`;

function ledgerRow(migration) {
  const at = migration.at.toISOString();

  return `INSERT INTO "_prisma_migrations" (id, checksum, migration_name, started_at, finished_at, applied_steps_count)
VALUES ('${randomUUID()}', '${sha256(migration.sql)}', '${migration.name}', '${at}', '${at}', 1);`;
}

function writeMigration(repoDir, migration) {
  write(repoDir, {
    "prisma/migrations/migration_lock.toml": 'provider = "postgresql"\n',
    [`prisma/migrations/${migration.name}/migration.sql`]: migration.sql,
  });
}

const migration = (at, slug, sql) => ({ at, name: `${stamp(at)}_${slug}`, sql });

// ---------------------------------------------------------------- hero fixtures

const HERO_MIGRATIONS = () => ({
  init: migration(
    daysAgo(62),
    "init",
    `CREATE TABLE "users" (
  "id" serial PRIMARY KEY,
  "name" text NOT NULL,
  "email" text NOT NULL UNIQUE,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE "conversations" (
  "id" serial PRIMARY KEY,
  "subject" text NOT NULL,
  "status" text NOT NULL DEFAULT 'open',
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE "messages" (
  "id" serial PRIMARY KEY,
  "conversation_id" integer NOT NULL REFERENCES "conversations"("id"),
  "author_id" integer NOT NULL REFERENCES "users"("id"),
  "body" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
`
  ),
  tags: migration(
    daysAgo(45),
    "add_tags",
    `CREATE TABLE "tags" (
  "id" serial PRIMARY KEY,
  "name" text NOT NULL UNIQUE,
  "color" text NOT NULL
);

CREATE TABLE "conversation_tags" (
  "conversation_id" integer NOT NULL REFERENCES "conversations"("id"),
  "tag_id" integer NOT NULL REFERENCES "tags"("id"),
  PRIMARY KEY ("conversation_id", "tag_id")
);
`
  ),
  attachments: migration(
    daysAgo(27),
    "add_attachments",
    `CREATE TABLE "attachments" (
  "id" serial PRIMARY KEY,
  "message_id" integer NOT NULL REFERENCES "messages"("id"),
  "filename" text NOT NULL,
  "content_type" text NOT NULL,
  "byte_size" integer NOT NULL
);
`
  ),
  pins: migration(
    daysAgo(3),
    "add_message_pins",
    `ALTER TABLE "messages" ADD COLUMN "pinned_at" timestamptz;

CREATE INDEX "messages_pinned_at_idx" ON "messages" ("pinned_at") WHERE "pinned_at" IS NOT NULL;
`
  ),
  receipts: migration(
    hoursAgo(20),
    "add_read_receipts",
    `CREATE TABLE "message_reads" (
  "message_id" integer NOT NULL REFERENCES "messages"("id"),
  "user_id" integer NOT NULL REFERENCES "users"("id"),
  "read_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("message_id", "user_id")
);
`
  ),
  scan: migration(
    hoursAgo(4),
    "add_attachment_scan_status",
    `ALTER TABLE "attachments" ADD COLUMN "scan_status" text NOT NULL DEFAULT 'pending';
`
  ),
});

const HERO_SEED = `INSERT INTO "users" ("id", "name", "email", "created_at") VALUES
  (1, 'Maya Okafor', 'maya@helpdeck.example', now() - interval '70 days'),
  (2, 'Jonas Lindqvist', 'jonas@helpdeck.example', now() - interval '68 days'),
  (3, 'Priya Raman', 'priya@helpdeck.example', now() - interval '61 days'),
  (4, 'Theo Marchetti', 'theo@helpdeck.example', now() - interval '55 days'),
  (5, 'Alba Reyes', 'alba@helpdeck.example', now() - interval '40 days'),
  (6, 'Noor Haddad', 'noor@helpdeck.example', now() - interval '33 days');

INSERT INTO "conversations" ("id", "subject", "status", "created_at") VALUES
  (1, 'Cannot upload PDF attachments over 10 MB', 'open', now() - interval '9 days'),
  (2, 'Billing address not saved on checkout', 'open', now() - interval '8 days'),
  (3, 'Feature request: keyboard shortcuts for triage', 'open', now() - interval '7 days'),
  (4, 'Weekly digest email arrives twice', 'open', now() - interval '6 days'),
  (5, 'API tokens page shows stale scopes', 'resolved', now() - interval '5 days'),
  (6, 'Onboarding: invite teammates step skips SSO', 'open', now() - interval '3 days'),
  (7, 'Dark mode: message timestamps unreadable', 'resolved', now() - interval '2 days'),
  (8, 'Export conversations to CSV', 'open', now() - interval '1 day');

INSERT INTO "messages" ("id", "conversation_id", "author_id", "body", "created_at") VALUES
  (1, 1, 5, 'Uploads fail at exactly 10 MB with a generic error. Can we raise the limit?', now() - interval '9 days'),
  (2, 1, 2, 'Reproduced — the proxy caps the body size. Working on it.', now() - interval '9 days' + interval '2 hours'),
  (3, 2, 6, 'Saved my billing address three times, still empty after checkout.', now() - interval '8 days'),
  (4, 2, 1, 'Confirmed: the address form drops the region field. Fix scheduled for this sprint.', now() - interval '8 days' + interval '1 hour'),
  (5, 3, 4, 'Triage would be twice as fast with j/k navigation and an archive shortcut.', now() - interval '7 days'),
  (6, 3, 1, 'Love it. Adding to the roadmap for next cycle.', now() - interval '6 days'),
  (7, 4, 5, 'Digest arrived twice on Monday, both at 09:00.', now() - interval '6 days'),
  (8, 4, 3, 'Two schedulers were racing after the DST change. Deploying a fix.', now() - interval '5 days'),
  (9, 5, 6, 'Token page still lists the read:exports scope I revoked yesterday.', now() - interval '5 days'),
  (10, 5, 2, 'Cache invalidation bug — fixed and deployed. Thanks for the report!', now() - interval '4 days'),
  (11, 6, 5, 'SSO users skip the invite step entirely and land on an empty workspace.', now() - interval '3 days'),
  (12, 6, 3, 'Good catch, the SSO callback bypasses onboarding. Patch in review.', now() - interval '2 days'),
  (13, 7, 4, 'Timestamps are dark grey on dark background since the last release.', now() - interval '2 days'),
  (14, 7, 1, 'Contrast token was wrong in dark mode. Fixed in 2.14.1.', now() - interval '2 days' + interval '3 hours'),
  (15, 8, 6, 'We need CSV export for our quarterly compliance review.', now() - interval '1 day'),
  (16, 8, 2, 'Export endpoint is in progress — streaming CSV, filters included.', now() - interval '20 hours'),
  (17, 1, 5, 'Any update here? This blocks our invoice workflow.', now() - interval '2 days'),
  (18, 1, 2, 'Limit raised to 50 MB, rolling out today.', now() - interval '4 hours');

INSERT INTO "tags" ("id", "name", "color") VALUES
  (1, 'bug', '#ef4444'),
  (2, 'billing', '#f59e0b'),
  (3, 'feature-request', '#8b5cf6'),
  (4, 'vip', '#10b981');

INSERT INTO "conversation_tags" ("conversation_id", "tag_id") VALUES
  (1, 1), (2, 1), (2, 2), (3, 3), (4, 1), (5, 1), (6, 1), (6, 4), (8, 3), (8, 4);

INSERT INTO "attachments" ("id", "message_id", "filename", "content_type", "byte_size") VALUES
  (1, 1, 'invoice-april.pdf', 'application/pdf', 10485761),
  (2, 3, 'checkout-screenshot.png', 'image/png', 482113),
  (3, 15, 'export-sample.csv', 'text/csv', 20481);

SELECT setval(pg_get_serial_sequence('users', 'id'), 50);
SELECT setval(pg_get_serial_sequence('conversations', 'id'), 50);
SELECT setval(pg_get_serial_sequence('messages', 'id'), 500);
SELECT setval(pg_get_serial_sequence('tags', 'id'), 50);
SELECT setval(pg_get_serial_sequence('attachments', 'id'), 50);
`;

/** Rows staged only in the in-sync worktree DB, so the data-diff review shows adds, changes and removals. */
const HERO_DIFF = `INSERT INTO "conversations" ("id", "subject", "status", "created_at") VALUES
  (60, 'Threaded replies beta feedback', 'open', now() - interval '2 hours');

INSERT INTO "messages" ("id", "conversation_id", "author_id", "body", "created_at") VALUES
  (601, 60, 5, 'Threads make long escalations so much easier to follow. Ship it!', now() - interval '2 hours'),
  (602, 60, 1, 'Great to hear — replies now nest under the parent message.', now() - interval '90 minutes'),
  (603, 60, 3, 'One nit: collapsed threads should show the reply count.', now() - interval '1 hour');

UPDATE "conversations" SET "status" = 'resolved' WHERE "id" = 2;

DELETE FROM "conversation_tags" WHERE "conversation_id" = 3 AND "tag_id" = 3;

UPDATE "messages" SET "pinned_at" = now() - interval '1 hour' WHERE "id" = 11;
`;

const HERO_SCHEMA_PRISMA = `generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

model User {
  id        Int       @id @default(autoincrement())
  name      String
  email     String    @unique
  createdAt DateTime  @default(now()) @map("created_at")
  messages  Message[]

  @@map("users")
}

model Conversation {
  id        Int       @id @default(autoincrement())
  subject   String
  status    String    @default("open")
  createdAt DateTime  @default(now()) @map("created_at")
  messages  Message[]

  @@map("conversations")
}

model Message {
  id             Int          @id @default(autoincrement())
  conversationId Int          @map("conversation_id")
  authorId       Int          @map("author_id")
  body           String
  pinnedAt       DateTime?    @map("pinned_at")
  createdAt      DateTime     @default(now()) @map("created_at")
  conversation   Conversation @relation(fields: [conversationId], references: [id])
  author         User         @relation(fields: [authorId], references: [id])

  @@map("messages")
}
`;

const AUTHORS = {
  maya: { name: "Maya Okafor", email: "maya@helpdeck.example" },
  jonas: { name: "Jonas Lindqvist", email: "jonas@helpdeck.example" },
  priya: { name: "Priya Raman", email: "priya@helpdeck.example" },
  theo: { name: "Theo Marchetti", email: "theo@helpdeck.example" },
  alba: { name: "Alba Reyes", email: "alba@helpdeck.example" },
};

// ---------------------------------------------------------------- shell projects

const SHELLS = [
  {
    name: "shopyard",
    db: "shopyard_development",
    title: "Shopyard",
    blurb: "Storefront and inventory service for Shopyard.",
    author: { name: "June Castellanos", email: "june@shopyard.example" },
    ageDays: 12,
    sql: `CREATE TABLE "products" (
  "id" serial PRIMARY KEY,
  "name" text NOT NULL,
  "sku" text NOT NULL UNIQUE,
  "price_cents" integer NOT NULL,
  "stock" integer NOT NULL DEFAULT 0
);

CREATE TABLE "orders" (
  "id" serial PRIMARY KEY,
  "customer_email" text NOT NULL,
  "total_cents" integer NOT NULL,
  "placed_at" timestamptz NOT NULL DEFAULT now()
);
`,
  },
  {
    name: "chartstack",
    db: "chartstack_development",
    title: "Chartstack",
    blurb: "Event ingestion and dashboards for Chartstack.",
    author: { name: "Sam Whitfield", email: "sam@chartstack.example" },
    ageDays: 21,
    sql: `CREATE TABLE "events" (
  "id" bigserial PRIMARY KEY,
  "name" text NOT NULL,
  "properties" jsonb NOT NULL DEFAULT '{}',
  "received_at" timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE "dashboards" (
  "id" serial PRIMARY KEY,
  "title" text NOT NULL,
  "layout" jsonb NOT NULL DEFAULT '[]'
);
`,
  },
  {
    name: "billport",
    db: "billport_development",
    title: "Billport",
    blurb: "Invoicing and billing backend for Billport.",
    author: { name: "Ada Kowalczyk", email: "ada@billport.example" },
    ageDays: 9,
    sql: `CREATE TABLE "customers" (
  "id" serial PRIMARY KEY,
  "company" text NOT NULL,
  "vat_id" text
);

CREATE TABLE "invoices" (
  "id" serial PRIMARY KEY,
  "customer_id" integer NOT NULL REFERENCES "customers"("id"),
  "number" text NOT NULL UNIQUE,
  "amount_cents" integer NOT NULL,
  "issued_at" timestamptz NOT NULL DEFAULT now()
);
`,
  },
  {
    name: "bookslot",
    db: "bookslot_development",
    title: "Bookslot",
    blurb: "Venue booking API for Bookslot.",
    author: { name: "Rio Tanaka", email: "rio@bookslot.example" },
    ageDays: 30,
    sql: `CREATE TABLE "venues" (
  "id" serial PRIMARY KEY,
  "name" text NOT NULL,
  "city" text NOT NULL,
  "capacity" integer NOT NULL
);

CREATE TABLE "bookings" (
  "id" serial PRIMARY KEY,
  "venue_id" integer NOT NULL REFERENCES "venues"("id"),
  "starts_at" timestamptz NOT NULL,
  "ends_at" timestamptz NOT NULL
);
`,
  },
];

// ---------------------------------------------------------------- repo builders

function scaffoldFiles(name, blurb, extraDeps = {}) {
  const deps = { "@prisma/client": "^6.8.0", ...extraDeps };

  return {
    "package.json": `${JSON.stringify(
      {
        name,
        private: true,
        version: "0.1.0",
        scripts: { dev: "tsx src/index.ts", build: "tsc -p .", "db:migrate": "prisma migrate deploy" },
        dependencies: deps,
        devDependencies: { prisma: "^6.8.0", tsx: "^4.19.0", typescript: "^5.8.3" },
      },
      null,
      2
    )}\n`,
    "README.md": `# ${name}\n\n${blurb}\n`,
    ".gitignore": "node_modules\ndist\n.env\n.env.local\n",
    "src/index.ts": `export function main(): void {\n  console.log("${name} up");\n}\n`,
  };
}

function initRepo(dir, author) {
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.name", author.name]);
  git(dir, ["config", "user.email", author.email]);
  git(dir, ["config", "commit.gpgsign", "false"]);
}

function addOrigin(name, dir) {
  const bare = join(ORIGINS, `${name}.git`);

  run("git", ["init", "-q", "--bare", "-b", "main", bare]);
  git(dir, ["remote", "add", "origin", bare]);
  git(dir, ["push", "-q", "--all", "origin"]);
  git(dir, ["remote", "set-head", "origin", "-a"]);
  git(dir, ["fetch", "-q", "origin"]);
}

function cliEnsure(worktreeDir) {
  run(
    "pnpm",
    [
      "--filter=@branchkit/desktop",
      "exec",
      "tsx",
      "src/cli/index.ts",
      "ensure",
      "--worktree",
      worktreeDir,
      "--url",
      url(HERO_DB),
      "--json",
    ],
    {
      cwd: REPO_ROOT,
    }
  );
}

function buildHero() {
  const m = HERO_MIGRATIONS();
  const wt = (suffix) => join(DEMO_ROOT, `${HERO}-${suffix}`);

  // --- repo + main history
  mkdirSync(HERO_DIR, { recursive: true });

  write(HERO_DIR, {
    ...scaffoldFiles(HERO, "Shared team inbox for support conversations.", { fastify: "^5.3.2" }),
    "prisma/schema.prisma": HERO_SCHEMA_PRISMA,
    "src/inbox.ts": `export interface Conversation {\n  id: number;\n  subject: string;\n  status: "open" | "resolved";\n}\n`,
  });

  initRepo(HERO_DIR, AUTHORS.maya);
  commitAll(HERO_DIR, "chore: scaffold service", { ...AUTHORS.maya, when: daysAgo(63) });

  writeMigration(HERO_DIR, m.init);
  commitAll(HERO_DIR, "feat: users, conversations and messages", { ...AUTHORS.maya, when: m.init.at });
  writeMigration(HERO_DIR, m.tags);
  commitAll(HERO_DIR, "feat: conversation tags", { ...AUTHORS.jonas, when: m.tags.at });
  writeMigration(HERO_DIR, m.attachments);
  write(HERO_DIR, { "src/attachments.ts": `export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;\n` });
  commitAll(HERO_DIR, "feat: message attachments", { ...AUTHORS.priya, when: m.attachments.at });
  writeMigration(HERO_DIR, m.pins);
  write(HERO_DIR, { "src/pins.ts": `export function isPinned(pinnedAt: Date | null): boolean {\n  return pinnedAt !== null;\n}\n` });
  commitAll(HERO_DIR, "feat: pin important messages", { ...AUTHORS.maya, when: m.pins.at });

  writeFileSync(join(HERO_DIR, ".env"), `DATABASE_URL=${url(HERO_DB)}\n`);

  // --- worktrees (siblings of the main checkout)
  // behind: forked before add_message_pins landed on main, no new migrations of its own
  git(HERO_DIR, ["worktree", "add", "-q", "-b", "chore/drop-legacy-tags", wt("drop-legacy-tags"), "main~1"]);
  write(wt("drop-legacy-tags"), { "src/tags.ts": `export const LEGACY_TAG_COLORS = false;\n` });
  commitAll(wt("drop-legacy-tags"), "chore: drop legacy tag color styling", { ...AUTHORS.theo, when: daysAgo(2) });

  // in_sync: current with main, carries the data-diff rows in its DB
  git(HERO_DIR, ["worktree", "add", "-q", "-b", "feature/message-threading", wt("message-threading"), "main"]);

  write(wt("message-threading"), {
    "src/threading.ts": `export function threadKey(parentId: number | null, id: number): string {\n  return parentId === null ? \`root:\${id}\` : \`reply:\${parentId}\`;\n}\n`,
  });

  commitAll(wt("message-threading"), "feat: thread replies under parent message", { ...AUTHORS.maya, when: minutesAgo(90) });

  // ahead: has its own migration, applied in its DB but not on main
  git(HERO_DIR, ["worktree", "add", "-q", "-b", "feature/read-receipts", wt("read-receipts"), "main"]);
  writeMigration(wt("read-receipts"), m.receipts);
  write(wt("read-receipts"), { "src/receipts.ts": `export const READ_RECEIPTS_ENABLED = true;\n` });
  commitAll(wt("read-receipts"), "feat: track read receipts per user", { ...AUTHORS.priya, when: m.receipts.at });

  // pending: migration committed on disk but not applied in its DB; one dirty file
  git(HERO_DIR, ["worktree", "add", "-q", "-b", "fix/attachment-scanning", wt("attachment-scanning"), "main"]);
  writeMigration(wt("attachment-scanning"), m.scan);
  commitAll(wt("attachment-scanning"), "fix: quarantine attachments until scanned", { ...AUTHORS.jonas, when: m.scan.at });
  appendFileSync(join(wt("attachment-scanning"), "src/attachments.ts"), `\nexport type ScanStatus = "pending" | "clean" | "blocked";\n`);

  addOrigin(HERO, HERO_DIR);

  // --- databases: base (3 migrations + data) -> snapshot -> worktree clones -> late migration on base
  createDb(HERO_DB);

  psqlScript(
    HERO_DB,
    [LEDGER_DDL, m.init.sql, ledgerRow(m.init), m.tags.sql, ledgerRow(m.tags), m.attachments.sql, ledgerRow(m.attachments), HERO_SEED].join(
      "\n"
    )
  );

  createDb("helpdeck_snapshot", HERO_DB);
  comment("helpdeck_snapshot", { snapshotAt: daysAgo(5).toISOString() });

  for (const suffix of ["message-threading", "read-receipts", "attachment-scanning", "drop-legacy-tags"]) {
    cliEnsure(wt(suffix));
  }

  // base moves ahead of the snapshot (snapshot drift + the "behind" worktree situation)
  psqlScript(HERO_DB, [m.pins.sql, ledgerRow(m.pins)].join("\n"));
  comment(HERO_DB, { promotedAt: hoursAgo(26).toISOString(), promotedFrom: "helpdeck_dev_fix_smtp_retries" });

  // worktrees that are "rebased on main" also get the late migration applied
  const pinsApplied = [m.pins.sql, ledgerRow(m.pins)].join("\n");

  psqlScript("helpdeck_dev_feature_message_threading", [pinsApplied, HERO_DIFF].join("\n"));
  psqlScript("helpdeck_dev_fix_attachment_scanning", pinsApplied);
  psqlScript("helpdeck_dev_feature_read_receipts", [pinsApplied, m.receipts.sql, ledgerRow(m.receipts)].join("\n"));

  // backdate clone provenance so the topology reads plausibly
  comment("helpdeck_dev_feature_message_threading", { clonedFrom: "helpdeck_snapshot", clonedAt: daysAgo(2).toISOString() });
  comment("helpdeck_dev_feature_read_receipts", { clonedFrom: "helpdeck_snapshot", clonedAt: daysAgo(2).toISOString() });
  comment("helpdeck_dev_fix_attachment_scanning", { clonedFrom: "helpdeck_snapshot", clonedAt: hoursAgo(26).toISOString() });
  comment("helpdeck_dev_chore_drop_legacy_tags", { clonedFrom: "helpdeck_snapshot", clonedAt: daysAgo(4).toISOString() });

  // backups from earlier promotes
  for (const { when, from } of [
    { when: daysAgo(3), from: "helpdeck_dev_onboarding_polish" },
    { when: hoursAgo(26), from: "helpdeck_dev_fix_smtp_retries" },
  ]) {
    const name = `${HERO_DB}_bak_${stamp(when)}`;

    createDb(name, "helpdeck_snapshot");
    comment(name, { clonedFrom: HERO_DB, clonedAt: when.toISOString(), promotedFrom: from });
  }

  // orphans: one plain (branch deleted), one whose worktree removal was recorded
  createDb("helpdeck_dev_dark_mode_spike", "helpdeck_snapshot");
  comment("helpdeck_dev_dark_mode_spike", { clonedFrom: "helpdeck_snapshot", clonedAt: daysAgo(10).toISOString() });
  createDb("helpdeck_dev_billing_rework", "helpdeck_snapshot");

  comment("helpdeck_dev_billing_rework", {
    clonedFrom: "helpdeck_snapshot",
    clonedAt: daysAgo(8).toISOString(),
    worktreeRemovedAt: daysAgo(2).toISOString(),
  });
}

function buildShell(shell) {
  const dir = join(DEMO_ROOT, shell.name);
  const m = migration(daysAgo(shell.ageDays), "init", shell.sql);

  mkdirSync(dir, { recursive: true });

  write(dir, {
    ...scaffoldFiles(shell.name, shell.blurb),
    "prisma/schema.prisma": `generator client {\n  provider = "prisma-client-js"\n}\n\ndatasource db {\n  provider = "postgresql"\n  url      = env("DATABASE_URL")\n}\n`,
  });

  initRepo(dir, shell.author);
  commitAll(dir, "chore: scaffold service", { ...shell.author, when: daysAgo(shell.ageDays + 1) });
  writeMigration(dir, m);
  commitAll(dir, "feat: initial schema", { ...shell.author, when: m.at });
  writeFileSync(join(dir, ".env"), `DATABASE_URL=${url(shell.db)}\n`);
  addOrigin(shell.name, dir);

  createDb(shell.db);
  psqlScript(shell.db, [LEDGER_DDL, m.sql, ledgerRow(m)].join("\n"));
  const snapshot = `${shell.db.replace(/_development$/, "")}_snapshot`;

  createDb(snapshot, shell.db);
  comment(snapshot, { snapshotAt: daysAgo(2).toISOString() });
}

// ---------------------------------------------------------------- cluster

function pgCtl(args) {
  return run(pgBin("pg_ctl"), ["-D", PGDATA, "-l", PGLOG, "-o", `-p ${PGPORT}`, ...args]);
}

function pgReady() {
  try {
    run(pgBin("pg_isready"), ["-h", "localhost", "-p", PGPORT, "-q"]);

    return true;
  } catch {
    return false;
  }
}

function startCluster() {
  if (pgReady()) {
    return;
  }

  pgCtl(["start", "-w"]);
}

function initCluster() {
  if (pgReady()) {
    throw new Error(`something is already listening on port ${PGPORT} — stop it first`);
  }

  run(pgBin("initdb"), ["-D", PGDATA, "-U", PGUSER, "-A", "trust", "-E", "UTF8"], { stdio: ["pipe", "ignore", "inherit"] });
  startCluster();
}

// ---------------------------------------------------------------- situations

const TMP_CLONE = join(INFRA, "tmp-clone");

function stageOriginDrift() {
  rmSync(TMP_CLONE, { recursive: true, force: true });
  run("git", ["clone", "-q", join(ORIGINS, `${HERO}.git`), TMP_CLONE]);
  git(TMP_CLONE, ["config", "user.name", AUTHORS.alba.name]);
  git(TMP_CLONE, ["config", "user.email", AUTHORS.alba.email]);
  git(TMP_CLONE, ["config", "commit.gpgsign", "false"]);

  const m = migration(
    hoursAgo(2),
    "add_billing_flags",
    `ALTER TABLE "conversations" ADD COLUMN "billing_flag" boolean NOT NULL DEFAULT false;\n`
  );

  writeMigration(TMP_CLONE, m);
  commitAll(TMP_CLONE, "feat: flag billing conversations", { ...AUTHORS.alba, when: m.at });
  git(TMP_CLONE, ["push", "-q", "origin", "main"]);
  rmSync(TMP_CLONE, { recursive: true, force: true });
  git(HERO_DIR, ["fetch", "-q", "origin"]);
  console.log("origin drift staged: origin/main now has a migration the local checkout lacks (fetch already ran).");
}

function unstageOriginDrift() {
  git(HERO_DIR, ["push", "-q", "--force", "origin", "main:main"]);
  git(HERO_DIR, ["fetch", "-q", "origin"]);
  console.log("origin drift cleared: origin/main reset to the local main checkout.");
}

function stageSlugCollision() {
  const dir = join(DEMO_ROOT, `${HERO}-scanning-collision`);

  git(HERO_DIR, ["worktree", "add", "-q", "-b", "fix_attachment_scanning", dir, "main"]);

  console.log(
    `slug collision staged: fix_attachment_scanning and fix/attachment-scanning both map to helpdeck_dev_fix_attachment_scanning.`
  );
}

function unstageSlugCollision() {
  const dir = join(DEMO_ROOT, `${HERO}-scanning-collision`);

  git(HERO_DIR, ["worktree", "remove", "--force", dir]);
  git(HERO_DIR, ["branch", "-q", "-D", "fix_attachment_scanning"]);
  console.log("slug collision cleared.");
}

// ---------------------------------------------------------------- commands

function up() {
  if (existsSync(INFRA)) {
    throw new Error(`${INFRA} already exists — run \`node scripts/demo/demo-env.mjs nuke\` first`);
  }

  if (existsSync(DEMO_ROOT) && readdirSync(DEMO_ROOT).length > 0) {
    throw new Error(`${DEMO_ROOT} exists and is not empty — set BRANCHKIT_DEMO_ROOT to an unused directory`);
  }

  mkdirSync(ORIGINS, { recursive: true });
  mkdirSync(APP_DATA, { recursive: true });

  console.log(`→ creating demo Postgres cluster on port ${PGPORT}`);
  initCluster();
  psql("postgres", `ALTER ROLE ${PGUSER} SET client_min_messages = warning;`);

  console.log(`→ building hero project (${HERO}) with worktrees + staged situations`);
  buildHero();

  for (const shell of SHELLS) {
    console.log(`→ building shell project (${shell.name})`);
    buildShell(shell);
  }

  console.log(`
Demo environment ready.

  Repos:      ${DEMO_ROOT}/<project>
  Cluster:    localhost:${PGPORT} (superuser "${PGUSER}", trust auth)
  Hero URL:   ${url(HERO_DB)}

Next: \`node scripts/demo/demo-env.mjs app\` — opens fully loaded (5 projects
auto-seeded, Helpdeck active) alongside your real app. \`app fresh\` for the
onboarding wizard. See scripts/demo/README.md.`);
}

function nuke() {
  if (!existsSync(INFRA)) {
    throw new Error(`${INFRA} not found — nothing to remove`);
  }

  try {
    pgCtl(["stop", "-m", "fast"]);
  } catch {
    // already stopped
  }

  rmSync(DEMO_ROOT, { recursive: true, force: true });
  console.log(`removed ${DEMO_ROOT}`);
}

const SEED_FILE = join(INFRA, "seed-projects.json");

/** The five demo projects in wizard order — hero last so it ends up active. */
function writeSeedFile() {
  const entries = [
    ...SHELLS.map((shell) => ({ name: shell.title, repoDir: join(DEMO_ROOT, shell.name), connectionString: url(shell.db) })),
    { name: "Helpdeck", repoDir: HERO_DIR, connectionString: url(HERO_DB) },
  ];

  writeFileSync(SEED_FILE, `${JSON.stringify(entries, null, 2)}\n`);
}

function app(fresh) {
  const bin = join(REPO_ROOT, "apps/desktop/node_modules/.bin/electron-vite");
  // "fresh" launches with an empty, unseeded state dir — for onboarding/wizard shots.
  const dataDir = fresh ? join(INFRA, "app-data-fresh") : APP_DATA;

  if (fresh) {
    rmSync(dataDir, { recursive: true, force: true });
  }

  mkdirSync(dataDir, { recursive: true });

  if (!fresh) {
    writeSeedFile();
  }

  startCluster();

  const child = spawn(bin, ["dev"], {
    cwd: join(REPO_ROOT, "apps/desktop"),
    env: {
      ...process.env,
      BRANCHKIT_USER_DATA: dataDir,
      ...(fresh ? {} : { BRANCHKIT_SEED_PROJECTS: SEED_FILE }),
      DATABASE_URL: url(HERO_DB),
    },
    stdio: "inherit",
  });

  child.on("exit", (code) => process.exit(code ?? 0));
}

function info() {
  console.log(`demo root:  ${DEMO_ROOT}`);
  console.log(`app data:   ${APP_DATA} (isolated via BRANCHKIT_USER_DATA)`);
  console.log(`cluster:    localhost:${PGPORT} (PGDATA ${PGDATA})`);
  console.log(`hero:       ${HERO_DIR} → ${url(HERO_DB)}`);

  for (const shell of SHELLS) {
    console.log(`shell:      ${join(DEMO_ROOT, shell.name)} → ${url(shell.db)}`);
  }

  if (pgReady()) {
    console.log("\ndatabases:");

    console.log(
      run(pgBin("psql"), [
        "-X",
        "-h",
        "localhost",
        "-p",
        PGPORT,
        "-U",
        PGUSER,
        "-d",
        "postgres",
        "-t",
        "-c",
        "SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname;",
      ])
    );
  } else {
    console.log("\ncluster not running (node scripts/demo/demo-env.mjs pg start)");
  }
}

const SITUATIONS = {
  "origin-drift": { stage: stageOriginDrift, unstage: unstageOriginDrift },
  "slug-collision": { stage: stageSlugCollision, unstage: unstageSlugCollision },
  outage: {
    stage: () => pgCtl(["stop", "-m", "fast"]),
    unstage: startCluster,
  },
};

function main() {
  const [command, arg] = process.argv.slice(2);

  switch (command) {
    case "up":
      return up();
    case "nuke":
      return nuke();
    case "app":
      return app(arg === "fresh");
    case "info":
      return info();
    case "pg":
      if (arg === "start") {
        return startCluster();
      }

      if (arg === "stop") {
        return pgCtl(["stop", "-m", "fast"]);
      }

      if (arg === "status") {
        return console.log(pgReady() ? `running on :${PGPORT}` : "stopped");
      }

      throw new Error("usage: pg start|stop|status");
    case "stage":
    case "unstage": {
      const situation = SITUATIONS[arg];

      if (!situation) {
        throw new Error(`unknown situation "${arg}" — one of: ${Object.keys(SITUATIONS).join(", ")}`);
      }

      return situation[command]();
    }
    default:
      throw new Error("usage: demo-env.mjs up|nuke|app|info|pg <start|stop|status>|stage <situation>|unstage <situation>");
  }
}

try {
  main();
} catch (error) {
  console.error(`demo-env: ${error.message}`);
  process.exit(1);
}

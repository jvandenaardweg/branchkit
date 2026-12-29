/** Test-only: a database with one of everything that a merge has to cope with, and random work on it. */
import type { OracleSchema } from "./merge-oracle";

export const RANDOM_SCHEMA = `
  CREATE EXTENSION citext;
  CREATE SCHEMA billing;
  CREATE TYPE status AS ENUM ('new', 'paid', 'shipped');
  CREATE SEQUENCE down INCREMENT -1;
  CREATE SEQUENCE slips;
  CREATE SEQUENCE lanes INCREMENT -1;
  CREATE TABLE countries (code text PRIMARY KEY, name text NOT NULL);
  CREATE TABLE teams (id serial PRIMARY KEY, name text NOT NULL UNIQUE, owner_id int, plan text DEFAULT 'free');
  CREATE TABLE users (id serial PRIMARY KEY, email text NOT NULL UNIQUE, name text, team_id int REFERENCES teams ON DELETE SET NULL,
    country text REFERENCES countries ON UPDATE CASCADE, score float8, updated_at timestamptz NOT NULL DEFAULT '2026-01-01',
    CONSTRAINT no_empty_score CHECK (name <> 'N1' OR score <> 0));
  ALTER TABLE teams ADD CONSTRAINT teams_owner_fk FOREIGN KEY (owner_id) REFERENCES users ON DELETE SET NULL;
  CREATE TABLE profiles (id serial PRIMARY KEY, user_id int UNIQUE REFERENCES users ON DELETE SET NULL, bio text);
  CREATE TABLE products (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sku text UNIQUE, price numeric(10, 2), tags text[], meta jsonb, raw json, bin bytea);
  CREATE TABLE orders (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, user_id int NOT NULL REFERENCES users ON DELETE CASCADE, status status DEFAULT 'new',
    total numeric, note text, doubled numeric GENERATED ALWAYS AS (total * 2) STORED);
  CREATE TABLE order_items (order_id bigint REFERENCES orders ON DELETE CASCADE, product_id uuid REFERENCES products ON DELETE RESTRICT, qty int,
    PRIMARY KEY (order_id, product_id));
  CREATE TABLE comments (id serial PRIMARY KEY, parent_id int REFERENCES comments ON DELETE CASCADE, order_id bigint REFERENCES orders, body text);
  CREATE TABLE billing.refunds (id serial PRIMARY KEY, order_id bigint REFERENCES orders ON DELETE CASCADE, why text, slip text DEFAULT 'S-' || nextval('slips'));
  CREATE TABLE parcels (id uuid PRIMARY KEY, refund_id int NOT NULL REFERENCES billing.refunds ON DELETE CASCADE, at text, lane int DEFAULT nextval('lanes'), place serial);
  CREATE TABLE tickets (id uuid PRIMARY KEY, number serial UNIQUE, title text);
  CREATE TABLE ticket_notes (id int PRIMARY KEY DEFAULT nextval('down'), number int REFERENCES tickets (number) ON DELETE CASCADE, note text);
  CREATE TABLE labels (name citext PRIMARY KEY, color text);
  CREATE TABLE labelled (order_id bigint REFERENCES orders ON DELETE CASCADE, label citext REFERENCES labels ON UPDATE CASCADE ON DELETE CASCADE, PRIMARY KEY (label, order_id));
  CREATE TABLE clicks (order_id bigint REFERENCES orders ON DELETE CASCADE, what text);
  CREATE TABLE "_PostToTag" ("A" int NOT NULL, "B" int NOT NULL);
  CREATE UNIQUE INDEX "_PostToTag_AB_unique" ON "_PostToTag" ("A", "B");
  CREATE TABLE "Weird Table" ("Mixed Key" text, "select" int, PRIMARY KEY ("Mixed Key"));
  CREATE TABLE log_lines (at date, line text);
  CREATE TABLE events (id bigserial, day date NOT NULL, kind text, PRIMARY KEY (day, id)) PARTITION BY RANGE (day);
  CREATE TABLE events_a PARTITION OF events FOR VALUES FROM ('2026-01-01') TO ('2026-07-01');
  CREATE TABLE events_b PARTITION OF events FOR VALUES FROM ('2026-07-01') TO ('2027-01-01');
  CREATE SEQUENCE shared;
  CREATE TABLE tasks (id int PRIMARY KEY DEFAULT nextval('shared'), title text);
  CREATE TABLE bugs (id int PRIMARY KEY DEFAULT nextval('shared'), task_id int REFERENCES tasks ON DELETE CASCADE, title text);
  CREATE TABLE people (id serial PRIMARY KEY, kind text NOT NULL, name text, UNIQUE (id, kind));
  CREATE TABLE managers (id int PRIMARY KEY, kind text GENERATED ALWAYS AS ('manager'::text) STORED, note text,
    code text GENERATED ALWAYS AS (upper(note)) STORED UNIQUE, FOREIGN KEY (id, kind) REFERENCES people (id, kind) ON DELETE CASCADE);
  CREATE TABLE audit (id serial PRIMARY KEY, what text);
  CREATE FUNCTION audit_order() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO public.audit (what) VALUES (TG_OP); RETURN NULL; END $$;
  CREATE TRIGGER orders_audit AFTER INSERT OR UPDATE OR DELETE ON orders FOR EACH ROW EXECUTE FUNCTION audit_order();

  INSERT INTO countries VALUES ('NL', 'Netherlands'), ('DE', 'Germany'), ('FR', 'France'), ('US', 'United States');
  INSERT INTO teams (name) SELECT 'team ' || g FROM generate_series(1, 5) g;
  INSERT INTO users (email, name, team_id, country, score)
    SELECT 'u' || g || '@x.dev', 'User ' || g, 1 + g % 5, (ARRAY['NL', 'DE', 'FR', 'US'])[1 + g % 4], g / 3.0 FROM generate_series(1, 15) g;
  UPDATE teams SET owner_id = id;
  INSERT INTO profiles (user_id, bio) SELECT g, 'bio ' || g FROM generate_series(1, 8) g;
  INSERT INTO products (sku, price, tags, meta, raw, bin) SELECT 'sku-' || g, g * 1.5, ARRAY['a', 'b,"c'], jsonb_build_object('n', g, 't', null),
    json_build_object('z', g), decode(lpad(to_hex(g), 4, '0'), 'hex') FROM generate_series(1, 8) g;
  INSERT INTO orders (user_id, total, note) SELECT 1 + g % 15, g, CASE WHEN g % 3 = 0 THEN NULL ELSE 'note ' || g END FROM generate_series(1, 20) g;
  INSERT INTO order_items SELECT o.id, p.id, 1 FROM orders o JOIN (SELECT id, row_number() OVER (ORDER BY sku) rn FROM products) p ON p.rn = 1 + o.id % 8;
  INSERT INTO comments (parent_id, order_id, body) SELECT CASE WHEN g > 4 THEN 1 + g % 4 END, 1 + g % 20, 'c' || g FROM generate_series(1, 12) g;
  INSERT INTO tickets SELECT ('00000000-0000-0000-0000-0000000000' || 10 + g)::uuid, nextval('tickets_number_seq'), 'T' || g FROM generate_series(1, 5) g;
  INSERT INTO ticket_notes (number, note) SELECT g, 'note' FROM generate_series(1, 4) g;
  INSERT INTO labels VALUES ('Urgent', 'red'), ('later', 'blue'), ('Won''t do', 'grey');
  INSERT INTO labelled SELECT g, 'urgent' FROM generate_series(1, 6) g;
  INSERT INTO clicks SELECT 1 + g % 5, 'click' FROM generate_series(1, 12) g;
  INSERT INTO "_PostToTag" SELECT g, 1 + g % 3 FROM generate_series(1, 8) g;
  INSERT INTO "Weird Table" SELECT 'Key ' || g, g FROM generate_series(1, 5) g;
  INSERT INTO tasks (title) SELECT 'task ' || g FROM generate_series(1, 4) g;
  INSERT INTO bugs (task_id, title) SELECT g, 'bug ' || g FROM generate_series(1, 4) g;
  INSERT INTO people (kind, name) SELECT CASE WHEN g % 2 = 0 THEN 'manager' ELSE 'guest' END, 'p' || g FROM generate_series(1, 6) g;
  INSERT INTO managers (id, note) SELECT id, 'm' || id FROM people WHERE id IN (2, 4);
  INSERT INTO log_lines SELECT '2026-01-01', 'line ' || (g % 4) FROM generate_series(1, 8) g;
  INSERT INTO events (day, kind) SELECT date '2026-05-01' + g * 20, 'k' || g FROM generate_series(1, 6) g;`;

const counted = (table: string, column = "id"): { column: string; sequence: string } => ({ column, sequence: `${table}_${column}_seq` });

/** The same database, for the second version of the rules. */
export const ORACLE_SCHEMA: OracleSchema = {
  foreignKeys: [
    { child: "users", columns: ["team_id"], parent: "teams", parentColumns: ["id"] },
    { child: "users", columns: ["country"], parent: "countries", parentColumns: ["code"] },
    { child: "teams", columns: ["owner_id"], parent: "users", parentColumns: ["id"] },
    { child: "profiles", columns: ["user_id"], parent: "users", parentColumns: ["id"] },
    { child: "orders", columns: ["user_id"], parent: "users", parentColumns: ["id"] },
    { child: "order_items", columns: ["order_id"], parent: "orders", parentColumns: ["id"] },
    { child: "order_items", columns: ["product_id"], parent: "products", parentColumns: ["id"] },
    { child: "comments", columns: ["parent_id"], parent: "comments", parentColumns: ["id"] },
    { child: "comments", columns: ["order_id"], parent: "orders", parentColumns: ["id"] },
    { child: "billing.refunds", columns: ["order_id"], parent: "orders", parentColumns: ["id"] },
    { child: "parcels", columns: ["refund_id"], parent: "billing.refunds", parentColumns: ["id"] },
    { child: "ticket_notes", columns: ["number"], parent: "tickets", parentColumns: ["number"] },
    { child: "labelled", columns: ["order_id"], parent: "orders", parentColumns: ["id"] },
    { child: "labelled", columns: ["label"], parent: "labels", parentColumns: ["name"] },
    { child: "clicks", columns: ["order_id"], parent: "orders", parentColumns: ["id"] },
    { child: "bugs", columns: ["task_id"], parent: "tasks", parentColumns: ["id"] },
    { child: "managers", columns: ["id", "kind"], parent: "people", parentColumns: ["id", "kind"] },
  ],
  tables: [
    { columns: ["code", "name"], key: ["code"], name: "countries" },
    { columns: ["id", "name", "owner_id", "plan"], counted: counted("teams"), key: ["id"], name: "teams", uniques: [["name"]] },
    {
      checks: [({ name, score }) => name !== "N1" || score !== "0"],
      columns: ["id", "email", "name", "team_id", "country", "score", "updated_at"],
      counted: counted("users"),
      key: ["id"],
      name: "users",
      uniques: [["email"]],
    },
    { columns: ["id", "user_id", "bio"], counted: counted("profiles"), key: ["id"], name: "profiles", uniques: [["user_id"]] },
    { columns: ["id", "sku", "price", "tags", "meta", "raw", "bin"], key: ["id"], name: "products", uniques: [["sku"]] },
    { columns: ["id", "user_id", "status", "total", "note"], counted: counted("orders"), key: ["id"], name: "orders" },
    { columns: ["order_id", "product_id", "qty"], key: ["order_id", "product_id"], name: "order_items" },
    { columns: ["id", "parent_id", "order_id", "body"], counted: counted("comments"), key: ["id"], name: "comments" },
    {
      columns: ["id", "order_id", "why", "slip"],
      counted: counted("billing.refunds"),
      counters: [{ sequence: "slips" }],
      key: ["id"],
      name: "refunds",
      schema: "billing",
    },
    {
      columns: ["id", "refund_id", "at", "lane", "place"],
      counters: [{ down: true, sequence: "lanes" }, { sequence: "parcels_place_seq" }],
      key: ["id"],
      name: "parcels",
    },
    { columns: ["id", "number", "title"], counted: counted("tickets", "number"), key: ["id"], name: "tickets", uniques: [["number"]] },
    { columns: ["id", "number", "note"], counted: { column: "id", down: true, sequence: "down" }, key: ["id"], name: "ticket_notes" },
    { columns: ["name", "color"], folded: ["name"], key: ["name"], name: "labels" },
    { columns: ["order_id", "label"], folded: ["label"], key: ["label", "order_id"], name: "labelled" },
    { columns: ["order_id", "what"], key: [], name: "clicks" },
    { columns: ["A", "B"], key: ["A", "B"], name: "_PostToTag" },
    { columns: ["Mixed Key", "select"], key: ["Mixed Key"], name: "Weird Table" },
    { columns: ["at", "line"], key: [], name: "log_lines" },
    { columns: ["id", "day", "kind"], counted: counted("events"), key: ["day", "id"], name: "events" },
    { columns: ["id", "title"], counted: { column: "id", sequence: "shared" }, key: ["id"], name: "tasks" },
    { columns: ["id", "task_id", "title"], counted: { column: "id", sequence: "shared" }, key: ["id"], name: "bugs" },
    { columns: ["id", "kind", "name"], counted: counted("people"), key: ["id"], name: "people", uniques: [["id", "kind"]] },
    { columns: ["id", "kind", "note", "code"], key: ["id"], name: "managers", uniques: [["code"]] },
    { columns: ["id", "what"], counted: counted("audit"), key: ["id"], name: "audit" },
  ],
};

/** The same numbers for the same seed (mulberry32). */
export function createRandom(seed: number): { below(n: number): number; chance(share: number): boolean; pick<T>(from: T[]): T } {
  let state = seed;

  const next = (): number => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let t = state;

    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);

    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };

  const below = (n: number): number => Math.floor(next() * n);

  return { below, chance: (share) => next() < share, pick: (from) => from[below(from.length)] };
}

export type Random = ReturnType<typeof createRandom>;

const uuid = (n: number): string => `'00000000-0000-0000-0000-0000000000${10 + n}'`;

const newest = (table: string, r: Random, among = 8): string =>
  `(SELECT id FROM ${table} ORDER BY id DESC OFFSET ${r.below(among)} LIMIT 1)`;

/** What an app does in a table without a key. */
export const LOG_WORK: ((r: Random) => string)[] = [
  (r) => `INSERT INTO log_lines VALUES ('2026-01-0${1 + r.below(2)}', 'line ${r.below(4)}')`,
  (r) => `DELETE FROM log_lines WHERE ctid = (SELECT ctid FROM log_lines ORDER BY line, ctid OFFSET ${r.below(6)} LIMIT 1)`,
  (r) =>
    `UPDATE log_lines SET line = 'line ${r.below(4)}' WHERE ctid = (SELECT ctid FROM log_lines ORDER BY line, ctid OFFSET ${r.below(6)} LIMIT 1)`,
];

/** What an app does. The values are few, so that both sides run into each other; what breaks a rule just fails. */
export const RANDOM_WORK: ((r: Random) => string)[] = [
  (r) => `INSERT INTO billing.refunds (order_id, why) VALUES (${newest("orders", r)}, 'r${r.below(3)}')`,
  (r) => `UPDATE billing.refunds SET order_id = ${newest("orders", r)} WHERE id = ${1 + r.below(5)}`,
  (r) => `INSERT INTO parcels VALUES (${uuid(r.below(20))}, ${newest("billing.refunds", r, 3)}, 'p${r.below(3)}')`,
  (r) => `UPDATE users SET team_id = (SELECT max(id) FROM teams), name = 'P${r.below(3)}' WHERE id = ${1 + r.below(15)}`,
  (r) => `UPDATE comments SET order_id = (SELECT max(id) FROM orders) WHERE id = ${1 + r.below(12)}`,
  (r) =>
    `INSERT INTO users (email, name, team_id, country) VALUES ('n${r.below(12)}@x.dev', 'New ${r.below(3)}', ${newest("teams", r, 6)}, '${r.pick(["NL", "DE", "FR"])}')`,
  (r) => `UPDATE users SET name = 'N${r.below(4)}', updated_at = '2026-0${1 + r.below(9)}-01' WHERE id = ${1 + r.below(20)}`,
  (r) => `UPDATE users SET email = 'n${r.below(12)}@x.dev' WHERE id = ${1 + r.below(20)}`,
  (r) => `UPDATE users SET score = ${r.below(5)} / 7.0, team_id = ${newest("teams", r, 6)} WHERE id = ${1 + r.below(20)}`,
  (r) => `UPDATE users SET name = name WHERE id < ${r.below(10)}`,
  (r) => `DELETE FROM users WHERE id = ${1 + r.below(20)}`,
  (r) => `INSERT INTO teams (id, name) VALUES (${6 + r.below(9)}, 't${r.below(8)}')`,
  (r) => `INSERT INTO people (id, kind, name) VALUES (${10 + r.below(6)}, 'manager', 'h${r.below(3)}')`,
  (r) => `INSERT INTO people (kind, name) VALUES ('${r.pick(["manager", "manager", "guest"])}', 'q${r.below(3)}')`,
  (r) => `UPDATE people SET kind = '${r.pick(["manager", "guest"])}' WHERE id = ${1 + r.below(9)}`,
  (r) => `DELETE FROM people WHERE id = ${1 + r.below(9)}`,
  (r) =>
    `INSERT INTO managers (id, note) SELECT id, 'm' || ${r.below(9)} FROM people WHERE kind = 'manager' ORDER BY id DESC OFFSET ${r.below(3)} LIMIT 1`,
  (r) => `UPDATE managers SET note = '${r.pick(["m", "M"])}${r.below(9)}' WHERE id = ${1 + r.below(9)}`,
  (r) => `INSERT INTO tasks (title) VALUES ('t${r.below(3)}')`,
  (r) => `INSERT INTO bugs (task_id, title) VALUES (${newest("tasks", r, 4)}, 'b${r.below(3)}')`,
  (r) => `UPDATE bugs SET task_id = ${newest("tasks", r, 3)} WHERE id = ${1 + r.below(12)}`,
  (r) => `DELETE FROM tasks WHERE id = ${1 + r.below(12)}`,
  (r) => `INSERT INTO teams (name, owner_id) VALUES ('t${r.below(8)}', ${newest("users", r, 5)})`,
  (r) => `UPDATE teams SET owner_id = ${newest("users", r)}, plan = '${r.pick(["free", "pro", "max"])}' WHERE id = ${1 + r.below(7)}`,
  (r) => `DELETE FROM teams WHERE id = ${1 + r.below(7)}`,
  (r) => `UPDATE teams SET name = 'swap a' WHERE id = ${1 + r.below(3)}`,
  (r) => `INSERT INTO profiles (user_id, bio) VALUES (${newest("users", r)}, 'b${r.below(3)}')`,
  (r) => `UPDATE profiles SET user_id = ${newest("users", r, 15)} WHERE id = ${1 + r.below(10)}`,
  (r) => `UPDATE profiles SET user_id = NULL WHERE id = ${1 + r.below(10)}`,
  (
    r
  ) => `INSERT INTO orders (user_id, total, note, status) SELECT id, ${r.below(4)}, ${r.pick(["NULL", "''", "E'x\\t\"y'"])}, '${r.pick(["new", "paid"])}'
    FROM users ORDER BY id OFFSET ${r.below(15)} LIMIT ${1 + r.below(2)}`,
  (r) => `UPDATE orders SET status = '${r.pick(["new", "paid", "shipped"])}' WHERE id = ${1 + r.below(24)}`,
  (r) => `UPDATE orders SET total = ${r.below(5)}, note = ${r.pick(["NULL", "''", "'changed'"])} WHERE id = ${1 + r.below(24)}`,
  (r) => `DELETE FROM comments WHERE order_id = ${1 + r.below(24)}`,
  (r) => `DELETE FROM orders WHERE id = ${1 + r.below(24)}`,
  (r) =>
    `INSERT INTO products (id, sku, price, tags, meta) VALUES (${uuid(r.below(6))}, 'sku-${r.below(12)}', ${r.below(3)}, '{x}', '{"k": ${r.below(2)}}')`,
  (r) => `UPDATE products SET price = ${r.below(4)}, meta = meta || '{"m": ${r.below(3)}}' WHERE sku = 'sku-${1 + r.below(8)}'`,
  (r) => `UPDATE products SET raw = '{"r": ${r.below(3)}}', bin = '\\x0${r.below(3)}' WHERE sku = 'sku-${1 + r.below(8)}'`,
  (r) => `DELETE FROM products WHERE sku = 'sku-${1 + r.below(12)}'`,
  (r) =>
    `INSERT INTO order_items SELECT ${newest("orders", r, 6)}, id, ${1 + r.below(3)} FROM products ORDER BY sku OFFSET ${r.below(8)} LIMIT 1`,
  (r) => `UPDATE order_items SET qty = ${1 + r.below(4)} WHERE order_id = ${1 + r.below(22)}`,
  (r) => `DELETE FROM order_items WHERE order_id = ${1 + r.below(22)}`,
  (r) =>
    `INSERT INTO comments (parent_id, order_id, body) SELECT ${r.pick(["NULL", "max(id)", "min(id)"])}, ${newest("orders", r, 5)}, 'b${r.below(3)}' FROM comments`,
  (r) => `UPDATE comments SET body = 'e${r.below(3)}' WHERE id = ${1 + r.below(15)}`,
  (r) => `UPDATE comments SET parent_id = NULL WHERE id = ${1 + r.below(15)}`,
  (r) => `DELETE FROM comments WHERE id = ${1 + r.below(15)}`,
  (r) => `INSERT INTO tickets (id, title) VALUES (${uuid(20 + r.below(20))}, 'n${r.below(3)}')`,
  (r) => `UPDATE tickets SET title = 'u${r.below(3)}' WHERE number = ${1 + r.below(8)}`,
  (r) => `DELETE FROM tickets WHERE number = ${1 + r.below(8)}`,
  (r) =>
    `INSERT INTO ticket_notes (number, note) SELECT number, 'm${r.below(3)}' FROM tickets ORDER BY number DESC OFFSET ${r.below(4)} LIMIT 1`,
  (r) => `UPDATE ticket_notes SET number = (SELECT max(number) FROM tickets), note = 'l' WHERE id = ${-1 - r.below(5)}`,
  (r) => `DELETE FROM ticket_notes WHERE id = ${-1 - r.below(6)}`,
  (r) => `INSERT INTO labels VALUES ('${r.pick(["bug", "Bug", "idea", "URGENT", "Later"])}', '${r.pick(["red", "blue"])}')
    ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name, color = EXCLUDED.color`,
  (r) => `DELETE FROM labels WHERE name = '${r.pick(["bug", "idea", "later"])}'`,
  (r) => `INSERT INTO labelled VALUES (${newest("orders", r, 12)}, '${r.pick(["bug", "BUG", "urgent", "Later"])}')`,
  (r) => `INSERT INTO clicks SELECT ${newest("orders", r)}, '${r.pick(["click", "tap"])}' FROM generate_series(0, ${r.below(2)})`,
  (r) => `DELETE FROM clicks WHERE ctid = (SELECT ctid FROM clicks ORDER BY order_id, ctid OFFSET ${r.below(8)} LIMIT 1)`,
  (r) => `INSERT INTO "_PostToTag" VALUES (${1 + r.below(9)}, ${1 + r.below(4)})`,
  (r) => `DELETE FROM "_PostToTag" WHERE "A" = ${1 + r.below(9)}`,
  (r) =>
    `INSERT INTO "Weird Table" VALUES ('Key ${r.below(9)}', ${r.below(3)}) ON CONFLICT ("Mixed Key") DO UPDATE SET "select" = EXCLUDED."select"`,
  (r) => `UPDATE "Weird Table" SET "Mixed Key" = 'Key ${r.below(9)}' WHERE "Mixed Key" = 'Key ${r.below(9)}'`,
  (r) => `UPDATE countries SET code = '${r.pick(["NL", "DE", "FR", "BE", "AT"])}' WHERE code = '${r.pick(["NL", "DE", "FR", "US"])}'`,
  (r) => `INSERT INTO countries VALUES ('${r.pick(["BE", "AT", "ES"])}', '${r.pick(["one", "two"])}')`,
  ...LOG_WORK,
  (r) => `INSERT INTO events (day, kind) VALUES (date '2026-05-01' + ${r.below(200)}, 'e${r.below(3)}')`,
  (r) => `UPDATE events SET day = day + 60 WHERE id = ${1 + r.below(8)} AND day < '2026-10-01'`,
  (r) => `UPDATE events SET kind = 'k${r.below(3)}' WHERE id = ${1 + r.below(8)}`,
];

/** Changes rows, or their transaction ids, in ways that no row says. The data stays the same. */
export const UNSEEN_WORK = [
  "ALTER TABLE orders ALTER COLUMN note TYPE varchar; ALTER TABLE orders ALTER COLUMN note TYPE text",
  "VACUUM FULL users",
  "VACUUM FREEZE",
  "BEGIN; CREATE TEMP TABLE kept AS TABLE parcels; TRUNCATE parcels; INSERT INTO parcels TABLE kept; DROP TABLE kept; COMMIT",
  "CREATE INDEX ON comments (body)",
];

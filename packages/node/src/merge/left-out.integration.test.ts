/** What a merge remembers of rows that did not come over, or that it took away, on a real Postgres. Skipped without Docker. */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  connect,
  hasServer,
  MergeDatabases,
  startServer,
  take,
  type Which,
} from "../testing/merge-databases";

const SHOP = `
  CREATE TABLE users (id serial PRIMARY KEY, email text UNIQUE NOT NULL, name text);
  CREATE TABLE posts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id int NOT NULL REFERENCES users ON DELETE CASCADE, title text);
  CREATE TABLE tags (name text PRIMARY KEY, color text, size int DEFAULT 1, CONSTRAINT red_is_big CHECK (color <> 'red' OR size > 1));
  CREATE TABLE codes (code text UNIQUE NOT NULL, id uuid PRIMARY KEY DEFAULT gen_random_uuid());
  CREATE TABLE uses (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code text REFERENCES codes (code));
  CREATE TABLE lines (line text);
  INSERT INTO users (email, name) SELECT 'u' || g || '@x.dev', 'User ' || g FROM generate_series(1, 5) g;
  INSERT INTO posts (user_id, title) SELECT g, 'Post ' || g FROM generate_series(1, 5) g;
  INSERT INTO tags VALUES ('new', 'blue'), ('old', 'grey');
  INSERT INTO codes VALUES ('A');
  INSERT INTO lines VALUES ('one'), ('two'), ('two');`;

const suite = hasServer() ? describe : describe.skip;
vi.setConfig({ testTimeout: 60_000 });

suite("rows that a merge left out or took away", () => {
  let server: Awaited<ReturnType<typeof startServer>>;
  const made: MergeDatabases[] = [];

  async function shop(): Promise<MergeDatabases> {
    const databases = await MergeDatabases.create(
      server.url,
      `left_${process.pid}_${made.length}`,
      SHOP,
    );
    made.push(databases);
    return databases;
  }

  beforeAll(async () => {
    server = await startServer();
  }, 120_000);

  afterEach(async () => {
    await Promise.all(made.splice(0).map((databases) => databases.drop()));
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
  }, 120_000);

  /** One value per row. */
  const list = async (db: MergeDatabases, which: Which, sql: string): Promise<unknown[]> =>
    (await db.run(which, sql)).map((row) => Object.values(row)[0]);
  const lines = (db: MergeDatabases, which: Which): Promise<unknown[]> =>
    list(db, which, "SELECT line FROM lines ORDER BY line");
  const posts = (db: MergeDatabases, which: Which): Promise<unknown[]> =>
    list(
      db,
      which,
      "SELECT title || ' by ' || email FROM posts JOIN users u ON u.id = user_id ORDER BY title",
    );

  /** Both added a user with the same email, and the branch a post of it. */
  async function sameEmail(): Promise<MergeDatabases> {
    const db = await shop();
    await db.run(
      "base",
      "INSERT INTO users (id, email, name) VALUES (100, 'same@x.dev', 'Of base')",
    );
    await db.run(
      "branch",
      "INSERT INTO users (email, name) VALUES ('same@x.dev', 'Of the branch'); INSERT INTO posts (user_id, title) VALUES (6, 'New post')",
    );
    return db;
  }

  it("keeps a new row in the branch that base could not take, with what belongs to it", async () => {
    const db = await sameEmail();
    const before = await posts(db, "branch");
    expect(await db.merge("branch", { take: take("target") })).toMatchObject({
      conflicts: [
        { kind: "duplicate", taken: "target" },
        { kind: "missing-parent", taken: "target" },
      ],
      merged: true,
      stayed: [
        { isNew: true, key: ["6"], reason: "its email is taken", table: "users" },
        { isNew: true, reason: "its user_id points at a row that is not there", table: "posts" },
      ],
      tables: [],
    });
    // The user of base can't go into the branch either.
    expect(await db.merge("base", { take: take("target") })).toMatchObject({
      merged: true,
      tables: [],
    });
    expect(await posts(db, "branch")).toEqual(before);
    expect(await list(db, "branch", "SELECT name FROM users WHERE email = 'same@x.dev'")).toEqual([
      "Of the branch",
    ]);
  });

  it("asks once about a row that can't come over, until it changes, and brings it when it can", async () => {
    const db = await sameEmail();
    await db.merge("branch", { take: take("target") });
    const again = await db.merge("branch");
    expect(again).toMatchObject({
      conflicts: [],
      merged: true,
      stayed: [{ key: ["6"] }, { table: "posts" }],
      tables: [],
    });
    await db.run(
      "branch",
      "UPDATE users SET name = 'Another name' WHERE id = 6; INSERT INTO tags VALUES ('extra', 'green')",
    );
    expect(await db.merge("branch")).toMatchObject({
      conflicts: [{ key: ["6"], kind: "duplicate" }],
      merged: false,
    });
    // Nothing is said of a table that is left alone, and nothing is forgotten of it.
    expect(await db.merge("branch", { skip: ["users"] })).toMatchObject({
      merged: true,
      tables: [{ inserted: 1, table: "tags" }],
    });
    expect(await db.merge("branch", { take: take("target") })).toMatchObject({
      conflicts: [{ key: ["6"] }, { table: "posts" }],
      merged: true,
    });

    await db.run("base", "DELETE FROM users WHERE id = 100");
    expect(await db.merge("branch")).toMatchObject({
      conflicts: [],
      stayed: [],
      tables: [
        { inserted: 1, table: "users" },
        { inserted: 1, table: "posts" },
      ],
    });
    expect(await posts(db, "base")).toEqual(await posts(db, "branch"));
  });

  it("keeps what the branch changed in a row that it can't bring over, for every rule", async () => {
    const db = await shop();
    await db.run(
      "branch",
      `UPDATE tags SET color = 'red', size = 2 WHERE name = 'new'; UPDATE codes SET code = 'B'; INSERT INTO lines VALUES ('two');
       INSERT INTO uses (code) VALUES ('B')`,
    );
    // Together with a size that base gave it as well, red breaks the rule.
    await db.run(
      "base",
      `ALTER TABLE tags DROP CONSTRAINT red_is_big; UPDATE tags SET size = 0 WHERE name = 'new';
       INSERT INTO uses (code) VALUES ('A'); DELETE FROM lines WHERE line = 'two'`,
    );
    await db.run(
      "base",
      "ALTER TABLE tags ADD CONSTRAINT red_is_big CHECK (color <> 'red' OR size > 1)",
    );
    const contents = (): Promise<unknown[]> =>
      Promise.all(
        ["SELECT color || size FROM tags ORDER BY name", "SELECT code FROM codes"].map((sql) =>
          list(db, "branch", sql),
        ),
      );
    const before = await contents();
    const { stayed } = await db.merge("branch", {
      take: ({ table }) => (table === "tags" ? "target" : "source"),
    });
    expect(
      stayed.map(({ isNew, reason, table }) => `${table} ${isNew ? "new" : "changed"}: ${reason}`),
    ).toEqual([
      "tags changed: it breaks the rule red_is_big",
      "codes changed: uses.code points at it",
      "uses new: its code points at a row that is not there",
      "lines new: both changed how many there are of it",
    ]);
    // Which size to use was answered, but could not be done, so that is still a question.
    expect((await db.plan("branch")).conflicts).toMatchObject([
      { kind: "both-changed", table: "tags" },
    ]);
    await db.merge("base", { take: take("target") });
    expect(await contents()).toEqual(before);
    expect(await lines(db, "branch")).toEqual(["one", "two", "two", "two"]);
  });

  it("gives the branch back what it deleted, when base still needs that", async () => {
    const db = await shop();
    await db.run("branch", "DELETE FROM users WHERE id = 4");
    await db.run("base", "INSERT INTO posts (user_id, title) VALUES (4, 'Later')");
    expect(await db.merge("branch", { take: take("target") })).toMatchObject({
      conflicts: [{ key: ["4"], kind: "still-used", taken: "target" }],
      stayed: [],
    });
    expect(await db.merge("base")).toMatchObject({ conflicts: [], merged: true });
    expect(await posts(db, "branch")).toContain("Later by u4@x.dev");
  });

  it("asks again after an undo, and knows again what it knew before", async () => {
    const db = await sameEmail();
    await db.run("branch", "UPDATE tags SET color = 'black'");
    await db.merge("branch", { take: take("target") });
    await db.undo("base");
    expect((await db.plan("branch")).conflicts).toHaveLength(1);
    // Nothing is written now, and that can be undone too.
    await db.run(
      "branch",
      "UPDATE tags SET color = CASE name WHEN 'new' THEN 'blue' ELSE 'grey' END",
    );
    expect(await db.merge("branch", { take: take("target") })).toMatchObject({
      merged: true,
      tables: [],
    });
    expect((await db.plan("branch")).conflicts).toEqual([]);
    expect(await db.undo("base")).toEqual([]);
    expect((await db.plan("branch")).conflicts).toHaveLength(1);
  });

  it("merges with what an earlier Branchkit kept, and undoes its last merge", async () => {
    const db = await shop();
    await db.run("branch", "UPDATE tags SET color = 'black'");
    await db.merge("branch");
    const start = await connect(server.url, db.names.start);
    await start.query("DROP TABLE branchkit_merge.known_rows, branchkit_undo.known_rows");
    await start.end();
    expect(await db.undo("base")).toMatchObject([{ table: "tags", updated: 2 }]);
    expect(await db.merge("branch")).toMatchObject({
      conflicts: [],
      tables: [{ table: "tags", updated: 2 }],
    });
  });

  describe("when base was replaced by a database that has what the branch deleted", () => {
    async function replaced(): Promise<MergeDatabases> {
      const db = await shop();
      await db.run(
        "branch",
        "DELETE FROM tags WHERE name = 'old'; DELETE FROM lines WHERE line = 'one'; DELETE FROM posts WHERE user_id = 3",
      );
      await db.merge("branch");
      await db.replaceBase();
      await db.run("base", "INSERT INTO tags VALUES ('newer', 'green')");
      return db;
    }
    const tags = (db: MergeDatabases, which: Which): Promise<unknown[]> =>
      list(db, which, "SELECT name FROM tags ORDER BY name");

    it("asks before it comes back, and tells it from what is new there", async () => {
      const db = await replaced();
      const { conflicts, merged, tables } = await db.merge("base");
      expect(conflicts).toMatchObject([
        { kind: "replaced-added", oneSided: false, table: "posts", taken: null, values: [] },
        {
          key: ["old"],
          kind: "replaced-added",
          oneSided: false,
          table: "tags",
          taken: null,
          values: [],
        },
        {
          key: ["(one)"],
          kind: "replaced-added",
          oneSided: true,
          table: "lines",
          taken: null,
          values: [],
        },
      ]);
      expect({ merged, tables }).toEqual({
        merged: false,
        tables: [{ deleted: 0, inserted: 1, table: "tags", updated: 0 }],
      });
      expect(await tags(db, "branch")).toEqual(["new"]);
    });

    it("leaves it deleted, and deletes it in the new base at the next merge", async () => {
      const db = await replaced();
      expect(await db.merge("base", { take: take("target") })).toMatchObject({
        merged: true,
        stayed: [],
      });
      expect([await tags(db, "branch"), await lines(db, "branch")]).toEqual([
        ["new", "newer"],
        ["two", "two"],
      ]);
      expect(await db.merge("branch")).toMatchObject({
        conflicts: [],
        tables: [
          { deleted: 1, table: "posts" },
          { deleted: 1, table: "tags" },
          { deleted: 1, table: "lines" },
        ],
      });
    });

    it("brings it back when that is what one asks for, and does not ask again", async () => {
      const db = await replaced();
      expect(await db.merge("base", { take: take("source") })).toMatchObject({ merged: true });
      expect(await tags(db, "branch")).toEqual(["new", "newer", "old"]);
      expect(await posts(db, "branch")).toEqual(await posts(db, "base"));
      await db.replaceBase();
      expect(
        (await db.plan("base")).conflicts.filter(({ kind }) => kind === "replaced-added"),
      ).toEqual([]);
    });
  });
});

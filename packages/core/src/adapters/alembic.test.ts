import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { PgConnector } from "../pg-ports";
import { fakeConnector } from "../testing/fake-pg";
import { writeFiles } from "../testing/write-files";
import { assessMigrationStatus } from "../worktree-migrations";
import type { RefTreeReader } from "./adapter";
import { AlembicMigrationAdapter, findAlembicPath, hasAlembicTable } from "./alembic";

/** A migration as Alembic writes it. `parent` is the Python of `down_revision`. */
const text = (revision: string, parent: string, { dependsOn = "None", made = "2027-01-01 09:55:08.357608" } = {}): string => `"""a change

Revision ID: ${revision}
Revises: ${parent}
Create Date: ${made}

"""
from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = '${revision}'
down_revision: Union[str, Sequence[str], None] = ${parent}
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = ${dependsOn}


def upgrade() -> None:
    op.execute("SELECT 'revision = 1'")
`;

const [INIT, SALE, TAX, BOTH] = ["aa_init", "bb_sale", "cc_tax", "dd_merge_heads"];

/** Two people each made one after the first, and then those were merged. By their dates and names, tax comes before sale. */
const FILES: Record<string, string> = {
  [INIT]: text("aa", "None", { made: "2027-01-01 09:00:00" }),
  [SALE]: text("bb", "'aa'", { made: "2027-01-03 09:00:00" }),
  [TAX]: text("cc", '"aa"', { made: "2027-01-02 09:00:00" }),
  [BOTH]: text("dd", "('bb', 'cc')", { made: "2027-01-04 09:00:00" }),
};

const roots: string[] = [];

/** A checkout with `files` as the migrations of `folder`. */
async function repo(files: Record<string, string>, folder = "alembic"): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "branchkit-alembic-"));

  roots.push(root);
  await writeFiles(root, { [`${folder}/env.py`]: "", [`${folder}/script.py.mako`]: "" });

  await writeFiles(root, Object.fromEntries(Object.entries(files).map(([name, content]) => [`${folder}/versions/${name}.py`, content])));

  return root;
}

const only = (...names: string[]): Record<string, string> => Object.fromEntries(names.map((name) => [name, FILES[name]]));

/** A database with these tables, the one that Alembic makes by itself first. */
function connect(tables: Record<string, string[]>): PgConnector {
  const query = async (sql: string) => {
    const name = /^SELECT version_num FROM (\S+)/.exec(sql)?.[1];

    return {
      rows:
        name === undefined
          ? Object.keys(tables).map((key) => {
              const [schema, table] = key.split(".");

              return { isDefault: table === "alembic_version", name: key, schema, table };
            })
          : tables[name].map((version_num) => ({ version_num })),
    };
  };

  return fakeConnector(query);
}

const adapter = new AlembicMigrationAdapter("alembic");
const VERSIONS = "public.alembic_version";

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

describe("findAlembicPath", () => {
  it("finds the folder with the template and the migrations, also in a monorepo", async () => {
    expect(await findAlembicPath(await repo(FILES, "backend/app/alembic"))).toBe("backend/app/alembic");

    const root = await repo({});

    expect(await findAlembicPath(root)).toBeNull();
    // Migrations in a folder below it are not read.
    await writeFiles(root, { "alembic/versions/2026/aa.py": FILES[INIT], "alembic/versions/__init__.py": "" });
    expect(await findAlembicPath(root)).toBeNull();
    await writeFiles(root, { "other/versions/aa.py": "", "versions/script.py.mako/file": "" });
    expect(await findAlembicPath(root)).toBeNull();
  });
});

describe("the migrations of a checkout", () => {
  it("are in an order in which Alembic can run them, the older ones first", async () => {
    const root = await repo(FILES);

    expect(await adapter.listOnDiskMigrations(root)).toEqual([INIT, TAX, SALE, BOTH]);
    expect(await adapter.hasMigrationsSource(root)).toBe(true);
    expect(await adapter.hasMigrationsSource(await repo({}))).toBe(false);
    expect(adapter.migrationsDir()).toBeNull();
    expect(await adapter.readMigrationSql()).toBeNull();
  });

  it("also come after those that they depend on, whatever their dates say", async () => {
    const list = `[
    "bb",  # not 'zz' (an old one)
    'cc',
]`;

    const root = await repo({
      ...only(INIT, SALE, TAX),
      "00_early": text("00", "None", { dependsOn: list, made: "2020-01-01 09:00" }),
      no_date: 'revision = "ee"\ndown_revision = "00"\n',
    });

    expect(await adapter.listOnDiskMigrations(root)).toEqual([INIT, SALE, TAX, "00_early", "no_date"]);
  });

  it("do not include other files", async () => {
    const root = await repo({
      ...only(INIT),
      __init__: text("zz", "None"),
      helpers: "down_revision = 'aa'",
    });

    await writeFiles(root, {
      "alembic/versions/folder.py/file": "",
      "alembic/versions/notes.md": "revision = 'yy'",
    });

    expect(await adapter.listOnDiskMigrations(root)).toEqual([INIT]);
  });

  it("have one whose revision only Python knows, and follow the label of another", async () => {
    const root = await repo({
      a_network: 'revision = "01"\ndown_revision = None\nbranch_labels = ("network",)\n',
      b_shop: 'revision = "02"\ndown_revision = None\ndepends_on = "network"\n',
      c_odd: "revision = make_id()\ndown_revision = None\n",
    });

    expect(await adapter.listOnDiskMigrations(root)).toEqual(["a_network", "b_shop", "c_odd"]);
    expect(await adapter.listAppliedMigrations(connect({ [VERSIONS]: ["02"] }), "db", [root])).toEqual(["a_network", "b_shop"]);
  });

  it("are two when people gave them the same revision, and then nothing says which one ran", async () => {
    const [root, other] = [
      await repo({ "0002_sale": text("0002", "None") }),
      await repo({ "0002_price": text("0002", "None", { made: "2027-01-05 09:00" }) }),
    ];

    expect(await adapter.listOnDiskMigrations(root, other)).toEqual(["0002_sale"]);
    expect(await adapter.listAppliedMigrations(connect({ [VERSIONS]: ["0002"] }), "db", [other, root])).toBeNull();
    expect(await adapter.listAppliedMigrations(connect({ [VERSIONS]: ["0002"] }), "db", [other])).toEqual(["0002_price"]);
  });

  it("have the names that the other checkout gives them", async () => {
    const [root, other] = [await repo({ renamed: FILES[INIT], [SALE]: FILES[SALE] }), await repo(only(INIT))];

    expect(await adapter.listOnDiskMigrations(root, other)).toEqual([INIT, SALE]);
  });

  it("are found by name, with when they were made", async () => {
    const [root, other] = [await repo(only(INIT)), await repo(FILES)];

    expect(await adapter.locate([root, other], SALE)).toEqual({
      folder: "alembic",
      madeAt: "20270103090000",
      sql: null,
    });

    expect(await adapter.locate([root], SALE)).toBeNull();
  });
});

describe("the migrations on a ref", () => {
  it("are read from there only when this checkout lacks them", async () => {
    const root = await repo(only(INIT));
    const read: string[] = [];

    const reader: RefTreeReader = {
      listTreeDirectories: () => Promise.resolve([]),
      listTreeFiles: () => Promise.resolve([]),
      listTreeEntries: (_repo, _ref, path) =>
        Promise.resolve(path === "alembic/versions" ? [`${INIT}.py`, `${SALE}.py`, "gone.py", "__init__.py", "notes.md"] : []),
      readTreeFile: (_repo, _ref, path) => {
        read.push(path);

        return Promise.resolve(path.endsWith(`${SALE}.py`) ? FILES[SALE] : null);
      },
    };

    // One that can't be read counts too, so that nothing passes for it.
    expect((await adapter.listMigrationsOnRef(reader, root, "origin/main")).toSorted()).toEqual([INIT, SALE, "gone"]);
    expect(read).toEqual([`alembic/versions/${SALE}.py`, "alembic/versions/gone.py"]);
  });
});

describe("the migrations that a database ran", () => {
  const applied = async (tables: Record<string, string[]>, ...dirs: string[]) => adapter.listAppliedMigrations(connect(tables), "db", dirs);

  it("are all that lead to where it is", async () => {
    const root = await repo(FILES);

    expect(await applied({ [VERSIONS]: ["bb"] }, root)).toEqual([INIT, SALE]);
    expect(await applied({ [VERSIONS]: ["bb", "cc"] }, root)).toEqual([INIT, TAX, SALE]);
    expect(await applied({ [VERSIONS]: ["dd"] }, root)).toEqual([INIT, TAX, SALE, BOTH]);
    expect(await applied({ [VERSIONS]: [] }, root)).toEqual([]);
    expect(await applied({}, root)).toEqual([]);
  });

  it("can be thousands in one line", async () => {
    const names = Array.from({ length: 3000 }, (_, index) => `m${index}`);

    const root = await repo(Object.fromEntries(names.map((name, index) => [name, text(name, index === 0 ? "None" : `'m${index - 1}'`)])));

    expect(await applied({ [VERSIONS]: ["m2999"] }, root)).toEqual(names);
  });

  it("are known by the files of every checkout", async () => {
    expect(await applied({ [VERSIONS]: ["bb"] }, await repo(only(INIT)), await repo(only(SALE)))).toEqual([INIT, SALE]);
  });

  it("have one without a file by its revision, after all that the first checkout has", async () => {
    const root = await repo(only(INIT, SALE));

    expect(await applied({ [VERSIONS]: ["gone"] }, root)).toEqual([INIT, SALE, "gone"]);
    expect(await applied({ [VERSIONS]: ["gone"] })).toEqual(["gone"]);

    const status = assessMigrationStatus({
      applied: (await applied({ [VERSIONS]: ["gone"] }, root)) as string[],
      mainOnDisk: [INIT, SALE],
      worktreeOnDisk: [INIT, SALE],
    });

    expect(status).toMatchObject({ ahead: ["gone"] });
  });

  it("are read from a table with another name when that has a revision of the project", async () => {
    const root = await repo(only(INIT, SALE));
    const tables = { [VERSIONS]: ["other"], "audit.migrated": ["bb"], "public.numbers": ["1"] };

    // Without another name in `env.py`, Alembic goes by its own table.
    expect(await applied(tables, root)).toEqual([INIT, SALE, "other"]);
    await rm(join(root, "alembic/env.py"));
    expect(await applied({ [VERSIONS]: ["bb"] }, root)).toEqual([INIT, SALE]);
    await writeFiles(root, { "alembic/env.py": 'context.configure(version_table="migrated")' });
    expect(await applied(tables, root)).toEqual([INIT, SALE]);
    expect(await applied({ [VERSIONS]: [] }, root)).toEqual([]);

    expect(await adapter.findTables(connect(tables), "db", [root])).toMatchObject([{ schema: "audit", table: "migrated" }]);

    expect(await applied({ "public.numbers": ["1"] }, root)).toEqual([]);
  });

  it("are only those that ran in every schema, when each customer has one", async () => {
    const root = await repo(only(INIT, SALE));

    expect(await applied({ "one.alembic_version": ["bb"], "two.alembic_version": ["aa"] }, root)).toEqual([INIT]);
    expect(await applied({ "one.alembic_version": ["bb"], "two.alembic_version": ["other"] }, root)).toEqual([INIT, SALE]);
  });

  it("are not those of another folder, which has Alembic's own table here", async () => {
    const root = await repo(only(INIT));

    await writeFiles(root, { "other/versions/zz.py": text("zz", "None") });
    const beside = new AlembicMigrationAdapter("alembic", undefined, ["other"]);

    expect(await beside.listAppliedMigrations(connect({ [VERSIONS]: ["zz"] }), "db", [root])).toEqual([]);

    expect(await beside.listAppliedMigrations(connect({ [VERSIONS]: ["gone"] }), "db", [root])).toEqual([INIT, "gone"]);
  });

  it("are there when it has a table of Alembic", async () => {
    expect(await hasAlembicTable(connect({ [VERSIONS]: [] }), "db")).toBe(true);
    expect(await hasAlembicTable(connect({}), "db")).toBe(false);
  });

  it("are unknown when the database can't be read", async () => {
    const connector: PgConnector = { withClient: () => Promise.reject(new Error("no connection")) };

    expect(await adapter.listAppliedMigrations(connector, "db")).toBeNull();
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  assertSafeIdentifier,
  BASE_DB,
  backupDbName,
  DEFAULT_NAMING,
  dbNameFromConnectionString,
  defaultNamingForBase,
  devDbNameForBranch,
  findOrphanDbNames,
  findSlugCollisions,
  isBackupDbName,
  isWorktreeCloneDbName,
  MAX_DEV_DB_PREFIX_LENGTH,
  MAX_IDENTIFIER_LENGTH,
  type NamingConfig,
  parseBackupTimestamp,
  SHADOW_DB_SUFFIX,
  shadowDbNameFor,
  slugifyBranch,
} from "./worktree-naming";
import { assertNamingSafe } from "./worktree-ops";

const CUSTOM: NamingConfig = {
  baseDbName: "myapp_dev",
  snapshotDbName: "myapp_snapshot",
  devDbPrefix: "myapp_wt_",
  backupInfix: "_backup_",
};

describe("slugifyBranch", () => {
  it("lowercases and replaces non-alphanumerics", () => {
    expect(slugifyBranch("feature/foo-bar")).toBe("feature_foo_bar");
  });

  it("makes one underscore of whatever is between the words, and none at the ends", () => {
    expect(slugifyBranch("--feat//my -- branch__")).toBe("feat_my_branch");
  });

  it("trims leading and trailing underscores", () => {
    expect(slugifyBranch("/weird/")).toBe("weird");
  });

  it("truncates long branch names to fit postgres identifier limit", () => {
    const longBranch = "a".repeat(100);
    const slug = slugifyBranch(longBranch);
    expect(`app_dev_${slug}`.length).toBeLessThanOrEqual(MAX_IDENTIFIER_LENGTH);
  });

  it("collides for branches that normalize to the same slug", () => {
    expect(slugifyBranch("feature/foo")).toBe(slugifyBranch("feature-foo"));
  });
});

describe("devDbNameForBranch", () => {
  it("prefixes slug with dev db prefix", () => {
    expect(devDbNameForBranch("main", DEFAULT_NAMING)).toBe("app_dev_main");
  });
});

describe("shadowDbNameFor", () => {
  it("appends the shadow suffix to short parent names", () => {
    expect(shadowDbNameFor("app_dev_main")).toBe("app_dev_main_shadow");
  });

  it("truncates the parent (never the suffix) to stay within the identifier limit", () => {
    const parent = "p".repeat(MAX_IDENTIFIER_LENGTH);
    const shadow = shadowDbNameFor(parent);
    expect(shadow.length).toBeLessThanOrEqual(MAX_IDENTIFIER_LENGTH);
    expect(shadow.endsWith(SHADOW_DB_SUFFIX)).toBe(true);
    expect(shadow.startsWith("p".repeat(MAX_IDENTIFIER_LENGTH - SHADOW_DB_SUFFIX.length))).toBe(true);
  });

  it("does not change how parent names themselves are derived", () => {
    // The shadow budget must never shorten existing worktree DB names.
    const longBranch = "a".repeat(100);
    const parent = devDbNameForBranch(longBranch, DEFAULT_NAMING);
    expect(parent.length).toBe(MAX_IDENTIFIER_LENGTH);
    expect(shadowDbNameFor(parent).length).toBe(MAX_IDENTIFIER_LENGTH);
  });
});

describe("backupDbName", () => {
  it("embeds timestamp after backup infix", () => {
    expect(backupDbName("20260630120000", DEFAULT_NAMING)).toBe(`${BASE_DB}_bak_20260630120000`);
  });
});

describe("backupDbName length cap", () => {
  it("keeps a long-base backup name within the identifier limit and still round-trips", () => {
    // Regression: a base DB name >= 45 chars is a valid, accepted config, but the
    // unclamped `<base>_bak_<14 digits>` exceeded 63 and assertSafeIdentifier then
    // rejected it — breaking backup/promote/restore for that project.
    const base = "a".repeat(45);
    const naming = defaultNamingForBase(base);
    const name = backupDbName("20260704120000", naming);
    expect(name.length).toBeLessThanOrEqual(MAX_IDENTIFIER_LENGTH);
    expect(() => assertSafeIdentifier("backup database", name)).not.toThrow();
    expect(isBackupDbName(name, naming)).toBe(true);
    expect(parseBackupTimestamp(name, naming)).toBe("2026-07-04T12:00:00.000Z");
  });

  it("is unchanged for the default (short) base", () => {
    expect(backupDbName("20260630120000", DEFAULT_NAMING)).toBe(`${BASE_DB}_bak_20260630120000`);
  });
});

describe("parseBackupTimestamp", () => {
  it("parses backup db names to ISO timestamps", () => {
    const name = backupDbName("20260630143022", DEFAULT_NAMING);
    expect(parseBackupTimestamp(name, DEFAULT_NAMING)).toBe("2026-06-30T14:30:22.000Z");
  });

  it("returns null for a name that has the infix and a stamp at the same place, of another base", () => {
    const name = backupDbName("20260102030405", DEFAULT_NAMING);
    expect(parseBackupTimestamp(name, DEFAULT_NAMING)).toBe("2026-01-02T03:04:05.000Z");
    expect(parseBackupTimestamp(`x${name.slice(1)}`, DEFAULT_NAMING)).toBeNull();
  });

  it("returns null for unrelated database names", () => {
    expect(parseBackupTimestamp("app_dev_feature", DEFAULT_NAMING)).toBeNull();
  });

  it("returns null when the trailing stamp is too short", () => {
    expect(parseBackupTimestamp(`${BASE_DB}_bak_2026`, DEFAULT_NAMING)).toBeNull();
  });

  it("returns null when anything follows the 14-digit stamp", () => {
    expect(parseBackupTimestamp(`${BASE_DB}_bak_20260630143022_extra`, DEFAULT_NAMING)).toBeNull();
    expect(parseBackupTimestamp(`${BASE_DB}_bak_202606301430229`, DEFAULT_NAMING)).toBeNull();
  });

  it("returns null when the stamp is not a valid date", () => {
    expect(parseBackupTimestamp(`${BASE_DB}_bak_99999999999999`, DEFAULT_NAMING)).toBeNull();
  });
});

describe("isBackupDbName", () => {
  it("accepts timestamped backup names", () => {
    expect(isBackupDbName(backupDbName("20260630143022", DEFAULT_NAMING), DEFAULT_NAMING)).toBe(true);
  });

  it("rejects worktree and base names", () => {
    expect(isBackupDbName("app_dev_main", DEFAULT_NAMING)).toBe(false);
    expect(isBackupDbName(BASE_DB, DEFAULT_NAMING)).toBe(false);
  });
});

describe("isWorktreeCloneDbName", () => {
  it("never takes the base or the snapshot for one, not even when they are called like one", () => {
    const cfg = { ...CUSTOM, baseDbName: "myapp_wt_main", snapshotDbName: "myapp_wt_snapshot" };
    expect(["myapp_wt_main", "myapp_wt_snapshot", "myapp_wt_x"].filter((name) => isWorktreeCloneDbName(name, cfg))).toEqual(["myapp_wt_x"]);
  });

  it("accepts dev-prefixed clones and shadows, never base, snapshot or a backup sharing the prefix", () => {
    const naming = defaultNamingForBase("myapp_dev"); // backups (myapp_dev_bak_*) share the dev prefix
    expect(isWorktreeCloneDbName("myapp_dev_feature", naming)).toBe(true);
    expect(isWorktreeCloneDbName("myapp_dev_feature_shadow", naming)).toBe(true);
    expect(isWorktreeCloneDbName("myapp_dev_bak_20260101000000", naming)).toBe(false);
    expect(isWorktreeCloneDbName(naming.baseDbName, naming)).toBe(false);
    expect(isWorktreeCloneDbName("other_db", naming)).toBe(false);
  });
});

describe("findOrphanDbNames", () => {
  const dbs = [
    BASE_DB,
    "app_snapshot",
    "app_dev_main",
    "app_dev_feature_foo",
    "app_dev_gone_branch",
    `${BASE_DB}_bak_20260630143022`,
    "unrelated_db",
  ];

  it("returns dev-prefixed databases no live branch claims, sorted", () => {
    expect(findOrphanDbNames(dbs, ["main"], DEFAULT_NAMING)).toEqual(["app_dev_feature_foo", "app_dev_gone_branch"]);
  });

  it("never reports base, snapshot, backup, or non-prefixed databases", () => {
    expect(findOrphanDbNames(dbs, [], DEFAULT_NAMING)).toEqual(["app_dev_feature_foo", "app_dev_gone_branch", "app_dev_main"]);
  });

  it("treats a slug-collision database as claimed while either branch lives", () => {
    expect(findOrphanDbNames(["app_dev_feature_foo"], ["feature/foo"], DEFAULT_NAMING)).toEqual([]);
    expect(findOrphanDbNames(["app_dev_feature_foo"], ["feature-foo"], DEFAULT_NAMING)).toEqual([]);
  });

  it("does not let an empty-slug branch claim the bare prefix", () => {
    expect(findOrphanDbNames(["app_dev_"], ["///"], DEFAULT_NAMING)).toEqual(["app_dev_"]);
  });

  it("respects a custom naming config", () => {
    const names = ["myapp_wt_live", "myapp_wt_dead", "myapp_dev", "myapp_snapshot", "myapp_dev_backup_20260630143022"];
    expect(findOrphanDbNames(names, ["live"], CUSTOM)).toEqual(["myapp_wt_dead"]);
  });

  it("treats a live branch's shadow database as claimed", () => {
    const names = ["app_dev_main", "app_dev_main_shadow"];
    expect(findOrphanDbNames(names, ["main"], DEFAULT_NAMING)).toEqual([]);
  });

  it("reports a dead branch's shadow database as orphaned alongside its parent", () => {
    const names = ["app_dev_gone", "app_dev_gone_shadow"];
    expect(findOrphanDbNames(names, ["main"], DEFAULT_NAMING)).toEqual(["app_dev_gone", "app_dev_gone_shadow"]);
  });
});

describe("findSlugCollisions", () => {
  it("groups branches that map to the same dev database", () => {
    const collisions = findSlugCollisions(["feature/foo", "feature-foo", "other-branch"], DEFAULT_NAMING);
    expect(collisions.size).toBe(1);
    expect(collisions.get("app_dev_feature_foo")).toEqual(["feature/foo", "feature-foo"]);
  });
});

describe("assertSafeIdentifier", () => {
  it("accepts plain identifiers", () => {
    expect(() => assertSafeIdentifier("db", "app_dev_main")).not.toThrow();
  });

  it("rejects names with unsafe characters", () => {
    expect(() => assertSafeIdentifier("db", 'x"; DROP DATABASE y; --')).toThrow(/only letters, digits/);
    for (const name of ["has-dash", "", "naïve", "line\n", "a b", "a.b"]) {
      expect(() => assertSafeIdentifier("db", name), name).toThrow(/^invalid db: [^]*only letters, digits/);
    }
  });

  it("rejects names longer than the postgres identifier limit", () => {
    expect(() => assertSafeIdentifier("db", "a".repeat(MAX_IDENTIFIER_LENGTH))).not.toThrow();
    expect(() => assertSafeIdentifier("db", "a".repeat(MAX_IDENTIFIER_LENGTH + 1))).toThrow(/^invalid db: /);
  });
});

describe("custom NamingConfig", () => {
  it("uses the config's dev prefix for worktree db names", () => {
    expect(devDbNameForBranch("feature/foo", CUSTOM)).toBe("myapp_wt_feature_foo");
  });

  it("truncates slugs to the config prefix length", () => {
    const longBranch = "b".repeat(100);
    const name = devDbNameForBranch(longBranch, CUSTOM);
    expect(name.length).toBeLessThanOrEqual(MAX_IDENTIFIER_LENGTH);
    expect(name.startsWith("myapp_wt_")).toBe(true);
  });

  it("uses the config's base name and infix for backups", () => {
    const name = backupDbName("20260630143022", CUSTOM);
    expect(name).toBe("myapp_dev_backup_20260630143022");
    expect(isBackupDbName(name, CUSTOM)).toBe(true);
    expect(parseBackupTimestamp(name, CUSTOM)).toBe("2026-06-30T14:30:22.000Z");
  });

  it("does not treat a default-named backup as a backup under a custom config", () => {
    const defaultBackup = backupDbName("20260630143022", DEFAULT_NAMING);
    expect(isBackupDbName(defaultBackup, CUSTOM)).toBe(false);
  });

  it("groups collisions using the config prefix", () => {
    const collisions = findSlugCollisions(["feature/foo", "feature-foo"], CUSTOM);
    expect(collisions.get("myapp_wt_feature_foo")).toEqual(["feature/foo", "feature-foo"]);
  });
});

describe("defaultNamingForBase", () => {
  it("strips a trailing _development for the stem", () => {
    expect(defaultNamingForBase("myapp_development")).toEqual({
      baseDbName: "myapp_development",
      snapshotDbName: "myapp_snapshot",
      devDbPrefix: "myapp_dev_",
      backupInfix: "_bak_",
    });
  });

  it("strips a trailing _dev without colliding with the derived prefix", () => {
    const naming = defaultNamingForBase("myapp_dev");
    expect(naming.snapshotDbName).toBe("myapp_snapshot");
    expect(naming.devDbPrefix).toBe("myapp_dev_");
    expect(() => assertNamingSafe(naming)).not.toThrow();
  });

  it("uses the full name as stem when there is no dev suffix", () => {
    const naming = defaultNamingForBase("myapp");
    expect(naming.snapshotDbName).toBe("myapp_snapshot");
    expect(naming.devDbPrefix).toBe("myapp_dev_");
  });

  it("falls back to the full name when stripping empties the stem", () => {
    expect(defaultNamingForBase("_development").snapshotDbName).toBe("_development_snapshot");
    expect(defaultNamingForBase("_development").devDbPrefix).toBe("_development_dev_");
    expect(defaultNamingForBase("_dev").snapshotDbName).toBe("_dev_snapshot");
    expect(defaultNamingForBase("_dev").devDbPrefix).toBe("_dev_dev_");
  });

  it("truncates long stems to the identifier and prefix limits", () => {
    const naming = defaultNamingForBase("a".repeat(MAX_IDENTIFIER_LENGTH));
    expect(naming.snapshotDbName).toBe(`${"a".repeat(54)}_snapshot`);
    expect(naming.snapshotDbName.length).toBe(MAX_IDENTIFIER_LENGTH);
    expect(naming.devDbPrefix).toBe(`${"a".repeat(35)}_dev_`);
    expect(naming.devDbPrefix.length).toBe(MAX_DEV_DB_PREFIX_LENGTH);
  });

  it("shrinks the prefix when truncation would make it a prefix of the base name", () => {
    const naming = defaultNamingForBase(`${"a".repeat(35)}_dev_suffix`);
    expect(naming.devDbPrefix).toBe(`${"a".repeat(34)}_dev_`);
    expect(() => assertNamingSafe(naming)).not.toThrow();
  });

  it("always produces a config that passes assertNamingSafe", () => {
    const bases = [
      "myapp_development",
      "myapp_dev",
      "myapp",
      "_development",
      "_dev",
      "a".repeat(MAX_IDENTIFIER_LENGTH),
      `${"a".repeat(35)}_dev_suffix`,
      BASE_DB,
    ];
    for (const base of bases) {
      const naming = defaultNamingForBase(base);
      expect(() => assertNamingSafe(naming)).not.toThrow();
      expect(naming.snapshotDbName.length).toBeLessThanOrEqual(MAX_IDENTIFIER_LENGTH);
      expect(naming.devDbPrefix.length).toBeLessThanOrEqual(MAX_DEV_DB_PREFIX_LENGTH);
    }
  });

  it("does so wherever a `_dev_` is in the name, and however long it is", () => {
    for (const infix of ["_dev_", "_dev", "_dev_dev_", "__dev_", "_"]) {
      for (let at = 0; at + infix.length <= MAX_IDENTIFIER_LENGTH; at += 1) {
        for (const length of [at + infix.length, 40, 45, 54, 55, MAX_IDENTIFIER_LENGTH]) {
          const base = `${"a".repeat(at)}${infix}`.padEnd(length, "b");
          if (base.length <= MAX_IDENTIFIER_LENGTH) {
            expect(() => assertNamingSafe(defaultNamingForBase(base)), base).not.toThrow();
          }
        }
      }
    }
  });

  it("throws for unsafe base names", () => {
    for (const base of ["my-db", "", "a".repeat(MAX_IDENTIFIER_LENGTH + 1)]) {
      expect(() => defaultNamingForBase(base), base).toThrow(/^invalid baseDbName: .*only letters, digits/);
    }
  });

  it("strips suffixes case-sensitively", () => {
    expect(defaultNamingForBase("MyApp_Development").snapshotDbName).toBe("MyApp_Development_snapshot");
  });
});

describe("dbNameFromConnectionString", () => {
  it("returns the database in the URL path", () => {
    expect(dbNameFromConnectionString("postgres://u:p@localhost:5432/myapp_dev")).toBe("myapp_dev");
    expect(dbNameFromConnectionString("postgresql://u@host/myapp_dev")).toBe("myapp_dev");
  });

  it("decodes percent-encoded names", () => {
    expect(dbNameFromConnectionString("postgres://u@localhost/my%5Fdb")).toBe("my_db");
  });

  it("returns null when the path has no database", () => {
    expect(dbNameFromConnectionString("postgres://u:p@localhost:5432")).toBeNull();
    expect(dbNameFromConnectionString("postgres://u:p@localhost:5432/")).toBeNull();
  });

  it("returns null for non-postgres or unparseable strings", () => {
    expect(dbNameFromConnectionString("mysql://u@h/db")).toBeNull();
    expect(dbNameFromConnectionString("not a url")).toBeNull();
    expect(dbNameFromConnectionString("")).toBeNull();
  });
});

describe("the name of the base when nobody says one", () => {
  const load = async () => {
    vi.resetModules();
    return (await import("./worktree-naming")).BASE_DB;
  };
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("is what the environment says, also where there is no environment, as in the app's window", async () => {
    vi.stubEnv("BASE_DB", "shop_development");
    expect(await load()).toBe("shop_development");
    vi.stubEnv("BASE_DB", undefined);
    expect(await load()).toBe("app_development");
    vi.stubGlobal("process", undefined);
    expect(await load()).toBe("app_development");
  });
});

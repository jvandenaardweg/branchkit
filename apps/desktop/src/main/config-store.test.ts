import { describe, expect, it } from "vitest";

import type { ProjectInput } from "../shared/domain";
import { ConfigStore, type ProjectsPersistence, requireProject, type SecretBox, type StoredProject } from "./config-store";

function inMemoryStore(): ProjectsPersistence & { data: StoredProject[] } {
  let data: StoredProject[] = [];
  let lastActiveProjectId: string | null = null;
  let refreshIntervalMs = 8000;
  return {
    get data() {
      return data;
    },
    read: () => JSON.parse(JSON.stringify(data)),
    write: (projects) => {
      data = JSON.parse(JSON.stringify(projects));
    },
    readLastActiveProjectId: () => lastActiveProjectId,
    writeLastActiveProjectId: (id) => {
      lastActiveProjectId = id;
    },
    readRefreshIntervalMs: () => refreshIntervalMs,
    writeRefreshIntervalMs: (ms) => {
      refreshIntervalMs = ms;
    },
  };
}

const REVERSIBLE_SECRETS: SecretBox = {
  available: () => true,
  encrypt: (plain) => `enc:${Buffer.from(plain).toString("base64")}`,
  decrypt: (cipher) => Buffer.from(cipher.replace(/^enc:/, ""), "base64").toString("utf8"),
};

function idFactory(): () => string {
  let n = 0;
  return () => {
    n += 1;
    return `id-${n}`;
  };
}

const INPUT: ProjectInput = {
  name: "App",
  repoDir: "/repo",
  baseConnectionString: "postgres://u:secretpw@localhost:5432/app_dev",
  naming: { baseDbName: "app_dev", snapshotDbName: "app_snap", devDbPrefix: "app_dev_wt_", backupInfix: "_bak_" },
  migration: { type: "prisma", migrationsPath: "prisma/migrations" },
  injection: { mode: "display" },
  provisioning: { autoDrop: true, autoEnsure: true, notifyOnSuccess: false, shadowDb: true },
};

function makeStore(): { store: ConfigStore; persistence: ReturnType<typeof inMemoryStore> } {
  const persistence = inMemoryStore();
  const store = new ConfigStore(persistence, REVERSIBLE_SECRETS, idFactory());
  return { store, persistence };
}

describe("ConfigStore", () => {
  it("reads persistence once across repeated list/get, and writes refresh the cache", () => {
    const persistence = inMemoryStore();
    let reads = 0;
    const counting: ProjectsPersistence = {
      ...persistence,
      read: () => {
        reads += 1;
        return persistence.read();
      },
    };
    const store = new ConfigStore(counting, REVERSIBLE_SECRETS, idFactory());
    const { id } = store.add(INPUT);
    store.list();
    store.list();
    store.get(id);
    expect(reads).toBe(1);
    store.update(id, { ...INPUT, name: "Renamed", baseConnectionString: "" });
    // The update served from and refreshed the cache — no re-read.
    expect(store.list()[0].name).toBe("Renamed");
    expect(reads).toBe(1);
    store.remove(id);
    expect(store.list()).toEqual([]);
    expect(reads).toBe(1);
  });

  it("memoizes secret decryption per ciphertext", () => {
    let decrypts = 0;
    const secrets: SecretBox = {
      ...REVERSIBLE_SECRETS,
      decrypt: (cipher) => {
        decrypts += 1;
        return REVERSIBLE_SECRETS.decrypt(cipher);
      },
    };
    const store = new ConfigStore(inMemoryStore(), secrets, idFactory());
    const { id } = store.add(INPUT);
    store.get(id);
    store.get(id);
    expect(decrypts).toBe(1);
    expect(store.get(id)?.baseConnectionString).toBe("postgres://u:secretpw@localhost:5432/app_dev");
  });

  it("adds a project and never exposes the secret in the summary", () => {
    const { store } = makeStore();
    const summary = store.add(INPUT);
    expect(summary.id).toBe("id-1");
    expect(summary.hasConnection).toBe(true);
    expect(summary).not.toHaveProperty("baseConnectionString");
    expect(store.list()).toHaveLength(1);
  });

  it("persists the connection secret encrypted, not in plaintext", () => {
    const { store, persistence } = makeStore();
    store.add(INPUT);
    const raw = JSON.stringify(persistence.data);
    expect(raw).not.toContain("secretpw");
    expect(persistence.data[0].encryptedConnection).toMatch(/^enc:/);
  });

  it("decrypts the secret only via get()", () => {
    const { store } = makeStore();
    const { id } = store.add(INPUT);
    const config = store.get(id);
    expect(config?.baseConnectionString).toBe("postgres://u:secretpw@localhost:5432/app_dev");
  });

  it("keeps the existing secret when update omits the connection string", () => {
    const { store } = makeStore();
    const { id } = store.add(INPUT);
    store.update(id, { ...INPUT, name: "Renamed", baseConnectionString: "" });
    const config = store.get(id);
    expect(config?.name).toBe("Renamed");
    expect(config?.baseConnectionString).toBe("postgres://u:secretpw@localhost:5432/app_dev");
  });

  it("re-encrypts when update supplies a new connection string", () => {
    const { store } = makeStore();
    const { id } = store.add(INPUT);
    store.update(id, { ...INPUT, baseConnectionString: "postgres://u:newpw@localhost:5432/app_dev" });
    expect(store.get(id)?.baseConnectionString).toContain("newpw");
  });

  it("removes a project", () => {
    const { store } = makeStore();
    const { id } = store.add(INPUT);
    store.remove(id);
    expect(store.list()).toHaveLength(0);
  });

  it("rejects an unsafe database name in the naming config", () => {
    const { store } = makeStore();
    expect(() => store.add({ ...INPUT, naming: { ...INPUT.naming, snapshotDbName: "bad name; DROP" } })).toThrow(/only letters/);
  });

  it("derives the base DB name from the connection string, ignoring the form value", () => {
    const { store } = makeStore();
    const summary = store.add({ ...INPUT, naming: { ...INPUT.naming, baseDbName: "typed_by_hand" } });
    expect(summary.naming.baseDbName).toBe("app_dev");
  });

  it("re-derives the base DB name when update supplies a new connection string", () => {
    const { store } = makeStore();
    const { id } = store.add(INPUT);
    const summary = store.update(id, { ...INPUT, baseConnectionString: "postgres://u:pw@localhost:5432/other_db" });
    expect(summary.naming.baseDbName).toBe("other_db");
  });

  it("derives the base DB name from the stored secret when update omits the connection string", () => {
    const { store } = makeStore();
    const { id } = store.add(INPUT);
    const summary = store.update(id, { ...INPUT, baseConnectionString: "", naming: { ...INPUT.naming, baseDbName: "tampered_name" } });
    expect(summary.naming.baseDbName).toBe("app_dev");
  });

  it("rejects a connection string without a database name", () => {
    const { store } = makeStore();
    expect(() => store.add({ ...INPUT, baseConnectionString: "postgres://u:pw@localhost:5432" })).toThrow(/database name/);
  });

  it("rejects a connection string whose database is not a safe identifier", () => {
    const { store } = makeStore();
    expect(() => store.add({ ...INPUT, baseConnectionString: "postgres://u:pw@localhost:5432/bad-name" })).toThrow(/only letters/);
  });

  it("rejects file injection without a target file and key", () => {
    const { store } = makeStore();
    expect(() => store.add({ ...INPUT, injection: { mode: "file" } })).toThrow(/file injection requires/);
  });

  it("rejects a file-injection target that is absolute or escapes the worktree", () => {
    const { store } = makeStore();
    expect(() => store.add({ ...INPUT, injection: { mode: "file", targetFile: "/etc/evil", key: "DATABASE_URL" } })).toThrow(
      /relative path/
    );
    expect(() => store.add({ ...INPUT, injection: { mode: "file", targetFile: "../evil.env", key: "DATABASE_URL" } })).toThrow(
      /relative path/
    );
  });

  it("rejects a non-postgres connection string", () => {
    const { store } = makeStore();
    expect(() => store.add({ ...INPUT, baseConnectionString: "mysql://u@h/db" })).toThrow(/postgres/);
  });

  it("refuses to store a secret when secure storage is unavailable", () => {
    const persistence = inMemoryStore();
    const store = new ConfigStore(persistence, { ...REVERSIBLE_SECRETS, available: () => false }, idFactory());
    expect(() => store.add(INPUT)).toThrow(/secure storage is unavailable/);
  });

  it("round-trips the last-active project id (default null)", () => {
    const { store } = makeStore();
    expect(store.getLastActiveProjectId()).toBeNull();
    store.setLastActiveProjectId("id-1");
    expect(store.getLastActiveProjectId()).toBe("id-1");
    store.setLastActiveProjectId(null);
    expect(store.getLastActiveProjectId()).toBeNull();
  });

  it("treats an absent last-active persistence backend as null", () => {
    // Older/in-memory persistence without the optional methods must not throw.
    const persistence: ProjectsPersistence = { read: () => [], write: () => {} };
    const store = new ConfigStore(persistence, REVERSIBLE_SECRETS, idFactory());
    expect(store.getLastActiveProjectId()).toBeNull();
    expect(() => store.setLastActiveProjectId("x")).not.toThrow();
  });

  it("round-trips the refresh interval, normalizing unknown values to the default", () => {
    const { store } = makeStore();
    expect(store.getRefreshIntervalMs()).toBe(8000);

    store.setRefreshIntervalMs(30_000);
    expect(store.getRefreshIntervalMs()).toBe(30_000);

    store.setRefreshIntervalMs(1234); // not an allowed option → falls back to the default
    expect(store.getRefreshIntervalMs()).toBe(8000);
  });

  it("defaults the refresh interval when persistence doesn't support it", () => {
    const persistence: ProjectsPersistence = { read: () => [], write: () => {} };
    const store = new ConfigStore(persistence, REVERSIBLE_SECRETS, idFactory());
    expect(store.getRefreshIntervalMs()).toBe(8000);
    expect(() => store.setRefreshIntervalMs(30_000)).not.toThrow();
  });

  it("round-trips provisioning settings", () => {
    const { store } = makeStore();
    const { id } = store.add(INPUT);
    expect(store.get(id)?.provisioning).toEqual({ autoDrop: true, autoEnsure: true, notifyOnSuccess: false, shadowDb: true });
    expect(store.list()[0].provisioning).toEqual({ autoDrop: true, autoEnsure: true, notifyOnSuccess: false, shadowDb: true });
  });

  it("defaults provisioning for projects stored before the setting existed", () => {
    const { store: seed, persistence } = makeStore();
    const { id } = seed.add(INPUT);
    // Simulate a legacy store entry written before `provisioning` existed — it
    // predates the app launch, so a FRESH store reads it from disk (the project
    // cache deliberately ignores external edits within a running session).
    const legacy = persistence.data;
    (legacy[0] as Partial<StoredProject>).provisioning = undefined;
    persistence.write(legacy);
    const store = new ConfigStore(persistence, REVERSIBLE_SECRETS, idFactory());

    const expected = { autoDrop: false, autoEnsure: false, notifyOnSuccess: true, shadowDb: false };
    expect(store.get(id)?.provisioning).toEqual(expected);
    expect(store.list()[0].provisioning).toEqual(expected);
  });

  it("round-trips autoFetchIntervalMinutes and defaults an absent input value to 0", () => {
    const { store } = makeStore();
    const on = store.add({ ...INPUT, autoFetchIntervalMinutes: 5 });
    expect(store.get(on.id)?.autoFetchIntervalMinutes).toBe(5);
    expect(store.list().find((p) => p.id === on.id)?.autoFetchIntervalMinutes).toBe(5);

    const off = store.add({ ...INPUT, name: "Other" });
    expect(store.get(off.id)?.autoFetchIntervalMinutes).toBe(0);
  });

  it("reads autoFetchIntervalMinutes as 0 for projects stored before the setting existed", () => {
    const { store: seed, persistence } = makeStore();
    const { id } = seed.add({ ...INPUT, autoFetchIntervalMinutes: 15 });
    // Same legacy-entry simulation as the provisioning default test above.
    const legacy = persistence.data;
    (legacy[0] as Partial<StoredProject>).autoFetchIntervalMinutes = undefined;
    persistence.write(legacy);
    const store = new ConfigStore(persistence, REVERSIBLE_SECRETS, idFactory());

    expect(store.get(id)?.autoFetchIntervalMinutes).toBe(0);
    expect(store.list()[0].autoFetchIntervalMinutes).toBe(0);
  });

  it("rejects a blank project name", () => {
    const { store } = makeStore();
    expect(() => store.add({ ...INPUT, name: "   " })).toThrow(/project name is required/);
  });

  it("rejects a blank repository directory", () => {
    const { store } = makeStore();
    expect(() => store.add({ ...INPUT, repoDir: "  " })).toThrow(/repository directory is required/);
  });

  it("rejects a prisma migrationsPath that is present but blank", () => {
    const { store } = makeStore();
    expect(() => store.add({ ...INPUT, migration: { type: "prisma", migrationsPath: "   " } })).toThrow(/migrationsPath cannot be blank/);
  });

  it("accepts a prisma project with no migrationsPath set", () => {
    const { store } = makeStore();
    const summary = store.add({ ...INPUT, migration: { type: "prisma" } });
    expect(summary.migration).toEqual({ type: "prisma" });
  });

  it("accepts a project with no migrations (type: none)", () => {
    const { store } = makeStore();
    const summary = store.add({ ...INPUT, migration: { type: "none" } });
    expect(summary.migration.type).toBe("none");
  });

  it("accepts a valid relative file-injection target", () => {
    const { store } = makeStore();
    const summary = store.add({ ...INPUT, injection: { mode: "file", targetFile: "config/.env.local", key: "DATABASE_URL" } });
    expect(summary.injection).toEqual({ mode: "file", targetFile: "config/.env.local", key: "DATABASE_URL" });
  });

  it("rejects file injection missing only the key", () => {
    const { store } = makeStore();
    expect(() => store.add({ ...INPUT, injection: { mode: "file", targetFile: "sub/.env", key: "  " } })).toThrow(
      /file injection requires/
    );
  });

  it("adds a project without a connection string (no secret, naming from input)", () => {
    const { store } = makeStore();
    const summary = store.add({ ...INPUT, baseConnectionString: "" });
    expect(summary.hasConnection).toBe(false);
    expect(summary.naming.baseDbName).toBe("app_dev");
    expect(store.get(summary.id)?.baseConnectionString).toBe("");
  });

  it("returns null from get() for an unknown id", () => {
    const { store } = makeStore();
    expect(store.get("nope")).toBeNull();
  });

  it("throws when update targets an unknown id", () => {
    const { store } = makeStore();
    expect(() => store.update("nope", INPUT)).toThrow(/project not found: nope/);
  });
});

describe("requireProject", () => {
  it("returns the project for a known id and throws for an unknown one", () => {
    const { store } = makeStore();
    const added = store.add(INPUT);
    expect(requireProject(store, added.id).id).toBe(added.id);
    expect(() => requireProject(store, "nope")).toThrow(/project not found: nope/);
  });
});

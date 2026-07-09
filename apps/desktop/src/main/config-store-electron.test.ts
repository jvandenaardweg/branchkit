import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectInput } from "../shared/domain";

// Hoisted spies + fake-store registry so the vi.mock factories (also hoisted) can
// reference them and the tests can inspect what actually hit disk/keychain.
const mocks = vi.hoisted(() => {
  const isEncryptionAvailable = vi.fn(() => true);
  // Reversible "seal" so the base64 → Buffer → base64 roundtrip is observable.
  const encryptString = vi.fn((plain: string) => Buffer.from(`sealed:${plain}`));
  const decryptString = vi.fn((buf: Buffer) => buf.toString("utf8").replace(/^sealed:/, ""));
  const stores: Array<{ get(key: string): unknown }> = [];
  return { isEncryptionAvailable, encryptString, decryptString, stores };
});

vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: mocks.isEncryptionAvailable,
    encryptString: mocks.encryptString,
    decryptString: mocks.decryptString,
  },
}));

vi.mock("electron-store", () => ({
  // Faithful to electron-store: get(key)/set(key, val) over constructor defaults,
  // roundtripping through JSON like the real on-disk persistence does.
  default: class FakeStore {
    private data: Record<string, unknown>;
    constructor(opts: { name: string; defaults: Record<string, unknown> }) {
      this.data = JSON.parse(JSON.stringify(opts.defaults));
      mocks.stores.push(this);
    }
    get(key: string): unknown {
      return JSON.parse(JSON.stringify(this.data[key] ?? null));
    }
    set(key: string, value: unknown): void {
      this.data[key] = JSON.parse(JSON.stringify(value ?? null));
    }
  },
}));

const { createConfigStore } = await import("./config-store-electron");

const INPUT: ProjectInput = {
  name: "App",
  repoDir: "/repo",
  baseConnectionString: "postgres://u:secretpw@localhost:5432/app_dev",
  naming: { baseDbName: "app_dev", snapshotDbName: "app_snap", devDbPrefix: "app_dev_wt_", backupInfix: "_bak_" },
  migration: { type: "prisma", migrationsPath: "prisma/migrations" },
  injection: { mode: "display" },
  provisioning: { autoDrop: true, autoEnsure: true, notifyOnSuccess: false, shadowDb: true },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isEncryptionAvailable.mockReturnValue(true);
  mocks.stores.length = 0;
});

describe("createConfigStore", () => {
  it("encrypts the connection through safeStorage as base64 and decrypts it on read", () => {
    const store = createConfigStore();
    const summary = store.add(INPUT);

    // The secret went through safeStorage.encryptString(plain).toString("base64").
    expect(mocks.isEncryptionAvailable).toHaveBeenCalled();
    expect(mocks.encryptString).toHaveBeenCalledWith("postgres://u:secretpw@localhost:5432/app_dev");
    expect(summary.hasConnection).toBe(true);

    const persisted = mocks.stores[0].get("projects") as Array<{ encryptedConnection: string }>;
    const cipher = persisted[0].encryptedConnection;
    expect(cipher).not.toContain("secretpw");
    expect(cipher).toMatch(/^[A-Za-z0-9+/=]+$/);
    expect(Buffer.from(cipher, "base64").toString("utf8")).toBe("sealed:postgres://u:secretpw@localhost:5432/app_dev");

    // Reading the full config decrypts via safeStorage.decryptString(Buffer.from(base64)).
    const config = store.get(summary.id);
    expect(mocks.decryptString).toHaveBeenCalledTimes(1);
    expect(config?.baseConnectionString).toBe("postgres://u:secretpw@localhost:5432/app_dev");
  });

  it("persists the project list through the electron-store get/set wiring", () => {
    const store = createConfigStore();
    const first = store.add(INPUT);
    const second = store.add({ ...INPUT, name: "Other" });

    expect(store.list().map((p) => p.name)).toEqual(["App", "Other"]);
    expect(store.get(second.id)?.name).toBe("Other");

    store.remove(first.id);
    expect(store.list().map((p) => p.id)).toEqual([second.id]);
  });

  it("mints unique randomUUID-based ids", () => {
    const store = createConfigStore();
    const a = store.add(INPUT);
    const b = store.add(INPUT);

    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    expect(a.id).toMatch(uuid);
    expect(b.id).toMatch(uuid);
    expect(a.id).not.toBe(b.id);
  });

  it("round-trips lastActiveProjectId through the store (default null)", () => {
    const store = createConfigStore();
    expect(store.getLastActiveProjectId()).toBeNull();

    store.setLastActiveProjectId("proj-123");
    expect(store.getLastActiveProjectId()).toBe("proj-123");
    expect(mocks.stores[0].get("lastActiveProjectId")).toBe("proj-123");

    store.setLastActiveProjectId(null);
    expect(store.getLastActiveProjectId()).toBeNull();
  });

  it("round-trips autoUpdateEnabled through the store (default true)", () => {
    const store = createConfigStore();
    expect(store.getAutoUpdateEnabled()).toBe(true);

    store.setAutoUpdateEnabled(false);
    expect(store.getAutoUpdateEnabled()).toBe(false);
    expect(mocks.stores[0].get("autoUpdateEnabled")).toBe(false);

    store.setAutoUpdateEnabled(true);
    expect(store.getAutoUpdateEnabled()).toBe(true);
  });

  it("round-trips refreshIntervalMs through the store (default 8000, invalid values normalized)", () => {
    const store = createConfigStore();
    expect(store.getRefreshIntervalMs()).toBe(8000);

    store.setRefreshIntervalMs(60_000);
    expect(store.getRefreshIntervalMs()).toBe(60_000);
    expect(mocks.stores[0].get("refreshIntervalMs")).toBe(60_000);

    store.setRefreshIntervalMs(1234);
    expect(store.getRefreshIntervalMs()).toBe(8000);
  });

  it("refuses to store a secret when safeStorage encryption is unavailable", () => {
    mocks.isEncryptionAvailable.mockReturnValue(false);
    const store = createConfigStore();
    expect(() => store.add(INPUT)).toThrow(/secure storage is unavailable/);
  });
});

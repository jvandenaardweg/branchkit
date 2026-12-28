import { beforeEach, describe, expect, it, vi } from "vitest";

import { cachedMigrationScan, clearMigrationScanCache } from "./migration-scan-cache";

const SQL = 'CREATE TABLE "x" ("id" int);';

describe("cachedMigrationScan", () => {
  beforeEach(() => {
    clearMigrationScanCache();
  });

  it("reads + scans + caches on a miss, then serves the same scan on a hit without re-reading", async () => {
    const read = vi.fn<() => Promise<string | null>>().mockResolvedValue(SQL);
    const first = await cachedMigrationScan("/repo/migrations", "0001_init", read);
    const second = await cachedMigrationScan("/repo/migrations", "0001_init", read);

    expect(read).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
    expect(first.unreadable).toBeFalsy();
  });

  it("keys the cache on dir + name (a different name is a separate miss)", async () => {
    const read = vi.fn<() => Promise<string | null>>().mockResolvedValue("");

    await cachedMigrationScan("/repo/migrations", "0001", read);
    await cachedMigrationScan("/repo/migrations", "0002", read);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("does not cache an unreadable scan — a null read is retried on every call", async () => {
    const read = vi.fn<() => Promise<string | null>>().mockResolvedValue(null);
    const first = await cachedMigrationScan("/repo/migrations", "0001", read);
    const second = await cachedMigrationScan("/repo/migrations", "0001", read);

    expect(first.unreadable).toBe(true);
    expect(second.unreadable).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("evicts the oldest entry once the cache exceeds its FIFO cap", async () => {
    // CACHE_LIMIT is 512 — inserting a 513th readable scan evicts the first (m0).
    for (let i = 0; i < 513; i++) {
      await cachedMigrationScan("/repo/migrations", `m${i}`, () => Promise.resolve(SQL));
    }

    // m0 was evicted → re-requesting it reads again (a miss).
    const readEvicted = vi.fn<() => Promise<string | null>>().mockResolvedValue(SQL);

    await cachedMigrationScan("/repo/migrations", "m0", readEvicted);
    expect(readEvicted).toHaveBeenCalledTimes(1);
    // The most recent entry (m512) is still cached → served without re-reading.
    const readLast = vi.fn<() => Promise<string | null>>().mockResolvedValue(SQL);

    await cachedMigrationScan("/repo/migrations", "m512", readLast);
    expect(readLast).not.toHaveBeenCalled();
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";

import { cachedListApplied, clearAppliedMigrationsCache } from "./applied-migrations-cache";

afterEach(() => {
  clearAppliedMigrationsCache();
  vi.useRealTimers();
});

describe("cachedListApplied", () => {
  it("serves repeated reads for the same key from the cache", async () => {
    const fetch = vi.fn().mockResolvedValue(["m1", "m2"]);

    expect(await cachedListApplied("k", fetch)).toEqual(["m1", "m2"]);
    expect(await cachedListApplied("k", fetch)).toEqual(["m1", "m2"]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("caches null results too — an unreadable history stays unreadable for a tick", async () => {
    const fetch = vi.fn().mockResolvedValue(null);

    expect(await cachedListApplied("k", fetch)).toBeNull();
    expect(await cachedListApplied("k", fetch)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keys are independent", async () => {
    const fetch = vi.fn().mockResolvedValue([]);

    await cachedListApplied("a", fetch);
    await cachedListApplied("b", fetch);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("refetches after the TTL expires", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn().mockResolvedValue(["m1"]);

    await cachedListApplied("k", fetch);
    vi.advanceTimersByTime(31_000);
    await cachedListApplied("k", fetch);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("refetches after an explicit clear (action completed / user refresh)", async () => {
    const fetch = vi.fn().mockResolvedValue(["m1"]);

    await cachedListApplied("k", fetch);
    clearAppliedMigrationsCache();
    await cachedListApplied("k", fetch);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("evicts the stalest key at the FIFO cap", async () => {
    const fetch = vi.fn().mockResolvedValue([]);

    // Fill to one past the 256-entry cap: k0 (the stalest) is evicted.
    for (let i = 0; i <= 256; i++) {
      await cachedListApplied(`k${i}`, fetch);
    }

    expect(fetch).toHaveBeenCalledTimes(257);
    await cachedListApplied("k0", fetch); // evicted → refetch
    expect(fetch).toHaveBeenCalledTimes(258);
    await cachedListApplied("k256", fetch); // most recent → still cached
    expect(fetch).toHaveBeenCalledTimes(258);
  });
});

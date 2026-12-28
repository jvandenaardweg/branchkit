import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const fakeStore = { marker: "fake-config-store" };

  return { fakeStore, createConfigStore: vi.fn(() => fakeStore) };
});

vi.mock("./config-store-electron", () => ({ createConfigStore: mocks.createConfigStore }));

beforeEach(() => {
  // Fresh module registry so the process-wide `instance` singleton resets between tests.
  vi.resetModules();
  mocks.createConfigStore.mockClear();
});

describe("getConfigStore", () => {
  it("memoizes: builds the store once and returns the same instance on every call", async () => {
    const { getConfigStore } = await import("./store");

    const first = getConfigStore();
    const second = getConfigStore();

    expect(first).toBe(mocks.fakeStore);
    expect(second).toBe(first);
    expect(mocks.createConfigStore).toHaveBeenCalledTimes(1);
  });
});

describe("initializeConfigStore", () => {
  it("eagerly builds the store, and later getConfigStore() reuses it without rebuilding", async () => {
    const { getConfigStore, initializeConfigStore } = await import("./store");

    initializeConfigStore();
    expect(mocks.createConfigStore).toHaveBeenCalledTimes(1);

    expect(getConfigStore()).toBe(mocks.fakeStore);
    expect(mocks.createConfigStore).toHaveBeenCalledTimes(1);
  });
});

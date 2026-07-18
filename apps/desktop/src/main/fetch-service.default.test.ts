import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectSummary } from "../shared/domain";

// Exercises the DEFAULT module instance (the real ports wired into defaultService and
// the module-level export delegates) — the fake-port suite in fetch-service.test.ts
// covers the scheduling logic itself. The side-effecting collaborators (git, store,
// topology-service) are module-mocked; the origin-fetch registry runs for real so the
// record path is covered end-to-end.
const H = vi.hoisted(() => ({
  fetchOrigin: vi.fn(async (_repoDir: string, _opts?: unknown) => {}),
  originRemoteUrl: vi.fn(async (_repoDir: string): Promise<string | null> => "git@github.com:acme/app.git"),
  refreshNow: vi.fn(),
  projects: [] as ProjectSummary[],
}));

vi.mock("@branchkit/node/git", () => ({ fetchOrigin: H.fetchOrigin, originRemoteUrl: H.originRemoteUrl }));
vi.mock("./store", () => ({ getConfigStore: () => ({ list: () => H.projects }) }));
vi.mock("./topology-service", () => ({ refreshNow: H.refreshNow }));

const fetchService = await import("./fetch-service");
const { originFetchAttempts } = await import("./origin-fetch-state");

function project(id: string, autoFetchOrigin: boolean): ProjectSummary {
  return { id, repoDir: `/repo-${id}`, autoFetchOrigin } as unknown as ProjectSummary;
}

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

beforeEach(() => {
  vi.clearAllMocks();
  originFetchAttempts.clear();
  H.projects = [];
});

afterEach(() => {
  fetchService.stop();
  vi.useRealTimers();
});

describe("fetch-service default instance", () => {
  it("fetchOriginForProject fetches non-interactively with the timeout and records into the real registry", async () => {
    await fetchService.fetchOriginForProject("p1", "/repo-p1");

    expect(H.fetchOrigin).toHaveBeenCalledWith("/repo-p1", { nonInteractive: true, timeoutMs: fetchService.FETCH_TIMEOUT_MS });
    expect(originFetchAttempts.get("p1")).toMatchObject({ error: null, ok: true });
  });

  it("fetchOriginForProject records the failure and rethrows", async () => {
    H.fetchOrigin.mockRejectedValueOnce(new Error("git fetch origin failed: auth"));

    await expect(fetchService.fetchOriginForProject("p1", "/repo-p1")).rejects.toThrow(/auth/);
    expect(originFetchAttempts.get("p1")).toMatchObject({ error: "git fetch origin failed: auth", ok: false });
  });

  it("runNow reads projects from the store, skips no-origin repos, and refreshes the topology once", async () => {
    H.projects = [project("p1", true), project("p2", true), project("p3", false)];
    H.originRemoteUrl.mockImplementation(async (repoDir: string) => (repoDir === "/repo-p2" ? null : "git@github.com:acme/app.git"));

    await fetchService.runNow();

    expect(H.fetchOrigin.mock.calls.map((call) => call[0])).toEqual(["/repo-p1"]);
    expect(originFetchAttempts.get("p1")).toMatchObject({ ok: true });
    expect(originFetchAttempts.get("p2")).toBeNull();
    expect(H.refreshNow).toHaveBeenCalledTimes(1);
  });

  it("start() fetches immediately, re-arms on the real timer at the fixed interval, and stop() cancels it", async () => {
    vi.useFakeTimers();
    H.projects = [project("p1", true)];

    fetchService.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(H.fetchOrigin).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(fetchService.FETCH_INTERVAL_MS);
    expect(H.fetchOrigin).toHaveBeenCalledTimes(2);

    fetchService.stop();
    await vi.advanceTimersByTimeAsync(fetchService.FETCH_INTERVAL_MS * 2);
    expect(H.fetchOrigin).toHaveBeenCalledTimes(2);
  });
});

describe("origin-fetch registry", () => {
  it("clear() empties every recorded attempt", async () => {
    await fetchService.fetchOriginForProject("p1", "/repo-p1");
    expect(originFetchAttempts.get("p1")).not.toBeNull();

    originFetchAttempts.clear();
    expect(originFetchAttempts.get("p1")).toBeNull();
    await flush();
  });
});

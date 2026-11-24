import { afterEach, describe, expect, it, vi } from "vitest";

const gitMocks = vi.hoisted(() => ({ fetchOrigin: vi.fn(async (_repoDir: string, _opts?: unknown) => ({ refUpdates: [] as string[] })) }));
vi.mock("@branchkit/node/git", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@branchkit/node/git")>()),
  fetchOrigin: gitMocks.fetchOrigin,
}));

import { DEFAULT_DEPS, readStream } from "./commands-base";

describe("DEFAULT_DEPS", () => {
  it("git shells out to the real git binary and returns its stdout", async () => {
    // `git --version` reads no repo, network, or filesystem state — it just exercises
    // the default execFile-backed runner that tests otherwise stub out.
    expect(await DEFAULT_DEPS.git(["--version"])).toMatch(/git version/);
  });
});

describe("DEFAULT_DEPS fetchOrigin (TTY gate)", () => {
  const stdin = process.stdin as unknown as { isTTY?: boolean };
  const originalIsTTY = stdin.isTTY;

  afterEach(() => {
    stdin.isTTY = originalIsTTY;
    gitMocks.fetchOrigin.mockClear();
  });

  it("stays fully interactive on a TTY (git may prompt; no timeout)", async () => {
    stdin.isTTY = true;
    await DEFAULT_DEPS.fetchOrigin("/repo");
    expect(gitMocks.fetchOrigin).toHaveBeenCalledWith("/repo");
  });

  it("suppresses prompts and bounds the fetch off a TTY (scripts/CI must not hang on a credential helper)", async () => {
    stdin.isTTY = undefined;
    await DEFAULT_DEPS.fetchOrigin("/repo");
    expect(gitMocks.fetchOrigin).toHaveBeenCalledWith("/repo", { nonInteractive: true, timeoutMs: 120_000 });
  });
});

describe("DEFAULT_DEPS process boundaries", () => {
  it("pgToolsAvailable probes the bundled root and confirm honors --yes without prompting", async () => {
    expect(typeof DEFAULT_DEPS.pgToolsAvailable()).toBe("boolean");
    expect(typeof DEFAULT_DEPS.isInteractive()).toBe("boolean");
    await expect(DEFAULT_DEPS.confirm("prompt", true)).resolves.toBe(true);
  });

  it("readStdin concatenates a stream (via readStream)", async () => {
    async function* chunks() {
      yield "hello ";
      yield Buffer.from("world");
    }
    await expect(readStream(chunks())).resolves.toBe("hello world");
  });
});

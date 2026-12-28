import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

// The disk cache lives under electron's userData and the owner comes from ./git;
// both are stubbed so each tier of the resolution order (memory → disk → network)
// can be driven from the test.
const state = vi.hoisted(() => ({ userData: "", owner: null as string | null }));

vi.mock("electron", () => ({ app: { getPath: () => state.userData } }));
vi.mock("@branchkit/node/git", () => ({ githubOwner: async () => state.owner }));

const fetchMock = vi.fn();

vi.stubGlobal("fetch", fetchMock);

const PNG = Buffer.from("png-bytes");
const PNG_URI = `data:image/png;base64,${PNG.toString("base64")}`;

/** Fresh module per test — the owner → data-URI memo is module-level state. */
async function loadGetProjectAvatar() {
  vi.resetModules();

  return (await import("./github-avatar")).getProjectAvatar;
}

beforeEach(async () => {
  state.userData = await mkdtemp(join(tmpdir(), "branchkit-avatar-"));
  state.owner = "octocat";
  fetchMock.mockReset();
});

describe("getProjectAvatar", () => {
  it("returns null without fetching when the repo has no GitHub remote", async () => {
    state.owner = null;
    const getProjectAvatar = await loadGetProjectAvatar();

    await expect(getProjectAvatar("/repo")).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fetches the avatar, returns a data URI, and persists the disk cache", async () => {
    fetchMock.mockResolvedValue(new Response(PNG));
    const getProjectAvatar = await loadGetProjectAvatar();

    await expect(getProjectAvatar("/repo")).resolves.toBe(PNG_URI);

    expect(fetchMock).toHaveBeenCalledWith("https://github.com/octocat.png?size=64");
    const onDisk = await readFile(join(state.userData, "avatars", "octocat.png"));

    expect(onDisk.equals(PNG)).toBe(true);
  });

  it("serves the disk cache without hitting the network", async () => {
    await mkdir(join(state.userData, "avatars"), { recursive: true });
    await writeFile(join(state.userData, "avatars", "octocat.png"), PNG);
    const getProjectAvatar = await loadGetProjectAvatar();

    await expect(getProjectAvatar("/repo")).resolves.toBe(PNG_URI);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("memoizes per owner — a second call re-fetches nothing", async () => {
    fetchMock.mockResolvedValue(new Response(PNG));
    const getProjectAvatar = await loadGetProjectAvatar();

    await getProjectAvatar("/repo");
    await expect(getProjectAvatar("/repo")).resolves.toBe(PNG_URI);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("caches a failed fetch as null so an unreachable owner is not retried every poll", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    const getProjectAvatar = await loadGetProjectAvatar();

    await expect(getProjectAvatar("/repo")).resolves.toBeNull();
    await expect(getProjectAvatar("/repo")).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns null on a non-ok response", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 404 }));
    const getProjectAvatar = await loadGetProjectAvatar();

    await expect(getProjectAvatar("/repo")).resolves.toBeNull();
  });

  it("still serves the avatar this session when the disk cache cannot be written", async () => {
    // A plain file where the avatars/ dir should be makes mkdir/writeFile fail.
    await writeFile(join(state.userData, "avatars"), "not a directory");
    fetchMock.mockResolvedValue(new Response(PNG));
    const getProjectAvatar = await loadGetProjectAvatar();

    await expect(getProjectAvatar("/repo")).resolves.toBe(PNG_URI);
  });
});

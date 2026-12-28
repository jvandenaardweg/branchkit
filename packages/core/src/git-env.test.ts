import { afterEach, expect, it, vi } from "vitest";

import { gitEnv } from "./git-env";

afterEach(() => vi.unstubAllEnvs());

it("leaves out what names a repository, and nothing else", () => {
  const base = { GIT_COMMON_DIR: "/c", GIT_DIR: "/d", GIT_INDEX_FILE: "/i", GIT_PREFIX: "sub/", GIT_WORK_TREE: "/w" };
  const kept = { GIT_CONFIG_COUNT: "0", GIT_SSH_COMMAND: "ssh -4", PATH: "/bin" };

  expect(gitEnv({ ...base, ...kept })).toEqual(kept);
  vi.stubEnv("GIT_DIR", "/d");
  vi.stubEnv("GIT_SSH_COMMAND", "ssh -4");
  expect(gitEnv()).toMatchObject({ GIT_SSH_COMMAND: "ssh -4", PATH: process.env.PATH });
  expect(gitEnv()).not.toHaveProperty("GIT_DIR");
  expect(process.env.GIT_DIR).toBe("/d");
});

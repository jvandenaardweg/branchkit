import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defaultNamingForBase } from "@branchkit/core/worktree-naming";
import { describe, expect, it } from "vitest";

import { envState } from "./interactive";

describe("envState", () => {
  const branch = "shop_dev_feature";
  const url = `postgres://localhost:5432/${branch}`;

  it.each([
    ["the same URL", url, "here"],
    ["quotes and a comment", `"${url}" # mine`, "here"],
    ["another way to write it", `postgresql://127.0.0.1/${branch}?schema=public`, "here"],
    ["the base", "postgres://localhost:5432/shop", "elsewhere"],
    ["another server", `postgres://localhost:6000/${branch}`, "elsewhere"],
    ["nothing", "", "unset"],
  ])("judges the env file by the database it leads to: %s", (_case, value, state) => {
    const dir = mkdtempSync(join(tmpdir(), "branchkit-env-state-"));
    try {
      writeFileSync(join(dir, ".env.local"), `DATABASE_URL=${value}\n`);
      const injection = { autoDetect: false, format: "dotenv", key: "DATABASE_URL", mode: "file", targetFile: ".env.local" } as const;
      expect(envState(injection, dir, branch, url, defaultNamingForBase("shop"))).toEqual({
        file: ".env.local",
        key: "DATABASE_URL",
        state,
      });
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});

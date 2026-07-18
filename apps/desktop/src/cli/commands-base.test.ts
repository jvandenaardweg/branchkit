import { describe, expect, it } from "vitest";

import { DEFAULT_DEPS, readStream } from "./commands-base";

describe("DEFAULT_DEPS", () => {
  it("git shells out to the real git binary and returns its stdout", async () => {
    // `git --version` reads no repo, network, or filesystem state — it just exercises
    // the default execFile-backed runner that tests otherwise stub out.
    expect(await DEFAULT_DEPS.git(["--version"])).toMatch(/git version/);
  });
});

describe("DEFAULT_DEPS process boundaries", () => {
  it("pgToolsAvailable probes the bundled root and confirm honors --yes without prompting", async () => {
    expect(typeof DEFAULT_DEPS.pgToolsAvailable()).toBe("boolean");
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

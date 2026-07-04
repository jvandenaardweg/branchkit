import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { injectConnection, setEnvKey, shadowKeyFor } from "./env-injection";

async function tmp(): Promise<string> {
  return mkdtemp(join(tmpdir(), "pgwt-inject-"));
}

describe("setEnvKey", () => {
  it("creates the file with the assignment when it does not exist", async () => {
    const dir = await tmp();
    const file = join(dir, ".env");
    setEnvKey(file, "DATABASE_URL", "postgres://x/db");
    expect(await readFile(file, "utf8")).toBe("DATABASE_URL=postgres://x/db\n");
  });

  it("replaces the key in place, preserving other lines", async () => {
    const dir = await tmp();
    const file = join(dir, ".env");
    await writeFile(file, "FOO=1\nDATABASE_URL=old\nBAR=2\n");
    setEnvKey(file, "DATABASE_URL", "postgres://x/new");
    expect(await readFile(file, "utf8")).toBe("FOO=1\nDATABASE_URL=postgres://x/new\nBAR=2\n");
  });

  it("appends the key when the file exists but lacks it", async () => {
    const dir = await tmp();
    const file = join(dir, ".env");
    await writeFile(file, "FOO=1\n");
    setEnvKey(file, "DATABASE_URL", "postgres://x/db");
    expect(await readFile(file, "utf8")).toBe("FOO=1\nDATABASE_URL=postgres://x/db\n");
  });

  it("preserves a CRLF ending on a non-final target line", async () => {
    const dir = await tmp();
    const file = join(dir, ".env");
    await writeFile(file, "DATABASE_URL=old\r\nBAR=2\r\n");
    setEnvKey(file, "DATABASE_URL", "postgres://x/new");
    expect(await readFile(file, "utf8")).toBe("DATABASE_URL=postgres://x/new\r\nBAR=2\r\n");
  });

  it("preserves a CRLF ending when the target key is the final line", async () => {
    const dir = await tmp();
    const file = join(dir, ".env");
    // Regression: the trailing \r\n was stripped before the split, so the last
    // line's CRLF was silently converted to a bare LF.
    await writeFile(file, "FOO=1\r\nDATABASE_URL=old\r\n");
    setEnvKey(file, "DATABASE_URL", "postgres://x/new");
    expect(await readFile(file, "utf8")).toBe("FOO=1\r\nDATABASE_URL=postgres://x/new\r\n");
  });
});

describe("shadowKeyFor", () => {
  it("prefixes the key", () => {
    expect(shadowKeyFor("DATABASE_URL")).toBe("SHADOW_DATABASE_URL");
  });
});

describe("injectConnection", () => {
  it("display mode returns the connection string without touching disk", () => {
    const outcome = injectConnection({ mode: "display" }, "/repo/wt", "postgres://x/db");
    expect(outcome).toEqual({ connectionString: "postgres://x/db" });
  });

  it("file mode writes the target file and reports it", async () => {
    const dir = await tmp();
    const outcome = injectConnection({ mode: "file", targetFile: ".env", key: "DATABASE_URL" }, dir, "postgres://x/db");
    expect(outcome.wroteFile).toBe(join(dir, ".env"));
    expect(await readFile(join(dir, ".env"), "utf8")).toContain("DATABASE_URL=postgres://x/db");
  });

  it("overwrites an existing value rather than skipping (repair path)", async () => {
    const dir = await tmp();
    // e.g. a copy-files convention propagated the root .env.local pointing at base
    await writeFile(join(dir, ".env.local"), "DATABASE_URL=postgres://x/base\n");
    injectConnection({ mode: "file", targetFile: ".env.local", key: "DATABASE_URL" }, dir, "postgres://x/branch");
    expect(await readFile(join(dir, ".env.local"), "utf8")).toBe("DATABASE_URL=postgres://x/branch\n");
  });

  it("writes the shadow key alongside when a shadow connection is provided", async () => {
    const dir = await tmp();
    const outcome = injectConnection(
      { mode: "file", targetFile: ".env.local", key: "DATABASE_URL" },
      dir,
      "postgres://x/db",
      "postgres://x/db_shadow"
    );
    expect(outcome.shadowConnectionString).toBe("postgres://x/db_shadow");
    const content = await readFile(join(dir, ".env.local"), "utf8");
    expect(content).toContain("DATABASE_URL=postgres://x/db");
    expect(content).toContain("SHADOW_DATABASE_URL=postgres://x/db_shadow");
  });

  it("allows a nested target inside the worktree", async () => {
    const dir = await tmp();
    await mkdir(join(dir, "config"));
    const outcome = injectConnection({ mode: "file", targetFile: "config/.env", key: "DATABASE_URL" }, dir, "postgres://x/db");
    expect(outcome.wroteFile).toBe(join(dir, "config", ".env"));
    expect(await readFile(join(dir, "config", ".env"), "utf8")).toContain("DATABASE_URL=postgres://x/db");
  });

  it("refuses a target that escapes the worktree", async () => {
    const dir = await tmp();
    expect(() => injectConnection({ mode: "file", targetFile: "../evil.env", key: "DATABASE_URL" }, dir, "postgres://x/db")).toThrow(
      /outside the worktree/
    );
    expect(() => injectConnection({ mode: "file", targetFile: "/etc/pgwt-evil.env", key: "DATABASE_URL" }, dir, "postgres://x/db")).toThrow(
      /outside the worktree/
    );
  });
});

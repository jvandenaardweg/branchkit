import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { clipboardTools, copyToClipboard, osc52 } from "./clipboard";
import { programsIn } from "./testing/on-path";

describe("clipboardTools", () => {
  it("uses the platform's own tool on macOS and Windows", () => {
    expect(clipboardTools("darwin", {}).map((tool) => tool.command)).toEqual(["pbcopy"]);
    expect(clipboardTools("win32", {}).map((tool) => tool.command)).toEqual(["clip"]);
  });

  it("picks Linux tools by the display server, and none without one (SSH)", () => {
    expect(clipboardTools("linux", { WAYLAND_DISPLAY: "wayland-0" }).map((tool) => tool.command)).toEqual(["wl-copy"]);
    expect(clipboardTools("linux", { DISPLAY: ":0" }).map((tool) => tool.command)).toEqual(["xclip", "xsel"]);
    expect(clipboardTools("linux", {})).toEqual([]);
  });
});

describe("copyToClipboard", () => {
  const dir = mkdtempSync(join(tmpdir(), "branchkit-clipboard-"));
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { force: true, recursive: true });
  });
  const none = (): never => expect.fail("nothing may go through the terminal");

  it("gives the text to the first tool that works, as it is", async () => {
    // xclip is there but finds no display; wl-copy isn't installed.
    vi.stubEnv("PATH", programsIn(dir, { xclip: "exit 1", xsel: `/bin/cat > "${dir}/$1$2"` }));
    const text = "postgres://me:p%20w@localhost/x?a=1&b='é'";

    expect(await copyToClipboard(text, none, "linux", { DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0" })).toBe("tool");
    expect(readFileSync(join(dir, "--clipboard--input"), "utf8")).toBe(text);
  });

  it("goes through the terminal when none of the tools works", async () => {
    vi.stubEnv("PATH", programsIn(dir, { xclip: "exit 1" }));
    const written: string[] = [];
    expect(await copyToClipboard("x", (sequence) => written.push(sequence), "linux", { DISPLAY: ":0" })).toBe("terminal");
    expect(written).toEqual([osc52("x")]);
  });

  it("does not end when a tool ends before it has read everything", async () => {
    vi.stubEnv("PATH", programsIn(dir, { xclip: "exec 0<&-; exit 1" }));
    const written: string[] = [];
    // More than a pipe holds.
    const text = "x".repeat(1_000_000);
    expect(await copyToClipboard(text, (sequence) => written.push(sequence), "linux", { DISPLAY: ":0" })).toBe("terminal");
    expect(written).toEqual([osc52(text)]);
  });

  it("falls back to OSC 52 through the terminal when no tool is available", async () => {
    const written: string[] = [];

    const how = await copyToClipboard("postgres://localhost/x", (sequence) => written.push(sequence), "linux", {});

    expect(how).toBe("terminal");
    expect(written).toEqual([osc52("postgres://localhost/x")]);
    expect(osc52("hi")).toBe("\u001B]52;c;aGk=\u0007");
  });
});

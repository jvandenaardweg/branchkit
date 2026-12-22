import { describe, expect, it } from "vitest";

import { clipboardTools, copyToClipboard, osc52 } from "./clipboard";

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
  it("falls back to OSC 52 through the terminal when no tool is available", async () => {
    const written: string[] = [];

    const how = await copyToClipboard("postgres://localhost/x", (sequence) => written.push(sequence), "linux", {});

    expect(how).toBe("terminal");
    expect(written).toEqual([osc52("postgres://localhost/x")]);
    expect(osc52("hi")).toBe("\u001B]52;c;aGk=\u0007");
  });
});

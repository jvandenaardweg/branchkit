import { describe, expect, it } from "vitest";

import { describeInstallState, isDirOnPath, parseShimCliPath, shimScript, shimTargetPath } from "./cli-install-model";

const BUNDLE = "/Applications/pg-worktrees.app/Contents/Resources/cli/pg-worktrees.cjs";

describe("shimScript", () => {
  it("bakes the bundle path, checks for node, and execs with all args", () => {
    const script = shimScript(BUNDLE);
    expect(script.startsWith("#!/bin/sh\n")).toBe(true);
    expect(script).toContain(`CLI_JS="${BUNDLE}"`);
    expect(script).toContain("command -v node");
    expect(script).toContain('exec node "$CLI_JS" "$@"');
  });

  it("round-trips through parseShimCliPath", () => {
    expect(parseShimCliPath(shimScript(BUNDLE))).toBe(BUNDLE);
    expect(parseShimCliPath("#!/bin/sh\necho hi\n")).toBeNull();
  });
});

describe("shimTargetPath / isDirOnPath", () => {
  it("targets ~/.local/bin and detects PATH membership", () => {
    expect(shimTargetPath("/Users/u")).toBe("/Users/u/.local/bin/pg-worktrees");
    expect(isDirOnPath("/Users/u/.local/bin", "/usr/bin:/Users/u/.local/bin")).toBe(true);
    expect(isDirOnPath("/Users/u/.local/bin", "/usr/bin")).toBe(false);
    expect(isDirOnPath("/Users/u/.local/bin", undefined)).toBe(false);
  });
});

describe("describeInstallState", () => {
  it("maps every combination", () => {
    expect(describeInstallState({ bundledCliPath: null, shimContent: null })).toBe("unavailable");
    expect(describeInstallState({ bundledCliPath: null, shimContent: shimScript(BUNDLE) })).toBe("unavailable");
    expect(describeInstallState({ bundledCliPath: BUNDLE, shimContent: null })).toBe("not-installed");
    expect(describeInstallState({ bundledCliPath: BUNDLE, shimContent: shimScript(BUNDLE) })).toBe("installed");
    // Shim baked for an old app location.
    expect(describeInstallState({ bundledCliPath: BUNDLE, shimContent: shimScript("/old/location.cjs") })).toBe("stale");
    // Foreign file squatting on the target.
    expect(describeInstallState({ bundledCliPath: BUNDLE, shimContent: "#!/bin/sh\nsomething else\n" })).toBe("stale");
  });
});

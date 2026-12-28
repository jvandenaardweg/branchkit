import { describe, expect, it } from "vitest";

import { updatePresentation } from "./update-presentation";

describe("updatePresentation", () => {
  it("hides for no status and the quiet states", () => {
    expect(updatePresentation(null).visible).toBe(false);
    expect(updatePresentation({ state: "checking" }).visible).toBe(false);
    expect(updatePresentation({ state: "not-available" }).visible).toBe(false);
  });

  it("hides an unrecognized state (forward-compat: never crash on a status from a newer main)", () => {
    expect(updatePresentation({ state: "brand-new-state" } as never).visible).toBe(false);
  });

  it("maps an available update to a download action with both surface labels", () => {
    const p = updatePresentation({ state: "available", version: "1.2.3", releaseNotes: "notes" });

    expect(p).toMatchObject({
      visible: true,
      tone: "info",
      headline: "Version 1.2.3 is available",
      menuLabel: "Update available: v1.2.3",
      action: "download",
      buttonLabel: "Update",
      releaseNotes: "notes",
      version: "1.2.3",
    });
  });

  it("maps a downloading update to a percent-only hint", () => {
    const p = updatePresentation({ state: "downloading", percent: 42 });

    expect(p).toMatchObject({
      visible: true,
      action: null,
      percent: 42,
      headline: "Downloading update… 42%",
      menuLabel: "Downloading update… 42%",
    });
  });

  it("maps a downloaded update to the install action (the tray's only clickable row)", () => {
    const p = updatePresentation({ state: "downloaded", version: "2.0.0", releaseNotes: null });

    expect(p).toMatchObject({
      visible: true,
      tone: "success",
      headline: "Version 2.0.0 is ready to install",
      menuLabel: "Restart to update to v2.0.0",
      action: "install",
      buttonLabel: "Restart to update",
    });
  });

  it("maps an error to a danger retry state", () => {
    const p = updatePresentation({ state: "error", message: "boom" });

    expect(p).toMatchObject({ visible: true, tone: "danger", headline: "Update failed", menuLabel: "Update failed", action: "retry" });
  });
});

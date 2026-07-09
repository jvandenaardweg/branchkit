import { describe, expect, it } from "vitest";

import { appUrlPolicy, isAppRendererUrl, rendererDevUrl } from "./app-url-policy";

const PACKAGED = {
  packagedIndexPath: "/Applications/pg-worktrees.app/Contents/Resources/app.asar/out/renderer/index.html",
  rendererDevUrl: undefined,
};
const DEV = { packagedIndexPath: PACKAGED.packagedIndexPath, rendererDevUrl: "http://localhost:5173/" };

describe("isAppRendererUrl (packaged)", () => {
  it("accepts the app's own index.html file URL", () => {
    expect(isAppRendererUrl("file:///Applications/pg-worktrees.app/Contents/Resources/app.asar/out/renderer/index.html", PACKAGED)).toBe(
      true
    );
  });

  it("accepts the entry URL with a hash or query", () => {
    expect(
      isAppRendererUrl("file:///Applications/pg-worktrees.app/Contents/Resources/app.asar/out/renderer/index.html#x?y=1", PACKAGED)
    ).toBe(true);
  });

  it("rejects a different file on disk, even another index.html", () => {
    expect(isAppRendererUrl("file:///tmp/evil/index.html", PACKAGED)).toBe(false);
  });

  it("rejects http(s) URLs when not in dev", () => {
    expect(isAppRendererUrl("http://localhost:5173/", PACKAGED)).toBe(false);
    expect(isAppRendererUrl("https://example.com/", PACKAGED)).toBe(false);
  });
});

describe("isAppRendererUrl (dev)", () => {
  it("accepts any path on the dev-server origin (reload, deep links)", () => {
    expect(isAppRendererUrl("http://localhost:5173/", DEV)).toBe(true);
    expect(isAppRendererUrl("http://localhost:5173/index.html?t=1#x", DEV)).toBe(true);
  });

  it("rejects other origins, including a different port", () => {
    expect(isAppRendererUrl("http://localhost:5174/", DEV)).toBe(false);
    expect(isAppRendererUrl("https://example.com/", DEV)).toBe(false);
  });

  it("rejects file URLs while the dev server is the entry", () => {
    expect(isAppRendererUrl(`file://${DEV.packagedIndexPath}`, DEV)).toBe(false);
  });
});

describe("isAppRendererUrl (hostile input)", () => {
  it("rejects malformed and empty URLs", () => {
    expect(isAppRendererUrl("not a url", PACKAGED)).toBe(false);
    expect(isAppRendererUrl("", PACKAGED)).toBe(false);
  });

  it("rejects other schemes outright", () => {
    expect(isAppRendererUrl("devtools://devtools/bundled/devtools_app.html", PACKAGED)).toBe(false);
    expect(isAppRendererUrl("chrome-extension://abc/index.html", PACKAGED)).toBe(false);
    expect(isAppRendererUrl("about:blank", PACKAGED)).toBe(false);
  });
});

describe("appUrlPolicy", () => {
  it("resolves this bundle's packaged renderer entry and carries the module's dev URL", () => {
    const policy = appUrlPolicy();
    expect(policy.packagedIndexPath).toMatch(/renderer[/\\]index\.html$/);
    expect(policy.rendererDevUrl).toBe(rendererDevUrl);
  });
});

/**
 * The single definition of "the app's own renderer URL", shared by the navigation
 * lock (`will-navigate`) and IPC sender validation so both trust exactly the same
 * surface: the electron-vite dev server in dev, the packaged index.html otherwise.
 * Pure (no Electron imports) so the predicate is unit-testable.
 */
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** Set by electron-vite in `dev`; absent in packaged/preview builds. */
export const rendererDevUrl = process.env.ELECTRON_RENDERER_URL;

export interface AppUrlPolicy {
  /** Absolute fs path to the packaged renderer entry (out/renderer/index.html). */
  packagedIndexPath: string;
  /** Dev-server URL when running under electron-vite dev. */
  rendererDevUrl: string | undefined;
}

/** True when `url` is the app's own renderer entry. Malformed URLs are untrusted. */
export function isAppRendererUrl(url: string, policy: AppUrlPolicy): boolean {
  try {
    const parsed = new URL(url);

    if (policy.rendererDevUrl) {
      return parsed.origin === new URL(policy.rendererDevUrl).origin;
    }

    return parsed.protocol === "file:" && parsed.pathname === pathToFileURL(policy.packagedIndexPath).pathname;
  } catch {
    return false;
  }
}

/** The live policy for this process (dev env + this bundle's renderer path). */
export function appUrlPolicy(): AppUrlPolicy {
  return {
    packagedIndexPath: join(import.meta.dirname, "../renderer/index.html"),
    rendererDevUrl,
  };
}

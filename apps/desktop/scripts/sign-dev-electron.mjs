/**
 * Signs the dev Electron binary so native notifications work in dev runs.
 *
 * macOS refuses UNUserNotificationCenter notifications from the ad-hoc "linker-signed"
 * Electron that ships on npm (`UNErrorDomain error 1` on `.show()`), so notifications
 * from `pnpm dev` silently never appear — `Notification.isSupported()` still reports
 * true. Re-signing node_modules/electron/dist/Electron.app with any real identity from
 * the local keychain fixes delivery; packaged builds were never affected because
 * electron-builder signs them.
 *
 * Safe by construction: codesign replaces each file (new inode) instead of rewriting it
 * in place, so an already-running dev instance and pnpm's hardlinked store copies keep
 * their old files. Never blocks `dev`: exits 0 off macOS, when electron isn't
 * installed/extracted, when the binary is already signed with a real identity (the
 * common case — electron only reverts to ad-hoc after a reinstall), when the keychain
 * has no signing identity, and even when signing itself fails.
 *
 *   node scripts/sign-dev-electron.mjs   (runs automatically as part of `pnpm dev`)
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const appPath = join(dirname(fileURLToPath(import.meta.url)), "..", "node_modules", "electron", "dist", "Electron.app");

if (process.platform !== "darwin" || !existsSync(appPath)) {
  process.exit(0);
}

// codesign -dv reports on stderr; a real (non-ad-hoc) signature has a team id set.
const current = spawnSync("codesign", ["-dv", appPath], { encoding: "utf8" });

if (/^TeamIdentifier=(?!not set)/m.test(current.stderr ?? "")) {
  process.exit(0);
}

const identities = spawnSync("security", ["find-identity", "-v", "-p", "codesigning"], { encoding: "utf8" }).stdout ?? "";
const identity = identities.match(/"((?:Apple Development|Developer ID Application)[^"]*)"/)?.[1];

if (!identity) {
  console.warn("[sign-dev-electron] no codesigning identity in the keychain — notifications won't appear in dev runs");
  process.exit(0);
}

console.log(`[sign-dev-electron] signing dev Electron with "${identity}" so notifications appear in dev runs…`);
const signed = spawnSync("codesign", ["--force", "--deep", "--sign", identity, appPath], { stdio: ["ignore", "ignore", "inherit"] });

if (signed.status !== 0) {
  console.warn("[sign-dev-electron] signing failed — continuing, but notifications won't appear in dev runs");
}

process.exit(0);

/**
 * Opt-in userData redirect: when `BRANCHKIT_USER_DATA` is set, the whole
 * per-install state — electron-store config, cli-projects.json, session data,
 * and the single-instance lock — moves to that directory, so an alternate
 * instance (demo environment, e2e run) can never read or pollute the real
 * install's projects. Must be imported before any module that resolves a
 * userData-relative path; no-op when unset.
 */
import { app } from "electron";

const override = process.env.BRANCHKIT_USER_DATA;

if (override) {
  app.setPath("userData", override);
  // sessionData defaults to userData but is resolved independently, so redirect
  // it explicitly — otherwise Chromium state would still land in the real dir.
  app.setPath("sessionData", override);
}

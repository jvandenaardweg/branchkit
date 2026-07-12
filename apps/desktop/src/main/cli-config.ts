/**
 * Export of the NON-SECRET per-project settings to `<userData>/cli-projects.json`,
 * read by the bundled CLI so hook-triggered runs derive the exact same database
 * names and policies as the app. The connection secret is deliberately absent —
 * the CLI resolves it from --url / DATABASE_URL / the repo's .env, never from here.
 *
 * SECURITY-SENSITIVE FILE: a project's `injection.command` is executed via `sh -c`
 * on the next provisioning/hook run (see core's env-injection runInjectionCommand).
 * Write access to this file (or to $BRANCHKIT_CONFIG) is therefore a code-execution
 * boundary — same trust level as a repo's git hooks. Only the app writes it, under
 * <userData>, which the OS scopes to the user.
 *
 * Rewritten on every app startup and project mutation, so staleness is bounded by
 * "the app ran since you changed settings".
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { app } from "electron";

import type { InjectionSettings, MigrationSettings, NamingSettings, ProjectSummary, ProvisioningSettings } from "../shared/domain";
import { getConfigStore } from "./store";

export interface CliProjectEntry {
  injection: InjectionSettings;
  migration: MigrationSettings;
  naming: NamingSettings;
  provisioning: ProvisioningSettings;
  repoDir: string;
}

export interface CliProjectsFile {
  projects: CliProjectEntry[];
  version: 1;
}

export const CLI_PROJECTS_FILENAME = "cli-projects.json";

/** Pure projection of project summaries to the CLI file shape (no secrets by construction). */
export function buildCliProjectsFile(projects: ProjectSummary[]): CliProjectsFile {
  return {
    version: 1,
    projects: projects.map((p) => ({
      repoDir: p.repoDir,
      naming: p.naming,
      injection: p.injection,
      migration: p.migration,
      provisioning: p.provisioning,
    })),
  };
}

/** Rewrite `<userData>/cli-projects.json` from the current project list. Never throws. */
export function syncCliProjectsFile(): void {
  try {
    const file = buildCliProjectsFile(getConfigStore().list());
    writeFileSync(join(app.getPath("userData"), CLI_PROJECTS_FILENAME), `${JSON.stringify(file, null, 2)}\n`);
  } catch (error) {
    // A failed export must never break a project mutation; the CLI falls back to
    // derived defaults when the file is missing or stale.
    console.error("failed to write cli-projects.json:", error);
  }
}

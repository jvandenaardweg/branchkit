/**
 * Shape of `<userData>/cli-projects.json` — the app's export of NON-SECRET per-project
 * settings, read by the standalone CLI so hook-triggered runs derive the exact same
 * database names and policies as the app. The connection secret is deliberately absent —
 * the CLI resolves it from --url / DATABASE_URL / the repo's .env, never from here.
 *
 * The writer lives in the app (`apps/desktop/src/main/cli-config.ts`) because the file
 * sits under Electron's userData dir; see its header for why the file is a
 * security-sensitive code-execution boundary.
 */
import type { InjectionSettings } from "@branchkit/core/injection-settings";
import type { MigrationSettings, ProvisioningSettings } from "@branchkit/core/project-schema";
import type { NamingConfig } from "@branchkit/core/worktree-naming";

export interface CliProjectEntry {
  injection: InjectionSettings;
  migration: MigrationSettings;
  naming: NamingConfig;
  provisioning: ProvisioningSettings;
  repoDir: string;
}

export interface CliProjectsFile {
  projects: CliProjectEntry[];
  version: 1;
}

export const CLI_PROJECTS_FILENAME = "cli-projects.json";

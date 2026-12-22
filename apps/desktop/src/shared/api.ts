/**
 * The typed bridge the preload script exposes as `window.api`, plus the IPC
 * channel names shared by main + preload. One source of truth for both sides.
 */
import type {
  ActionEvent,
  ActionRequest,
  ActionResult,
  DataDiff,
  DataDiffProgress,
  DataDiffRowPage,
  DataDiffTableRef,
  InjectionPreview,
  MigrationDiff,
  RowDiffBucket,
  ProjectInput,
  ProjectSummary,
  PurgePreviewEntry,
  RepoDirPick,
  StaleWorktree,
  TestConnectionResult,
  TopologyGraph,
} from "./domain";

export const IPC = {
  projectsList: "projects:list",
  projectsAdd: "projects:add",
  projectsUpdate: "projects:update",
  projectsRemove: "projects:remove",
  /** Renderer -> main: the managed DBs a purgeProject action would drop (delete-project dialog). */
  projectsPurgePreview: "projects:purgePreview",
  projectsTestConnection: "projects:testConnection",
  /** Renderer -> main: dry-run auto-detect against the primary worktree (edit-form hint). */
  projectsPreviewInjection: "projects:previewInjection",
  /** Renderer -> main: the project the user is now viewing (drives the tray + single poll). */
  projectsSetActive: "projects:setActive",
  /** Renderer -> main: the persisted active project id, for restoring it on launch. */
  projectsGetLastActive: "projects:getLastActive",
  /** Renderer -> main: a project's GitHub avatar as a data URI (null → no GitHub remote). */
  projectsAvatar: "projects:avatar",
  /** Renderer -> main: a project's decrypted base connection string (for the edit form). */
  projectsConnectionString: "projects:connectionString",
  /** Renderer -> main: a project's origin remote as a browsable https URL (null → no origin). */
  projectsRemoteUrl: "projects:remoteUrl",
  topologyGet: "topology:get",
  /** Renderer -> main: force an immediate re-poll of the active project. */
  topologyRefresh: "topology:refresh",
  /** main -> renderer broadcast: a fresh topology for a project (push model). */
  topologyUpdate: "topology:update",
  /** main -> renderer broadcast: the active project changed (e.g. via the tray switcher). */
  activeProjectChanged: "active-project:changed",
  actionRun: "action:run",
  actionCancel: "action:cancel",
  /** Renderer -> main: begin receiving events for a runId. Reply channel is `action:event:<runId>`. */
  actionEventChannel: (runId: string) => `action:event:${runId}`,
  revealPath: "reveal:path",
  /** Renderer -> main: copy text via Electron's clipboard (navigator.clipboard is denied in the sandbox). */
  clipboardWriteText: "clipboard:writeText",
  gitPrune: "git:prune",
  /** Renderer -> main: the worktrees a prune would remove (stale-prune confirm dialog). */
  gitStaleWorktrees: "git:staleWorktrees",
  /** Renderer -> main: pin/unpin a worktree database (destructive ops refuse pinned DBs). */
  dbSetProtected: "db:setProtected",
  /** Renderer -> main: one backup's advisory "behind main" migration list (restore dialog). */
  backupsBehindMain: "backups:behindMain",
  /** Renderer -> main: one worktree's full schema diff (classified migration SQL), for the diff screen. */
  migrationsDiff: "migrations:diff",
  /** Renderer -> main: one worktree's data diff vs the current base (cached in main). */
  dataDiff: "data:diff",
  /** Renderer -> main: one drill-down page of differing rows for a table in the cached diff. */
  dataDiffRows: "data:diffRows",
  /** Renderer -> main: abort a running data-diff compute by runId. */
  dataDiffCancel: "data:diffCancel",
  /** main -> renderer: progress events for a data-diff compute. */
  dataDiffEventChannel: (runId: string) => `data:diff:event:${runId}`,
  /** Renderer -> main: native folder picker + git/prisma inspection (first-run setup). */
  setupPickRepoDir: "setup:pickRepoDir",
  /** Renderer -> main: plain native folder picker for the settings path fields (no inspection). */
  dialogPickDirectory: "dialog:pickDirectory",
  updateCheck: "update:check",
  /** Renderer -> main: begin downloading the available update. */
  updateDownload: "update:download",
  /** Renderer -> main: quit + install a downloaded update now (refused while a DB action runs). */
  updateInstall: "update:install",
  /** Renderer -> main: the last broadcast UpdateStatus (replay for a window opened after a check). */
  updateGetState: "update:getState",
  /** Renderer -> main: read the automatic-updates setting. */
  updateGetAuto: "update:getAutoUpdate",
  /** Renderer -> main: write the automatic-updates setting; returns the applied value. */
  updateSetAuto: "update:setAutoUpdate",
  /** main -> renderer broadcast for updater status. */
  updateStatus: "update:status",
  /** Renderer -> main: read the app-wide topology refresh interval (ms). */
  settingsGetRefreshInterval: "settings:getRefreshInterval",
  /** Renderer -> main: write the refresh interval; returns the applied (normalized) value. */
  settingsSetRefreshInterval: "settings:setRefreshInterval",
  loginItemGet: "login-item:get",
  loginItemSet: "login-item:set",
  cliStatus: "cli:status",
  cliInstall: "cli:install",
  cliUninstall: "cli:uninstall",
  integrationsStatus: "integrations:status",
  integrationsPreview: "integrations:preview",
  integrationsApply: "integrations:apply",
  integrationsRemove: "integrations:remove",
} as const;

/**
 * Handler signature per invoke channel — the WIRE shape, hand-written because
 * {@link Api} reshapes across the boundary (e.g. `runAction(projectId, request,
 * onEvent)` becomes the `action:run` invoke `{projectId, runId, request}` plus a
 * dynamic `action:event:<runId>` send channel). main's `handle()` is generic over
 * this map, and preload's `invoke()` calls through it, so a drifting handler or
 * caller is a compile error on BOTH sides. Broadcast channels (`topology:update`,
 * `active-project:changed`, `update:status`) and the dynamic per-run event
 * channels are `webContents.send`-only and deliberately not part of this map.
 * Results may be returned sync or async; the contract records the resolved value.
 */
export interface IpcInvokeContract {
  "projects:list": () => ProjectSummary[];
  "projects:add": (input: ProjectInput) => ProjectSummary;
  "projects:update": (id: string, input: ProjectInput) => ProjectSummary;
  "projects:remove": (id: string) => void;
  "projects:purgePreview": (projectId: string) => PurgePreviewEntry[];
  "projects:testConnection": (connectionString: string) => TestConnectionResult;
  "projects:previewInjection": (projectId: string) => InjectionPreview;
  "projects:setActive": (id: string | null) => void;
  "projects:getLastActive": () => string | null;
  "projects:avatar": (projectId: string) => string | null;
  "projects:connectionString": (projectId: string) => string;
  "projects:remoteUrl": (projectId: string) => string | null;
  "topology:get": (projectId: string) => TopologyGraph;
  "topology:refresh": () => void;
  /** Resolves, never rejects — failures ride the result's `code`/`error` (see action-service). */
  "action:run": (payload: { projectId: string; runId: string; request: ActionRequest }) => ActionResult;
  "backups:behindMain": (projectId: string, dbName: string) => string[] | null;
  "migrations:diff": (projectId: string, worktreePath: string) => MigrationDiff;
  /** Resolves null when the run was cancelled (routine: view closed / action invalidated it). */
  "data:diff": (payload: { projectId: string; refresh?: boolean; runId: string; worktreePath: string }) => DataDiffPayload | null;
  "data:diffRows": (payload: {
    bucket: RowDiffBucket;
    limit: number;
    offset: number;
    projectId: string;
    ref: DataDiffTableRef;
    worktreePath: string;
  }) => DataDiffRowPage;
  "setup:pickRepoDir": () => RepoDirPick | null;
  "dialog:pickDirectory": (options?: PickDirectoryOptions) => string | null;
  "clipboard:writeText": (text: string) => boolean;
  "reveal:path": (path: string) => void;
  "git:prune": (projectId: string) => string[];
  "git:staleWorktrees": (projectId: string) => StaleWorktree[];
  "db:setProtected": (projectId: string, dbName: string, value: boolean) => void;
  "settings:getRefreshInterval": () => number;
  "settings:setRefreshInterval": (ms: number) => number;
  "login-item:get": () => LoginItemState;
  "login-item:set": (openAtLogin: boolean) => LoginItemState;
  "cli:status": () => CliInstallStatus;
  "cli:install": () => CliInstallStatus;
  "cli:uninstall": () => CliInstallStatus;
  "integrations:status": (projectId: string) => IntegrationsStatus;
  "integrations:preview": (projectId: string, tool: IntegrationTool) => IntegrationPreview;
  "integrations:apply": (projectId: string, tool: IntegrationTool) => IntegrationsStatus;
  "integrations:remove": (projectId: string, tool: IntegrationTool) => IntegrationsStatus;
  "update:check": () => void;
  "update:download": () => void;
  "update:install": () => { ok: boolean; reason?: "busy" };
  "update:getState": () => UpdateStatus | null;
  "update:getAutoUpdate": () => boolean;
  "update:setAutoUpdate": (enabled: boolean) => boolean;
}
export type IpcInvokeChannel = keyof IpcInvokeContract;

/** Fire-and-forget (`ipcMain.on`) channels. */
export interface IpcSendContract {
  "action:cancel": (runId: string) => void;
  "data:diffCancel": (runId: string) => void;
}
export type IpcSendChannel = keyof IpcSendContract;

type Expect<T extends true> = T;
/** Compile-time drift check: every contract key must be a real IPC channel constant. */
export type AssertContractKeysAreIpcChannels = Expect<
  IpcInvokeChannel | IpcSendChannel extends Extract<(typeof IPC)[keyof typeof IPC], string> ? true : false
>;

/** Selectable foreground poll cadences for the topology refresh (Settings → General). */
export const REFRESH_INTERVAL_OPTIONS_MS = [5000, 8000, 15_000, 30_000, 60_000] as const;
export type RefreshIntervalMs = (typeof REFRESH_INTERVAL_OPTIONS_MS)[number];
export const DEFAULT_REFRESH_INTERVAL_MS: RefreshIntervalMs = 8000;

/** Coerce a persisted/IPC value onto an allowed option; anything else falls back to the default. */
export function normalizeRefreshIntervalMs(value: unknown): RefreshIntervalMs {
  return REFRESH_INTERVAL_OPTIONS_MS.includes(value as RefreshIntervalMs) ? (value as RefreshIntervalMs) : DEFAULT_REFRESH_INTERVAL_MS;
}

/** Payload pushed on `topology:update` — the graph plus the project it belongs to. */
export interface TopologyUpdate {
  /** Epoch ms of the successful build (freshness footer / staleness gate). */
  builtAt: number;
  graph: TopologyGraph;
  projectId: string;
}

export type UpdateStatus =
  | { state: "checking" }
  | { state: "available"; version: string; releaseNotes: string | null }
  | { state: "not-available" }
  | { state: "downloading"; percent: number }
  | { state: "downloaded"; version: string; releaseNotes: string | null }
  | { state: "error"; message: string };

/** Install state of the `branchkit-desktop` PATH shim (the disk is the source of truth). */
export interface CliInstallStatus {
  /** Present when an install attempt failed; human-readable with a manual fallback. */
  error?: string;
  installed: boolean;
  /** Whether the shim's directory is on the interactive PATH (hooks don't need it — they embed the absolute path). */
  onPath: boolean;
  /**
   * "unavailable": no CLI bundle on disk (dev build without `pnpm build:cli`).
   * "stale": a file exists at the target but points at a different/missing bundle
   * (or is foreign) — reinstalling overwrites it.
   */
  state: "installed" | "not-installed" | "stale" | "unavailable";
  /** Absolute shim path (~/.local/bin/branchkit-desktop). */
  target: string;
}

// ---------------------------------------------------------------------------
// Integrations (hook config for Claude Code / Cursor / Codex, written into the managed repo)
// ---------------------------------------------------------------------------

// Owned by @branchkit/node/integration-templates (the templates + merge logic live
// there, shared with the CLI); type-only re-export keeps this renderer-safe.
export type { IntegrationTool } from "@branchkit/node/integration-templates";
import type { IntegrationTool } from "@branchkit/node/integration-templates";

/**
 * "configured": our current hook commands are present. "stale": a branchkit
 * command exists but points at a different shim path (or is partial) — writing
 * repairs it in place. "manual": the file can't be merged safely (unparseable,
 * or Cursor's script-path form) — the UI shows guidance instead of a Write button.
 */
export type IntegrationState = "configured" | "manual" | "not-configured" | "stale";

export interface IntegrationStatus {
  description: string;
  /** The repo already has this tool's config dir (`.claude`/`.codex`/`.cursor`) — the wizard badges it and offers it first. */
  detected: boolean;
  docsUrl: string;
  label: string;
  /** Config file relative to the repo root (display only; main derives real paths itself). */
  relativePath: string;
  state: IntegrationState;
  tool: IntegrationTool;
}

export interface IntegrationsStatus {
  /** Shim install state — cards gate their Write button on it. */
  cli: CliInstallStatus;
  tools: IntegrationStatus[];
}

/** What `integrations:apply` WOULD write (informational — apply re-merges at write time). */
export interface IntegrationPreview {
  after: string;
  /** False when the file already contains exactly this content. */
  changed: boolean;
  exists: boolean;
  relativePath: string;
}

/** The OS is the source of truth for launch-at-login — nothing is persisted in config. */
export interface LoginItemState {
  /**
   * Why the state is "unsupported" (drives the settings copy): "dev" = unpackaged
   * build, "os" = the OS read/write failed, "platform" = no launch-at-login API on
   * this OS (Linux). Absent for supported states.
   */
  reason?: "dev" | "os" | "platform";
  /**
   * "unsupported": see `reason` — consumers should disable the control rather than
   * hide it.
   * "pending-approval": macOS 13+ registered but awaiting the user's approval in System
   * Settings; effectively enabled, so consumers render it as checked.
   */
  status: "unsupported" | "off" | "pending-approval" | "on";
}

/** Options for the plain folder picker (see {@link Api.pickDirectory}). */
export interface PickDirectoryOptions {
  /** Directory the dialog opens at. */
  defaultPath?: string;
  /** When set, the picked path is returned relative to this directory (path math lives in main — the sandboxed renderer has no node:path). */
  relativeTo?: string;
}

/** Transport shape of a data-diff reply — the summary plus cache freshness. */
export interface DataDiffPayload {
  /** Epoch ms of the computation ("computed Xm ago" + Refresh). */
  computedAtMs: number;
  /** True when served from main's cache without recomputing. */
  fromCache: boolean;
  summary: DataDiff;
}

/** Live handle for a running data-diff compute. */
export interface DataDiffHandle {
  /** Abort the compute (a cache hit resolves before this can matter). */
  cancel(): void;
  /** Resolves null when the run was cancelled (this waiter left, or an action invalidated it). */
  done: Promise<DataDiffPayload | null>;
}

/** Live handle for a running action — exposes the runId + cancel synchronously. */
export interface ActionHandle {
  /** Request cancellation (aborts the in-process op / kills spawned tools). */
  cancel(): void;
  /** Resolves with the outcome (code 0 = success; `error` carries the failure message). */
  done: Promise<ActionResult>;
  runId: string;
}

export interface Api {
  /**
   * Migrations on the main checkout missing from a backup (restore dialog hint);
   * null = unknown. Fetched on demand — deliberately not part of the polled graph,
   * which would cost one connection per backup per tick.
   */
  backupBehindMain(projectId: string, dbName: string): Promise<string[] | null>;
  /**
   * Cancel a running action by runId — works for runs this window did NOT start
   * (setup handoff, tray-initiated), unlike ActionHandle.cancel. The runId comes
   * from the pushed graph's `snapshotState`.
   */
  cancelAction(runId: string): void;
  cli: {
    /** Write (or repair) the ~/.local/bin/branchkit-desktop shim; returns the fresh status. */
    install(): Promise<CliInstallStatus>;
    status(): Promise<CliInstallStatus>;
    /** Remove the ~/.local/bin/branchkit-desktop shim (a foreign file is left in place); returns the fresh status. */
    uninstall(): Promise<CliInstallStatus>;
  };
  /**
   * Copy text to the system clipboard (via main — the sandboxed renderer can't).
   * Resolves true only when the clipboard actually holds the text after the write.
   */
  copyText(text: string): Promise<boolean>;
  /**
   * One worktree's data diff vs the CURRENT base — which tables differ, by how
   * many rows, and what a promote would discard. Computed on demand and cached
   * in main (deliberately not part of the polled graph: it scans both databases);
   * `refresh` recomputes, `onProgress` streams per-table progress.
   */
  dataDiff(
    projectId: string,
    worktreePath: string,
    opts?: { onProgress?: (progress: DataDiffProgress) => void; refresh?: boolean }
  ): DataDiffHandle;
  /**
   * One drill-down page of differing rows for a table in the cached data diff.
   * Requires a live cache entry (main errors with "expired" after invalidation).
   */
  dataDiffRows(
    projectId: string,
    worktreePath: string,
    ref: DataDiffTableRef,
    bucket: RowDiffBucket,
    offset: number,
    limit: number
  ): Promise<DataDiffRowPage>;
  integrations: {
    /** Merge our hooks into the tool's config file in the project's repo; returns fresh statuses. */
    apply(projectId: string, tool: IntegrationTool): Promise<IntegrationsStatus>;
    preview(projectId: string, tool: IntegrationTool): Promise<IntegrationPreview>;
    /** Strip our hooks from the tool's config file (reverse of apply); returns fresh statuses. */
    remove(projectId: string, tool: IntegrationTool): Promise<IntegrationsStatus>;
    status(projectId: string): Promise<IntegrationsStatus>;
  };
  loginItem: {
    get(): Promise<LoginItemState>;
    /** Returns the freshly re-read OS state so the caller always reflects OS truth. */
    set(openAtLogin: boolean): Promise<LoginItemState>;
  };
  /**
   * One worktree's full schema diff — its ahead/pending/behind migrations' SQL,
   * classified by severity. Computed on demand (and re-run by the screen's Refresh),
   * deliberately not part of the polled graph, which carries only the cheap counts.
   */
  migrationDiff(projectId: string, worktreePath: string): Promise<MigrationDiff>;
  /**
   * Open a plain native folder picker (settings path fields — no repo inspection);
   * null when cancelled. With `relativeTo`, the result comes back relative to that dir.
   */
  pickDirectory(options?: PickDirectoryOptions): Promise<string | null>;
  /** Open a native folder picker and inspect the chosen repo dir; null when cancelled. */
  pickRepoDir(): Promise<RepoDirPick | null>;
  /** The main process's `process.platform` ("darwin", "linux", …) — for platform-specific chrome. */
  platform: string;
  projects: {
    list(): Promise<ProjectSummary[]>;
    add(input: ProjectInput): Promise<ProjectSummary>;
    update(id: string, input: ProjectInput): Promise<ProjectSummary>;
    remove(id: string): Promise<void>;
    /**
     * The exact managed databases a `purgeProject` action would drop right now.
     * Advisory (the action re-enumerates at execution time) — for the delete dialog.
     */
    purgePreview(id: string): Promise<PurgePreviewEntry[]>;
    testConnection(connectionString: string): Promise<TestConnectionResult>;
    /**
     * Dry-run of file-mode auto-detect against the project's primary worktree, for
     * the edit form's live "we'd write X" hint. Advisory (see {@link InjectionPreview}).
     */
    previewInjection(id: string): Promise<InjectionPreview>;
    /** Tell main which project the user is viewing; repoints the tray + poll. */
    setActive(id: string | null): Promise<void>;
    /** The persisted active project id (restored across launches); null when none. */
    getLastActive(): Promise<string | null>;
    /**
     * The project's GitHub org/user avatar as a `data:` URI (the renderer's CSP forbids
     * remote images), or null when the repo has no GitHub remote. Fetched + cached in main.
     */
    avatar(projectId: string): Promise<string | null>;
    /** The decrypted base connection string, so the edit form can show + edit it (""  when unset). */
    connectionString(id: string): Promise<string>;
    /** The project repo's origin remote as a browsable https URL, or null when there's no origin. */
    remoteUrl(id: string): Promise<string | null>;
    /** Subscribe to active-project changes pushed by main (e.g. the tray switcher). */
    onActiveChanged(listener: (id: string | null) => void): () => void;
  };
  prune(projectId: string): Promise<string[]>;
  reveal(path: string): Promise<void>;
  /**
   * Start an action. `onEvent` receives streamed progress. Returns a handle with
   * the runId + a cancel() function immediately, and a `done` promise that
   * resolves with the outcome when the action finishes.
   */
  runAction(projectId: string, request: ActionRequest, onEvent: (event: ActionEvent) => void): ActionHandle;
  /** Pin (or unpin) a worktree database; a fresh topology is pushed afterwards. */
  setDbProtected(projectId: string, dbName: string, value: boolean): Promise<void>;
  settings: {
    /** The app-wide topology refresh interval in ms (the foreground poll cadence). */
    getRefreshInterval(): Promise<number>;
    /** Persist the refresh interval and re-arm the poll; returns the applied (normalized) value. */
    setRefreshInterval(ms: number): Promise<number>;
  };
  /** The worktrees a `prune` would remove right now — the stale-prune dialog's preview. */
  staleWorktrees(projectId: string): Promise<StaleWorktree[]>;
  topology: {
    get(projectId: string): Promise<TopologyGraph>;
    /** Force an immediate re-poll of the active project. */
    refresh(): Promise<void>;
    /** Subscribe to pushed topology updates; returns an unsubscribe function. */
    onUpdate(listener: (update: TopologyUpdate) => void): () => void;
  };
  update: {
    check(): Promise<void>;
    /** Start downloading the available update (progress streams via onStatus). */
    download(): Promise<void>;
    /** Quit + install a downloaded update. `{ok:false, reason:"busy"}` when a DB action is running. */
    install(): Promise<{ ok: boolean; reason?: "busy" }>;
    /** The last broadcast status (replayed on mount, since a broadcast can predate the window). */
    getStatus(): Promise<UpdateStatus | null>;
    /** Whether updates download + install-on-quit automatically. */
    getAutoUpdate(): Promise<boolean>;
    /** Persist the automatic-updates setting; returns the applied value. */
    setAutoUpdate(enabled: boolean): Promise<boolean>;
    onStatus(listener: (status: UpdateStatus) => void): () => void;
  };
}

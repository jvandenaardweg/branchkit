/**
 * The typed bridge the preload script exposes as `window.api`, plus the IPC
 * channel names shared by main + preload. One source of truth for both sides.
 */
import type {
  ActionEvent,
  ActionRequest,
  ActionResult,
  ProjectInput,
  ProjectSummary,
  RepoDirPick,
  TestConnectionResult,
  TopologyGraph,
} from "./domain";

export const IPC = {
  projectsList: "projects:list",
  projectsAdd: "projects:add",
  projectsUpdate: "projects:update",
  projectsRemove: "projects:remove",
  projectsTestConnection: "projects:testConnection",
  /** Renderer -> main: the project the user is now viewing (drives the tray + single poll). */
  projectsSetActive: "projects:setActive",
  /** Renderer -> main: the persisted active project id, for restoring it on launch. */
  projectsGetLastActive: "projects:getLastActive",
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
  gitPrune: "git:prune",
  /** Renderer -> main: pin/unpin a worktree database (destructive ops refuse pinned DBs). */
  dbSetProtected: "db:setProtected",
  /** Renderer -> main: native folder picker + git/prisma inspection (first-run setup). */
  setupPickRepoDir: "setup:pickRepoDir",
  updateCheck: "update:check",
  /** main -> renderer broadcast for updater status. */
  updateStatus: "update:status",
  loginItemGet: "login-item:get",
  loginItemSet: "login-item:set",
} as const;

/** Payload pushed on `topology:update` — the graph plus the project it belongs to. */
export interface TopologyUpdate {
  /** Epoch ms of the successful build (freshness footer / staleness gate). */
  builtAt: number;
  graph: TopologyGraph;
  projectId: string;
}

export type UpdateStatus =
  | { state: "checking" }
  | { state: "available"; version: string }
  | { state: "not-available" }
  | { state: "downloading"; percent: number }
  | { state: "downloaded"; version: string }
  | { state: "error"; message: string };

/** The OS is the source of truth for launch-at-login — nothing is persisted in config. */
export interface LoginItemState {
  /**
   * "unsupported": dev (unpackaged) build or the OS read failed — consumers should
   * disable the control rather than hide it.
   * "pending-approval": macOS 13+ registered but awaiting the user's approval in System
   * Settings; effectively enabled, so consumers render it as checked.
   */
  status: "unsupported" | "off" | "pending-approval" | "on";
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
  loginItem: {
    get(): Promise<LoginItemState>;
    /** Returns the freshly re-read OS state so the caller always reflects OS truth. */
    set(openAtLogin: boolean): Promise<LoginItemState>;
  };
  /** Open a native folder picker and inspect the chosen repo dir; null when cancelled. */
  pickRepoDir(): Promise<RepoDirPick | null>;
  projects: {
    list(): Promise<ProjectSummary[]>;
    add(input: ProjectInput): Promise<ProjectSummary>;
    update(id: string, input: ProjectInput): Promise<ProjectSummary>;
    remove(id: string): Promise<void>;
    testConnection(connectionString: string): Promise<TestConnectionResult>;
    /** Tell main which project the user is viewing; repoints the tray + poll. */
    setActive(id: string | null): Promise<void>;
    /** The persisted active project id (restored across launches); null when none. */
    getLastActive(): Promise<string | null>;
    /** Subscribe to active-project changes pushed by main (e.g. the tray switcher). */
    onActiveChanged(listener: (id: string | null) => void): () => void;
  };
  prune(projectId: string): Promise<string[]>;
  reveal(path: string): Promise<void>;
  /** Pin (or unpin) a worktree database; a fresh topology is pushed afterwards. */
  setDbProtected(projectId: string, dbName: string, value: boolean): Promise<void>;
  /**
   * Start an action. `onEvent` receives streamed progress. Returns a handle with
   * the runId + a cancel() function immediately, and a `done` promise that
   * resolves with the outcome when the action finishes.
   */
  runAction(projectId: string, request: ActionRequest, onEvent: (event: ActionEvent) => void): ActionHandle;
  topology: {
    get(projectId: string): Promise<TopologyGraph>;
    /** Force an immediate re-poll of the active project. */
    refresh(): Promise<void>;
    /** Subscribe to pushed topology updates; returns an unsubscribe function. */
    onUpdate(listener: (update: TopologyUpdate) => void): () => void;
  };
  update: {
    check(): Promise<void>;
    onStatus(listener: (status: UpdateStatus) => void): () => void;
  };
}

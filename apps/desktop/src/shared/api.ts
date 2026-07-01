/**
 * The typed bridge the preload script exposes as `window.api`, plus the IPC
 * channel names shared by main + preload. One source of truth for both sides.
 */
import type {
  ActionEvent,
  ActionRequest,
  ProjectInput,
  ProjectSummary,
  TestConnectionResult,
  TopologyGraph,
} from "./domain";

export const IPC = {
  projectsList: "projects:list",
  projectsAdd: "projects:add",
  projectsUpdate: "projects:update",
  projectsRemove: "projects:remove",
  projectsTestConnection: "projects:testConnection",
  topologyGet: "topology:get",
  actionRun: "action:run",
  actionCancel: "action:cancel",
  /** Renderer -> main: begin receiving events for a runId. Reply channel is `action:event:<runId>`. */
  actionEventChannel: (runId: string) => `action:event:${runId}`,
  revealPath: "reveal:path",
  gitPrune: "git:prune",
  updateCheck: "update:check",
  /** main -> renderer broadcast for updater status. */
  updateStatus: "update:status",
} as const;

export type UpdateStatus =
  | { state: "checking" }
  | { state: "available"; version: string }
  | { state: "not-available" }
  | { state: "downloading"; percent: number }
  | { state: "downloaded"; version: string }
  | { state: "error"; message: string };

/** Live handle for a running action — exposes the runId + cancel synchronously. */
export interface ActionHandle {
  runId: string;
  /** Resolves with the final exit code (0 = success) when the action finishes. */
  done: Promise<number>;
  /** Request cancellation (aborts the in-process op / kills spawned tools). */
  cancel(): void;
}

export interface Api {
  projects: {
    list(): Promise<ProjectSummary[]>;
    add(input: ProjectInput): Promise<ProjectSummary>;
    update(id: string, input: ProjectInput): Promise<ProjectSummary>;
    remove(id: string): Promise<void>;
    testConnection(connectionString: string): Promise<TestConnectionResult>;
  };
  topology: {
    get(projectId: string): Promise<TopologyGraph>;
  };
  /**
   * Start an action. `onEvent` receives streamed progress. Returns a handle with
   * the runId + a cancel() function immediately, and a `done` promise that
   * resolves with the exit code when the action finishes.
   */
  runAction(projectId: string, request: ActionRequest, onEvent: (event: ActionEvent) => void): ActionHandle;
  reveal(path: string): Promise<void>;
  prune(projectId: string): Promise<string[]>;
  update: {
    check(): Promise<void>;
    onStatus(listener: (status: UpdateStatus) => void): () => void;
  };
}

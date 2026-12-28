/**
 * In-memory per-project registry of the snapshot-rebuilding action (see
 * `snapshotRebuildKind`) currently running or last failed. `action-service` writes to
 * it on start/settle and `topology-service` merges the state into every built graph,
 * so the window and the tray render the same pending/failed snapshot regardless of
 * which surface started the run. Deliberately not persisted: a failed state is only
 * as useful as the app session that produced it. Factory + default instance, same
 * pattern as topology-service; imports only the shared type so no cycle with either
 * service.
 */
import type { SnapshotRebuildKind, SnapshotRunState } from "../shared/domain";

export interface SnapshotRunRegistry {
  /** Record a failure — ignored unless the current state is a rebuild with the same runId. */
  fail(projectId: string, runId: string, error: string): void;
  get(projectId: string): SnapshotRunState | null;
  /** Mark a rebuild as running. Overwrites a failed state (retry). */
  start(projectId: string, kind: SnapshotRebuildKind, runId: string, sourceWorktreePath?: string): void;
  /** Clear the entry — ignored unless the current state is a rebuild with the same runId. */
  succeed(projectId: string, runId: string): void;
}

export function createSnapshotRunRegistry(): SnapshotRunRegistry {
  const states = new Map<string, SnapshotRunState>();

  /** Guard against an out-of-order settle clobbering a newer run's state. */
  function isCurrentRun(projectId: string, runId: string): boolean {
    const current = states.get(projectId);

    return current?.status === "rebuilding" && current.runId === runId;
  }

  return {
    start(projectId, kind, runId, sourceWorktreePath) {
      // Fixed key order: graphs are compared via JSON.stringify in topology-service.
      states.set(projectId, { kind, runId, sourceWorktreePath, status: "rebuilding" });
    },
    succeed(projectId, runId) {
      if (isCurrentRun(projectId, runId)) {
        states.delete(projectId);
      }
    },
    fail(projectId, runId, error) {
      const current = states.get(projectId);

      // Carry the kind forward so the detail panel can name the op that failed
      // (a failed restore/promote must not read as "refresh"). Fixed key order:
      // graphs are compared via JSON.stringify in topology-service.
      if (current?.status === "rebuilding" && current.runId === runId) {
        states.set(projectId, { error, kind: current.kind, status: "failed" });
      }
    },
    get(projectId) {
      return states.get(projectId) ?? null;
    },
  };
}

/** The process-wide instance shared by action-service (writes) and topology-service (reads). */
export const snapshotRuns = createSnapshotRunRegistry();

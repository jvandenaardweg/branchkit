/**
 * In-memory per-project registry of the last `git fetch origin` attempt the app ran
 * (background timer or the manual Fetch now action). `fetch-service` writes to it and
 * `topology-service` merges the state into every built graph, so the window and the
 * tray render the same freshness/failure hint regardless of which path fetched.
 * Deliberately not persisted: a failed attempt is only as useful as the app session
 * that produced it. Same pattern as `snapshot-run-state`; imports only the shared
 * type so no cycle with either service.
 */
import type { OriginFetchAttempt } from "../shared/domain";

export interface OriginFetchRegistry {
  clear(): void;
  get(projectId: string): OriginFetchAttempt | null;
  record(projectId: string, attempt: OriginFetchAttempt): void;
}

export function createOriginFetchRegistry(): OriginFetchRegistry {
  const attempts = new Map<string, OriginFetchAttempt>();

  return {
    record(projectId, attempt) {
      attempts.set(projectId, attempt);
    },
    get(projectId) {
      return attempts.get(projectId) ?? null;
    },
    clear() {
      attempts.clear();
    },
  };
}

/** The process-wide instance shared by fetch-service (writes) and topology-service (reads). */
export const originFetchAttempts = createOriginFetchRegistry();

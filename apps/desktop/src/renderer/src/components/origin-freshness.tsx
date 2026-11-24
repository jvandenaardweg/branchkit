import { Button } from "@branchkit/ui/components/button";
import type { ActionKind, ActionRequest, MainCheckoutStatus } from "@shared/domain";

import { fetchAgeLabel, type MainCheckoutDriftStatus, mainCheckoutDriftStatus } from "./status-pill";

/**
 * The origin-freshness facts both the screen banner and the base detail pane render: core's
 * drift verdict for the main checkout and the last-good fetch age (null when never fetched).
 */
export function originFreshness(status: MainCheckoutStatus): { drift: MainCheckoutDriftStatus; fetchAge: string | null } {
  return { drift: mainCheckoutDriftStatus(status.drift), fetchAge: fetchAgeLabel(status.lastFetchedAt, Date.now()) };
}

/** The "Fetch now" action — disabled while any action runs, spinning while a fetch does. */
export function FetchNowButton({ busy, onAction }: { busy: ActionKind | null; onAction: (request: ActionRequest) => void }) {
  return (
    <Button
      disabled={busy !== null}
      loading={busy === "fetchOrigin"}
      onClick={() => onAction({ kind: "fetchOrigin" })}
      size="sm"
      variant="outline"
    >
      Fetch now
    </Button>
  );
}

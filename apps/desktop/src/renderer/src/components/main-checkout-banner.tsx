import { Notice } from "@branchkit/ui/components/notice";
import type { MainCheckoutStatus } from "@shared/domain";

import { fetchAgeLabel, mainCheckoutDriftStatus } from "./status-pill";

/**
 * Screen-level "pull main" strip below the header: shown only when origin's default
 * branch (as last fetched) has migrations the local main checkout lacks — the one
 * repo-level state the user must act on (`git pull` in the main checkout) before
 * promotes stop refusing. Copy comes from core's presentation so the banner, base
 * detail pane, tray, and CLI all tell the same story; the fetch age keeps the
 * staleness of "as last fetched" honest.
 */
export function MainCheckoutBanner({ status }: { status: MainCheckoutStatus | null }) {
  if (!status) {
    return null;
  }
  const drift = mainCheckoutDriftStatus(status.drift);
  if (!drift.pullNeeded) {
    return null;
  }
  const fetchAge = fetchAgeLabel(status.lastFetchedAt, Date.now());
  return (
    <Notice className="shrink-0 rounded-none border-x-0 border-t-0" size="lg" tone="amber">
      {drift.label}
      {fetchAge ? <span className="text-muted-foreground"> · {fetchAge}</span> : null}
    </Notice>
  );
}

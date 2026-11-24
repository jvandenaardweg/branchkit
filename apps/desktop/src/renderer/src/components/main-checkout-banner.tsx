import { Notice } from "@branchkit/ui/components/notice";
import type { ActionKind, ActionRequest, MainCheckoutStatus, OriginFetchAttempt } from "@shared/domain";

import { FetchNowButton, originFreshness } from "./origin-freshness";

/**
 * Screen-level "pull main" strip below the header: shown only when origin's default
 * branch (as last fetched) has migrations the local main checkout lacks — the one
 * repo-level state the user must act on (`git pull` in the main checkout) before
 * promotes stop refusing. Copy comes from core's presentation so the banner, base
 * detail pane, tray, and CLI all tell the same story; the fetch age keeps the
 * staleness of "as last fetched" honest, and "Fetch now" refreshes it in place.
 */
export function MainCheckoutBanner({
  busy,
  onAction,
  originFetch,
  status,
}: {
  busy: ActionKind | null;
  onAction: (request: ActionRequest) => void;
  originFetch: OriginFetchAttempt | null;
  status: MainCheckoutStatus | null;
}) {
  if (!status) {
    return null;
  }
  const { drift, fetchAge } = originFreshness(status);
  if (!drift.pullNeeded) {
    return null;
  }
  return (
    <Notice className="shrink-0 rounded-none border-x-0 border-t-0" size="lg" tone="amber">
      <div className="flex items-center gap-3">
        <span className="flex-1">
          {drift.label}
          {fetchAge ? <span className="text-muted-foreground"> · {fetchAge}</span> : null}
          {originFetch?.ok === false ? (
            <span className="text-muted-foreground" title={originFetch.error ?? undefined}>
              {" "}
              · last fetch attempt failed
            </span>
          ) : null}
        </span>
        <FetchNowButton busy={busy} onAction={onAction} />
      </div>
    </Notice>
  );
}

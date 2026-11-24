import { Button } from "@branchkit/ui/components/button";
import type { UpdateStatus } from "@shared/api";
import { updatePresentation } from "@shared/update-presentation";
import { useEffect, useState } from "react";

import { isMac } from "../lib/platform";
import { ChangelogDialog } from "./changelog-dialog";
import { CircleCheckIcon, DownloadIcon, WarningIcon } from "./icons";
import { useToast } from "./ui/toast";

/** tone → strip colours (tone tokens only; layout stays in the JSX). */
const TONE_STRIP: Record<"danger" | "info" | "success", string> = {
  info: "border-border-strong bg-surface-2 text-foreground",
  success: "border-green/40 bg-green/10 text-foreground",
  danger: "border-red/40 bg-red/10 text-foreground",
};

const TONE_ICON = {
  info: DownloadIcon,
  success: CircleCheckIcon,
  danger: WarningIcon,
} as const;

/** The version whose "update available" nudge was dismissed — a NEW version re-shows the banner. */
const DISMISS_KEY = "branchkit:updateBannerDismissedVersion";

/**
 * Update strip mounted globally (in the root layout, above every screen). Subscribes to
 * the pushed updater status and replays the last one on mount — a status can be broadcast
 * before this window opened. All presentation comes from the pure `updatePresentation`;
 * this component only wires the buttons. The passive "update available" state can be
 * dismissed per version ("Later" — the tray still carries the status); download progress,
 * the restart prompt, and errors stay.
 */
export function UpdateBanner() {
  const toast = useToast();
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [changelogOpen, setChangelogOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(() => localStorage.getItem(DISMISS_KEY));

  useEffect(() => {
    let cancelled = false;
    // Replay the last status for a window that opened after a check already ran.
    window.api.update.getStatus().then((initial) => {
      if (!cancelled) {
        setStatus(initial);
      }
    });
    const unsubscribe = window.api.update.onStatus((next) => setStatus(next));
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  const model = updatePresentation(status);
  if (!model.visible) {
    return null;
  }
  // Only the passive nudge is dismissable — once a download/install is in motion the banner sticks.
  const dismissable = model.action === "download" && Boolean(model.version);
  if (dismissable && model.version === dismissedVersion) {
    return null;
  }

  const Icon = TONE_ICON[model.tone];

  const dismiss = () => {
    if (model.version) {
      localStorage.setItem(DISMISS_KEY, model.version);
      setDismissedVersion(model.version);
    }
  };

  const runAction = async () => {
    setBusy(true);
    try {
      if (model.action === "download") {
        await window.api.update.download();
      } else if (model.action === "install") {
        const result = await window.api.update.install();
        if (!result.ok && result.reason === "busy") {
          toast({ title: "Update will install after the running action finishes" });
        }
      } else if (model.action === "retry") {
        await window.api.update.check();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {/* Sits at the very top of the window; on mac (hiddenInset titlebar) clear the traffic
          lights on the left and keep the strip draggable — it displaces the usual titlebar
          grab area, so without app-drag the window can't be moved while it shows. */}
      <div className={`${isMac ? "app-drag pl-20" : "pl-4"} flex items-center gap-3 border-b py-2 pr-4 text-sm ${TONE_STRIP[model.tone]}`}>
        <Icon aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate font-medium">{model.headline}</span>
        <div className="app-no-drag flex shrink-0 items-center gap-3">
          {model.releaseNotes ? (
            <Button onClick={() => setChangelogOpen(true)} size="sm" variant="link">
              View changelog
            </Button>
          ) : null}
          {model.action && model.buttonLabel ? (
            <Button disabled={busy} onClick={runAction} size="sm" variant={model.action === "retry" ? "outline" : "default"}>
              {model.buttonLabel}
            </Button>
          ) : null}
          {dismissable ? (
            <Button onClick={dismiss} size="sm" variant="ghost">
              Later
            </Button>
          ) : null}
        </div>
      </div>
      <ChangelogDialog onOpenChange={setChangelogOpen} open={changelogOpen} releaseNotes={model.releaseNotes} version={model.version} />
    </>
  );
}

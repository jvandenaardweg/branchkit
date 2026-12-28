/**
 * Pure `UpdateStatus → presentation` mapping shared by BOTH surfaces that show update
 * state — the renderer's update banner and the main-process tray menu — so their wording,
 * tone, and available actions can never drift (same philosophy as `tray-model.ts` /
 * `promote-presentation.ts`). No Electron, no DOM, no React.
 */
import type { UpdateStatus } from "./api";

export interface UpdatePresentation {
  /** Primary action; null while downloading / in a quiet state (nothing to press). */
  action: "download" | "install" | "retry" | null;
  /** Button label for the banner's action; null when there's no action. */
  buttonLabel: string | null;
  /** Full-sentence headline for the banner strip. */
  headline: string;
  /** Short one-line label for the tray menu row. */
  menuLabel: string;
  /** 0–100 while downloading, else null. */
  percent: number | null;
  /** Non-null → the banner's "View changelog" link is shown and opens these notes. */
  releaseNotes: string | null;
  tone: "danger" | "info" | "success";
  version: string | null;
  /** Whether either surface should render anything at all. */
  visible: boolean;
}

const HIDDEN: UpdatePresentation = {
  visible: false,
  tone: "info",
  headline: "",
  menuLabel: "",
  action: null,
  buttonLabel: null,
  releaseNotes: null,
  version: null,
  percent: null,
};

/** Map the latest updater status onto the canonical presentation. `null` (no status yet) hides it. */
export function updatePresentation(status: UpdateStatus | null): UpdatePresentation {
  if (!status) {
    return HIDDEN;
  }

  switch (status.state) {
    // Transient/quiet states never surface a persistent banner or menu row.
    case "checking":
    case "not-available":
      return HIDDEN;
    case "available":
      return {
        visible: true,
        tone: "info",
        headline: `Version ${status.version} is available`,
        menuLabel: `Update available: v${status.version}`,
        action: "download",
        buttonLabel: "Update",
        releaseNotes: status.releaseNotes,
        version: status.version,
        percent: null,
      };
    case "downloading":
      return {
        visible: true,
        tone: "info",
        headline: `Downloading update… ${status.percent}%`,
        menuLabel: `Downloading update… ${status.percent}%`,
        action: null,
        buttonLabel: null,
        releaseNotes: null,
        version: null,
        percent: status.percent,
      };
    case "downloaded":
      return {
        visible: true,
        tone: "success",
        headline: `Version ${status.version} is ready to install`,
        menuLabel: `Restart to update to v${status.version}`,
        action: "install",
        buttonLabel: "Restart to update",
        releaseNotes: status.releaseNotes,
        version: status.version,
        percent: null,
      };
    case "error":
      return {
        visible: true,
        tone: "danger",
        headline: "Update failed",
        menuLabel: "Update failed",
        action: "retry",
        buttonLabel: "Retry",
        releaseNotes: null,
        version: null,
        percent: null,
      };
    default:
      return HIDDEN;
  }
}

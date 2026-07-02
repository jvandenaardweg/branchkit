import type { LoginItemState } from "@shared/api";
import { useEffect, useState } from "react";
import { Button } from "./ui/button";

interface AppSettingsProps {
  onClose: () => void;
}

export function AppSettings({ onClose }: AppSettingsProps) {
  const [state, setState] = useState<LoginItemState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The OS is the source of truth: read on mount and re-read on window focus, so a
  // change made in System Settings (e.g. approving the login item) is picked up.
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const next = await window.api.loginItem.get();
        if (!cancelled) {
          setState(next);
          setError(null);
        }
      } catch (err) {
        console.error("loginItem.get failed:", err);
        if (!cancelled) {
          setError("Couldn't read the launch-at-login setting.");
        }
      }
    };
    load();
    window.addEventListener("focus", load);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", load);
    };
  }, []);

  const toggle = async (openAtLogin: boolean) => {
    setBusy(true);
    try {
      setState(await window.api.loginItem.set(openAtLogin));
      setError(null);
    } catch (err) {
      console.error("loginItem.set failed:", err);
      setError("Couldn't update the launch-at-login setting.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-2xl flex-col gap-5 p-8">
        <div>
          <h1 className="font-semibold text-lg text-text">Settings</h1>
          <p className="mt-1 text-muted text-sm">Preferences for the app itself, independent of any project.</p>
        </div>

        <div className="flex flex-col gap-3 rounded-xl border border-line bg-panel p-4">
          <label className="flex items-start gap-3">
            <input
              checked={state?.status === "on" || state?.status === "pending-approval"}
              className="mt-0.5 accent-green"
              disabled={!state || state.status === "unsupported" || busy}
              onChange={(event) => toggle(event.target.checked)}
              type="checkbox"
            />
            <span className="flex flex-col gap-1">
              <span className="font-medium text-text text-xs">Launch at login</span>
              <span className="text-muted text-xs">Starts pg-worktrees in the menu bar at login, without opening this window.</span>
              {state?.status === "unsupported" ? (
                <span className="text-faint text-xs">
                  Unavailable — development build, or the login-item state couldn't be read from macOS.
                </span>
              ) : state?.status === "pending-approval" ? (
                <span className="text-amber text-xs">
                  Waiting for approval — allow pg-worktrees under System Settings → General → Login Items & Extensions (Login Items
                  before macOS 15).
                </span>
              ) : null}
              {error ? <span className="text-red text-xs">{error}</span> : null}
            </span>
          </label>
        </div>

        <div className="flex items-center justify-end">
          <Button onClick={onClose} variant="ghost">
            Close
          </Button>
        </div>
      </div>
    </div>
  );
}

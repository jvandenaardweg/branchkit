import type { CliInstallStatus, LoginItemState } from "@shared/api";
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
                  Waiting for approval — allow pg-worktrees under System Settings → General → Login Items & Extensions (Login Items before
                  macOS 15).
                </span>
              ) : null}
              {error ? <span className="text-red text-xs">{error}</span> : null}
            </span>
          </label>
        </div>

        <CliToolCard />

        <div className="flex items-center justify-end">
          <Button onClick={onClose} variant="ghost">
            Close
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * Install/repair the `pg-worktrees` PATH shim (VS Code's "install code command"
 * pattern). The disk is the source of truth: read on mount and window focus.
 */
function CliToolCard() {
  const [status, setStatus] = useState<CliInstallStatus | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const next = await window.api.cli.status();
        if (!cancelled) {
          setStatus(next);
        }
      } catch (err) {
        console.error("cli.status failed:", err);
      }
    };
    load();
    window.addEventListener("focus", load);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", load);
    };
  }, []);

  const install = async () => {
    setBusy(true);
    try {
      setStatus(await window.api.cli.install());
    } catch (err) {
      console.error("cli.install failed:", err);
    } finally {
      setBusy(false);
    }
  };

  const stateLabel =
    status === null
      ? "…"
      : status.state === "installed"
        ? "Installed"
        : status.state === "stale"
          ? "Needs reinstall (points at an old app location)"
          : status.state === "unavailable"
            ? "Unavailable in this build"
            : "Not installed";

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-line bg-panel p-4">
      <div className="flex items-start justify-between gap-3">
        <span className="flex flex-col gap-1">
          <span className="font-medium text-text text-xs">Command-line tool</span>
          <span className="text-muted text-xs">
            Installs <span className="font-mono">pg-worktrees</span> at{" "}
            <span className="font-mono">{status?.target ?? "~/.local/bin"}</span>, so editor and agent worktree hooks can provision
            databases without the app window. Requires Node.js.
          </span>
          <span className="text-faint text-xs">{stateLabel}</span>
          {status?.installed && !status.onPath ? (
            <span className="text-amber text-xs">
              Hooks work as-is (they use the absolute path), but for terminal use add it to your PATH:{" "}
              <span className="font-mono">export PATH="$HOME/.local/bin:$PATH"</span>
            </span>
          ) : null}
          {status?.error ? <span className="text-red text-xs">{status.error}</span> : null}
        </span>
        <Button disabled={!status || status.state === "unavailable" || busy} onClick={install} size="sm" variant="outline">
          {busy ? "installing…" : status?.state === "installed" ? "Reinstall" : "Install"}
        </Button>
      </div>
    </div>
  );
}

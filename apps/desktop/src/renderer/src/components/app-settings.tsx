import { Button } from "@pg-worktrees/ui/components/button";
import { Switch } from "@pg-worktrees/ui/components/switch";
import type { CliInstallStatus, LoginItemState } from "@shared/api";
import { type ReactNode, useEffect, useState } from "react";
import { DownloadIcon, SettingsIcon } from "./icons";
import { SettingRow, SettingsLayout, type SettingsNavItem, SettingsSection } from "./ui/settings-layout";
import { useToast } from "./ui/toast";

const SECTIONS: { value: string; label: string; icon: SettingsNavItem["icon"]; description: ReactNode }[] = [
  { value: "general", label: "General", icon: SettingsIcon, description: "How pg-worktrees behaves on this machine." },
  {
    value: "cli",
    label: "CLI",
    icon: DownloadIcon,
    description: (
      <>
        Installs <span className="font-mono">pg-worktrees</span> on your PATH so editor and agent worktree hooks can provision databases
        without the app window. Requires Node.js.
      </>
    ),
  },
];

const NAV: SettingsNavItem[] = SECTIONS.map(({ value, label, icon }) => ({ value, label, icon }));

export function AppSettings() {
  const [active, setActive] = useState("general");
  const activeMeta = SECTIONS.find((s) => s.value === active) ?? SECTIONS[0];
  return (
    <SettingsLayout active={active} description={activeMeta.description} nav={NAV} onNavigate={setActive} title={activeMeta.label}>
      {active === "general" ? <GeneralSection /> : <CliToolSection />}
    </SettingsLayout>
  );
}

function GeneralSection() {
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
    <SettingsSection>
      <SettingRow
        control={
          <Switch
            checked={state?.status === "on" || state?.status === "pending-approval"}
            disabled={!state || state.status === "unsupported" || busy}
            onCheckedChange={toggle}
          />
        }
        description={
          <span className="flex flex-col gap-1">
            <span>Starts pg-worktrees in the menu bar at login, without opening this window.</span>
            {state?.status === "unsupported" ? (
              <span>Unavailable — development build, or the login-item state couldn't be read from macOS.</span>
            ) : state?.status === "pending-approval" ? (
              <span className="text-amber">
                Waiting for approval — allow pg-worktrees under System Settings → General → Login Items & Extensions (Login Items before
                macOS 15).
              </span>
            ) : null}
            {error ? <span className="text-red">{error}</span> : null}
          </span>
        }
        label="Launch at login"
      />
    </SettingsSection>
  );
}

/**
 * Install/repair the `pg-worktrees` PATH shim (VS Code's "install code command"
 * pattern). The disk is the source of truth: read on mount and window focus.
 */
function CliToolSection() {
  const toast = useToast();
  const [status, setStatus] = useState<CliInstallStatus | null>(null);
  const [pending, setPending] = useState<"install" | "uninstall" | null>(null);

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

  const run = async (action: "install" | "uninstall") => {
    // The verb depends on the pre-action state: "install" repairs an existing shim (Reinstall).
    const verb = action === "uninstall" ? "uninstalled" : status?.state === "installed" ? "reinstalled" : "installed";
    setPending(action);
    try {
      const next = await window.api.cli[action]();
      setStatus(next);
      // A returned `error` (e.g. no permission, foreign file) already renders inline; only the clean path toasts.
      if (!next.error) {
        toast({ title: `Command-line tool ${verb}` });
      }
    } catch (err) {
      console.error(`cli.${action} failed:`, err);
    } finally {
      setPending(null);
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

  // A shim file exists at the target whenever it's installed or stale, so uninstall is offered for both.
  const canUninstall = status?.state === "installed" || status?.state === "stale";
  const busy = pending !== null;

  return (
    <SettingsSection>
      <SettingRow
        control={
          <span className="flex shrink-0 items-center gap-2">
            {canUninstall ? (
              <Button disabled={busy} onClick={() => run("uninstall")} size="sm" variant="ghost">
                {pending === "uninstall" ? "uninstalling…" : "Uninstall"}
              </Button>
            ) : null}
            <Button disabled={!status || status.state === "unavailable" || busy} onClick={() => run("install")} size="sm" variant="outline">
              {pending === "install" ? "installing…" : status?.state === "installed" ? "Reinstall" : "Install"}
            </Button>
          </span>
        }
        description={
          <span className="flex flex-col gap-1">
            <span>{stateLabel}</span>
            {status?.installed && !status.onPath ? (
              <span className="text-amber">
                Hooks work as-is (they use the absolute path), but for terminal use add it to your PATH:{" "}
                <span className="font-mono">export PATH="$HOME/.local/bin:$PATH"</span>
              </span>
            ) : null}
            {status?.error ? <span className="text-red">{status.error}</span> : null}
          </span>
        }
        label={<span className="font-mono">pg-worktrees</span>}
      />
    </SettingsSection>
  );
}

import { Button } from "@branchkit/ui/components/button";
import { SimpleSelect } from "@branchkit/ui/components/select-simple";
import { Switch } from "@branchkit/ui/components/switch";
import { type CliInstallStatus, DEFAULT_REFRESH_INTERVAL_MS, type LoginItemState, REFRESH_INTERVAL_OPTIONS_MS } from "@shared/api";
import { type ReactNode, useId, useState } from "react";

import { useCachedIpcValue } from "../hooks/use-cached-ipc-value";
import { CliDemoTerminal } from "./cli-demo-terminal";
import { SettingsIcon, TerminalIcon } from "./icons";
import { SettingRow, SettingsLayout, type SettingsNavItem, SettingsSection } from "./ui/settings-layout";
import { useToast } from "./ui/toast";

const SECTIONS: { value: string; label: string; icon: SettingsNavItem["icon"]; description: ReactNode }[] = [
  { value: "general", label: "General", icon: SettingsIcon, description: "How Branchkit behaves on this machine." },
  {
    value: "cli",
    label: "CLI",
    icon: TerminalIcon,
    description: (
      <>
        Installs <span className="font-mono">branchkit-desktop</span> on your PATH so editor and agent worktree hooks can provision
        databases without the app window. Requires Node.js.
      </>
    ),
  },
];

const NAV: SettingsNavItem[] = SECTIONS.map(({ value, label, icon }) => ({ value, label, icon }));

const REFRESH_OPTIONS = REFRESH_INTERVAL_OPTIONS_MS.map((ms) => ({
  value: String(ms),
  label: ms >= 60_000 ? "1 minute" : `${ms / 1000} seconds`,
}));

/** Settings sections, in nav order. The route validates `?section=` against these. */
export const APP_SECTIONS = ["general", "cli"] as const;
export type AppSection = (typeof APP_SECTIONS)[number];

/** The active section is driven by the route's `?section=` search param (deep-linkable). */
export function AppSettings({
  onClose,
  onSectionChange,
  section,
}: {
  onClose: () => void;
  onSectionChange: (section: AppSection) => void;
  section: AppSection;
}) {
  const activeMeta = SECTIONS.find((s) => s.value === section) ?? SECTIONS[0];

  return (
    <SettingsLayout
      active={section}
      description={activeMeta.description}
      nav={NAV}
      onClose={onClose}
      onNavigate={(value) => onSectionChange(value as AppSection)}
      title={activeMeta.label}
    >
      {section === "general" ? <GeneralSection /> : <CliToolSection />}
    </SettingsLayout>
  );
}

/**
 * One settings write: `busy` while `write` runs, its result handed to `apply`, and a failure
 * logged under `logLabel` and surfaced as `failure` (cleared by the next success).
 */
function useSettingWrite<A, T>(write: (arg: A) => Promise<T>, apply: (value: T) => void, logLabel: string, failure: string) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (arg: A) => {
    setBusy(true);

    try {
      apply(await write(arg));
      setError(null);
    } catch (err) {
      console.error(`${logLabel} failed:`, err);
      setError(failure);
    } finally {
      setBusy(false);
    }
  };

  return { busy, error, run, setError };
}

function GeneralSection() {
  const {
    busy,
    error,
    setError,
    run: toggle,
  } = useSettingWrite(
    (openAtLogin: boolean) => window.api.loginItem.set(openAtLogin),
    (next) => setState(next),
    "loginItem.set",
    "Couldn't update the launch-at-login setting."
  );

  const {
    busy: autoUpdateBusy,
    error: autoUpdateError,
    run: toggleAutoUpdate,
  } = useSettingWrite(
    (enabled: boolean) => window.api.update.setAutoUpdate(enabled),
    (next) => setAutoUpdate(next),
    "update.setAutoUpdate",
    "Couldn't update the automatic-updates setting."
  );

  const {
    busy: refreshIntervalBusy,
    error: refreshIntervalError,
    run: setRefreshIntervalMs,
  } = useSettingWrite(
    (ms: number) => window.api.settings.setRefreshInterval(ms),
    (next) => setRefreshInterval(next),
    "settings.setRefreshInterval",
    "Couldn't update the refresh interval."
  );

  // The pending-approval / error copy live in the row's description; id them so the Switch can
  // point aria-describedby at whichever is currently shown.
  const helperId = useId();
  const approvalId = `${helperId}-approval`;
  const errorId = `${helperId}-error`;

  // The OS is the source of truth: read on mount and re-read on window focus, so a
  // change made in System Settings (e.g. approving the login item) is picked up.
  const [state, setState] = useCachedIpcValue<LoginItemState>(
    "login-item",
    async () => {
      const next = await window.api.loginItem.get();

      setError(null);

      return next;
    },
    (err) => {
      console.error("loginItem.get failed:", err);
      setError("Couldn't read the launch-at-login setting.");
    }
  );

  // Same source-of-truth pattern for the config-store settings.
  const [autoUpdate, setAutoUpdate] = useCachedIpcValue<boolean>(
    "auto-update",
    () => window.api.update.getAutoUpdate(),
    (err) => console.error("update.getAutoUpdate failed:", err)
  );

  const [refreshInterval, setRefreshInterval] = useCachedIpcValue<number>(
    "refresh-interval",
    () => window.api.settings.getRefreshInterval(),
    (err) => console.error("settings.getRefreshInterval failed:", err)
  );

  const changeRefreshInterval = (value: string) => setRefreshIntervalMs(Number(value));

  return (
    <SettingsSection>
      <SettingRow
        control={
          <Switch
            aria-describedby={
              [state?.status === "pending-approval" ? approvalId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined
            }
            checked={state?.status === "on" || state?.status === "pending-approval"}
            disabled={!state || state.status === "unsupported" || busy}
            onCheckedChange={toggle}
          />
        }
        description={
          <span className="flex flex-col gap-1">
            <span>Starts Branchkit in the menu bar at login, without opening this window.</span>
            {state?.status === "unsupported" ? (
              <span>
                {state.reason === "platform"
                  ? "Not available on Linux — add Branchkit to your desktop environment's autostart applications instead."
                  : state.reason === "dev"
                    ? "Unavailable in a development build."
                    : "Unavailable — the login-item state couldn't be read from the OS."}
              </span>
            ) : state?.status === "pending-approval" ? (
              <span className="text-amber" id={approvalId}>
                Waiting for approval — allow Branchkit under System Settings → General → Login Items & Extensions (Login Items before macOS
                15).
              </span>
            ) : null}
            {error ? (
              <span className="text-red" id={errorId}>
                {error}
              </span>
            ) : null}
          </span>
        }
        label="Launch at login"
      />
      <SettingRow
        control={
          <Switch checked={autoUpdate ?? false} disabled={autoUpdate === null || autoUpdateBusy} onCheckedChange={toggleAutoUpdate} />
        }
        description={
          <span className="flex flex-col gap-1">
            <span>Download updates in the background and install them when the app restarts.</span>
            {autoUpdateError ? <span className="text-red">{autoUpdateError}</span> : null}
          </span>
        }
        label="Automatic updates"
      />
      <SettingRow
        control={
          <SimpleSelect
            className="w-36"
            disabled={refreshInterval === null || refreshIntervalBusy}
            onValueChange={changeRefreshInterval}
            options={REFRESH_OPTIONS}
            value={String(refreshInterval ?? DEFAULT_REFRESH_INTERVAL_MS)}
          />
        }
        description={
          <span className="flex flex-col gap-1">
            <span>How often the window and menu bar re-read git and Postgres. Polling slows automatically while no window is visible.</span>
            {refreshIntervalError ? <span className="text-red">{refreshIntervalError}</span> : null}
          </span>
        }
        label="Refresh interval"
      />
    </SettingsSection>
  );
}

/**
 * Install/repair the `branchkit-desktop` PATH shim (VS Code's "install code command"
 * pattern). The disk is the source of truth: read on mount and window focus.
 */
function CliToolSection() {
  const toast = useToast();
  const [pending, setPending] = useState<"install" | "uninstall" | null>(null);

  const [status, setStatus] = useCachedIpcValue<CliInstallStatus>(
    "cli-install-status",
    () => window.api.cli.status(),
    (err) => console.error("cli.status failed:", err)
  );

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
      ? "Checking…"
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
              <Button disabled={busy} loading={pending === "uninstall"} onClick={() => run("uninstall")} size="sm" variant="ghost">
                {pending === "uninstall" ? "Uninstalling…" : "Uninstall"}
              </Button>
            ) : null}
            <Button
              disabled={!status || status.state === "unavailable" || busy}
              loading={pending === "install"}
              onClick={() => run("install")}
              size="sm"
              variant="outline"
            >
              {pending === "install" ? "Installing…" : status?.state === "installed" ? "Reinstall" : "Install"}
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
        footer={<CliDemoTerminal />}
        label={<span className="font-mono">branchkit-desktop</span>}
      />
    </SettingsSection>
  );
}

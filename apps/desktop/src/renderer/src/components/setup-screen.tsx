/**
 * Full-window project-creation experience: a FlickeringGrid backdrop with a centered
 * card asking only for name, repo directory, and connection string. Everything else is
 * derived — naming via core's defaultNamingForBase, the migration adapter from the
 * picked repo and/or the base DB probe — and Create auto-runs the first snapshot
 * refresh with live progress. Serves both first-run (zero projects) and the sidebar's
 * "Add project" (which passes `title` + `onCancel`).
 *
 * Deliberately talks to `window.api` directly instead of useProjects/useActionRunner:
 * the hooks reload the project list, which would flip App's zero-project branch and
 * unmount this screen while the snapshot is still streaming. App only learns about the
 * new project via onComplete.
 */
import { DEFAULT_INJECTION } from "@pg-worktrees/core/injection-settings";
import { dbNameFromConnectionString, defaultNamingForBase } from "@pg-worktrees/core/worktree-naming";
import { DEFAULT_PROVISIONING } from "@shared/domain";
import type { RepoDirPick, TestConnectionResult } from "@shared/domain";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "../lib/cn";
import { FlickeringGrid } from "./flickering-grid";
import { CheckIcon, CircleCheckIcon, LayersIcon, RefreshIcon } from "./icons";
import { Button } from "./ui/button";

type SetupPhase =
  | { step: "form"; error: string | null }
  | { step: "testing" }
  | { step: "creating" }
  | { step: "snapshotting"; projectId: string }
  | { step: "snapshotFailed"; projectId: string; error: string };

const inputClass = "rounded-md border border-line bg-panel px-2.5 py-1.5 font-mono text-text text-xs outline-none focus:border-green";

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    // The control is rendered via {children} and wrapped by this label (a valid
    // accessible association); the rule can't see through the opaque children prop.
    // biome-ignore lint/a11y/noLabelWithoutControl: control is provided via children
    <label className="flex flex-col gap-1">
      <span className="font-medium text-text text-xs">{label}</span>
      {children}
      {hint ? <span className="text-faint text-xs">{hint}</span> : null}
    </label>
  );
}

export function SetupScreen({
  onComplete,
  onCancel,
  title = "Create your first project",
}: {
  onComplete: (projectId: string) => void;
  /** When present (the "Add project" flow), renders a Cancel button in the form phase. */
  onCancel?: () => void;
  title?: string;
}) {
  const [phase, setPhase] = useState<SetupPhase>({ step: "form", error: null });
  const [name, setName] = useState("");
  const [repo, setRepo] = useState<RepoDirPick | null>(null);
  const [connection, setConnection] = useState("");
  const [lastLog, setLastLog] = useState<string | null>(null);
  const cancelRef = useRef<(() => void) | null>(null);

  // Live "You'll get" preview — always core-derived, never re-implemented here.
  const baseDb = dbNameFromConnectionString(connection);
  const naming = useMemo(() => {
    if (!baseDb) {
      return null;
    }
    try {
      return defaultNamingForBase(baseDb);
    } catch {
      return null;
    }
  }, [baseDb]);

  // Live connection probe once typing settles: surfaces an unreachable server, a
  // role that can't CREATE DATABASE, and bundled-tools compatibility warnings
  // (server newer than our pg_dump/pg_restore) before the user hits Create.
  const [connectionCheck, setConnectionCheck] = useState<TestConnectionResult | null>(null);
  const [checkingConnection, setCheckingConnection] = useState(false);
  useEffect(() => {
    setConnectionCheck(null);
    setCheckingConnection(false);
    if (!dbNameFromConnectionString(connection)) {
      return;
    }
    let stale = false;
    const timer = setTimeout(async () => {
      setCheckingConnection(true);
      const result = await window.api.projects.testConnection(connection);
      if (!stale) {
        setConnectionCheck(result);
        setCheckingConnection(false);
      }
    }, 700);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [connection]);

  const browse = async () => {
    const pick = await window.api.pickRepoDir();
    if (!pick) {
      return;
    }
    setRepo(pick);
    setName((current) => current || pick.defaultName);
  };

  const runSnapshot = async (projectId: string) => {
    setLastLog(null);
    setPhase({ step: "snapshotting", projectId });
    const handle = window.api.runAction(projectId, { kind: "refresh" }, (event) => {
      if (event.type === "log") {
        setLastLog(event.data);
      }
    });
    cancelRef.current = handle.cancel;
    try {
      // done resolves with the outcome, failure/cancel message included (the streamed
      // events are display-only); only IPC-level errors reject.
      const result = await handle.done;
      if (result.code === 0) {
        onComplete(projectId);
        return;
      }
      setPhase({ step: "snapshotFailed", projectId, error: result.error ?? "snapshot refresh failed" });
    } catch (err) {
      setPhase({ step: "snapshotFailed", projectId, error: err instanceof Error ? err.message : "snapshot refresh failed" });
    } finally {
      cancelRef.current = null;
    }
  };

  const create = async () => {
    if (!(repo && naming)) {
      return;
    }
    setPhase({ step: "testing" });
    const test = await window.api.projects.testConnection(connection);
    if (!test.ok) {
      setPhase({ step: "form", error: test.error ?? "connection failed" });
      return;
    }
    setPhase({ step: "creating" });
    let projectId: string;
    try {
      const project = await window.api.projects.add({
        name: name.trim(),
        repoDir: repo.path,
        baseConnectionString: connection,
        naming,
        // Either signal picks Prisma: the fresh probe of the base DB (not the possibly
        // stale debounced one) or the repo's prisma/migrations directory.
        migration:
          test.detectedMigration === "prisma" || repo.hasPrismaMigrations
            ? { type: "prisma", migrationsPath: "prisma/migrations" }
            : { type: "none" },
        injection: DEFAULT_INJECTION,
        provisioning: DEFAULT_PROVISIONING,
      });
      projectId = project.id;
    } catch (err) {
      setPhase({ step: "form", error: err instanceof Error ? err.message : "failed to create project" });
      return;
    }
    // App's [activeId] effect hasn't fired (it still sees zero projects), so point the
    // tray + topology poll at the new project explicitly before the snapshot streams.
    // Non-fatal on failure: the project already exists (going back to the form would
    // invite a duplicate create), and App re-points the poll via onComplete anyway.
    await window.api.projects.setActive(projectId).catch(() => {});
    await runSnapshot(projectId);
  };

  const canCreate = Boolean(name.trim() && repo?.isGitRepo && naming) && phase.step === "form";

  return (
    <div className="relative flex h-screen flex-col overflow-hidden bg-bg text-text">
      {/* Flicker is the form-phase aesthetic; freeze it the moment work starts (testing /
          creating / the entire snapshot stream / the failure card) so the initial dump
          doesn't compete with a 60fps canvas. */}
      <FlickeringGrid className="pointer-events-none absolute inset-0" paused={phase.step !== "form"} />
      {/* Keeps the frameless window draggable; anything under it can't be clicked, so the card stays padded away (py-14). */}
      <div className="app-drag absolute inset-x-0 top-0 z-10 h-14" />
      <div className="relative z-10 flex flex-1 items-center justify-center overflow-y-auto px-8 py-14">
        <div className="w-full max-w-md rounded-2xl border border-line bg-panel p-8 shadow-[0_25px_100px_25px_rgba(0,0,0,0.65)]">
          <div
            className={cn("flex size-14 items-center justify-center rounded-2xl bg-panel-2 text-green", phase.step === "form" && "mx-auto")}
          >
            <LayersIcon className="size-7" />
          </div>
          {phase.step === "form" ? (
            <>
              <h1 className="mt-4 text-center font-semibold text-lg">{title}</h1>
              <p className="mt-1 text-center text-muted text-sm">Branch your database the way you branch code.</p>
              <div className="mt-8 flex flex-col gap-3">
                <Field label="Project name">
                  <input className={inputClass} onChange={(e) => setName(e.target.value)} placeholder="My App" value={name} />
                </Field>
                <Field label="Repository directory">
                  <div className="flex gap-2">
                    <input
                      className={cn(inputClass, "min-w-0 flex-1")}
                      placeholder="Choose your repo folder"
                      readOnly
                      value={repo?.path ?? ""}
                    />
                    <Button onClick={browse} variant="outline">
                      Browse…
                    </Button>
                  </div>
                  {repo && !repo.isGitRepo ? <span className="text-red text-xs">Not a git repository — choose the repo root.</span> : null}
                </Field>
                <Field hint="Stored encrypted in the OS keychain." label="Connection string">
                  <div className="relative">
                    <input
                      className={cn(inputClass, "w-full pr-8")}
                      onChange={(e) => setConnection(e.target.value)}
                      placeholder="postgres://postgres:postgres@localhost:5432/myapp_development"
                      value={connection}
                    />
                    {checkingConnection ? (
                      <RefreshIcon className="absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 animate-spin text-muted" />
                    ) : connectionCheck?.ok ? (
                      <CircleCheckIcon className="absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 text-green" />
                    ) : null}
                  </div>
                  {connection && !naming ? (
                    <span className="text-red text-xs">
                      Enter a postgres:// URL whose database name uses only letters, digits, and underscores.
                    </span>
                  ) : connectionCheck && !connectionCheck.ok ? (
                    <span className="text-red text-xs">✕ {connectionCheck.error}</span>
                  ) : connectionCheck?.warning ? (
                    <span className="rounded-lg border border-amber/30 bg-amber-soft px-3 py-2 text-amber text-xs">
                      {connectionCheck.warning}
                    </span>
                  ) : null}
                </Field>
                <div className="rounded-lg border border-line bg-panel-2 p-3">
                  <p className="text-muted text-xs">You'll get</p>
                  <dl className="mt-2 flex flex-col gap-1 text-xs">
                    <div className="flex gap-3">
                      <dt className="w-20 shrink-0 text-muted">base</dt>
                      <dd className="truncate font-mono text-text">{naming?.baseDbName ?? "—"}</dd>
                    </div>
                    <div className="flex gap-3">
                      <dt className="w-20 shrink-0 text-muted">snapshot</dt>
                      <dd className="truncate font-mono text-text">{naming?.snapshotDbName ?? "—"}</dd>
                    </div>
                    <div className="flex gap-3">
                      <dt className="w-20 shrink-0 text-muted">branches</dt>
                      <dd className="truncate font-mono text-text">{naming ? `${naming.devDbPrefix}<slug>` : "—"}</dd>
                    </div>
                    <div className="flex gap-3">
                      <dt className="w-20 shrink-0 text-muted">env</dt>
                      <dd className="truncate font-mono text-text">.env.local · DATABASE_URL</dd>
                    </div>
                    <div className="flex gap-3">
                      <dt className="w-20 shrink-0 text-muted">migrations</dt>
                      <dd className="truncate font-mono text-text">
                        {connectionCheck?.detectedMigration === "prisma" || repo?.hasPrismaMigrations
                          ? "Prisma"
                          : connectionCheck?.detectedMigration === "none"
                            ? "none detected"
                            : "—"}
                      </dd>
                    </div>
                  </dl>
                </div>
                {phase.error ? (
                  <p className="rounded-lg border border-red/30 bg-red-soft px-3 py-2 text-red text-xs">{phase.error}</p>
                ) : null}
                <div className="flex gap-2">
                  {onCancel ? (
                    <Button className="flex-1" onClick={onCancel} variant="outline">
                      Cancel
                    </Button>
                  ) : null}
                  <Button className="flex-1" disabled={!canCreate} onClick={create} variant="default">
                    Create project
                  </Button>
                </div>
              </div>
            </>
          ) : (
            <>
              <h1 className="mt-4 font-semibold text-lg">Setting up {name.trim()}…</h1>
              <div className="mt-5 flex flex-col gap-2.5">
                <ChecklistRow
                  label={phase.step === "testing" ? "Verifying connection…" : "Connection verified"}
                  state={phase.step === "testing" ? "active" : "done"}
                />
                <ChecklistRow
                  label={phase.step === "creating" ? "Creating project…" : phase.step === "testing" ? "Create project" : "Project created"}
                  state={phase.step === "creating" ? "active" : phase.step === "testing" ? "pending" : "done"}
                />
                <ChecklistRow
                  label={
                    phase.step === "snapshotting"
                      ? "Creating snapshot…"
                      : phase.step === "snapshotFailed"
                        ? "Snapshot failed"
                        : "Create snapshot"
                  }
                  state={phase.step === "snapshotting" ? "active" : phase.step === "snapshotFailed" ? "failed" : "pending"}
                />
                {phase.step === "snapshotting" ? (
                  <>
                    {lastLog ? <p className="truncate pl-6 font-mono text-faint text-xs">{lastLog}</p> : null}
                    <Button className="mt-2 self-start" onClick={() => cancelRef.current?.()} variant="ghost">
                      Cancel
                    </Button>
                  </>
                ) : null}
                {phase.step === "snapshotFailed" ? (
                  <>
                    <p className="rounded-lg border border-red/30 bg-red-soft px-3 py-2 text-red text-xs">{phase.error}</p>
                    <div className="mt-2 flex gap-2">
                      <Button onClick={() => runSnapshot(phase.projectId)} variant="default">
                        Retry
                      </Button>
                      <Button onClick={() => onComplete(phase.projectId)} variant="outline">
                        Continue to dashboard
                      </Button>
                    </div>
                  </>
                ) : null}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function ChecklistRow({ label, state }: { label: string; state: "active" | "done" | "failed" | "pending" }) {
  return (
    <div className="flex items-center gap-2 text-sm">
      {state === "done" ? (
        <CheckIcon className="size-4 text-green" />
      ) : state === "active" ? (
        <RefreshIcon className="size-4 animate-spin text-muted" />
      ) : state === "failed" ? (
        <span className="w-4 text-center text-red">✕</span>
      ) : (
        <span className="w-4 text-center text-faint">◌</span>
      )}
      <span className={cn(state === "pending" && "text-faint", state === "failed" && "text-red")}>{label}</span>
    </div>
  );
}

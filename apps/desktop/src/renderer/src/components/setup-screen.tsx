/**
 * Full-window project-creation experience: a FlickeringGrid backdrop with a centered
 * card asking only for name, repo directory, and connection string. Everything else is
 * derived — naming via core's defaultNamingForBase, the migration adapter from the
 * picked repo and/or the base DB probe. Create tests the connection, adds the project,
 * and hands off via onComplete — the route then lands on the new project's topology with
 * a `?fresh` flag that kicks the first snapshot refresh, so the user watches it build
 * (pending snapshot node + live log) instead of on a blocking screen. Serves both
 * first-run (zero projects → /setup) and the sidebar's "Add project" (/add, which passes
 * `title` + `onCancel`).
 *
 * Deliberately adds the project via `window.api` directly rather than the projects
 * context's mutators: it owns the whole test-then-create flow and only hands the new id
 * to onComplete, which reloads the shared list before navigating.
 */
import { DEFAULT_INJECTION } from "@pg-worktrees/core/injection-settings";
import { dbNameFromConnectionString, defaultNamingForBase } from "@pg-worktrees/core/worktree-naming";
import type { RepoDirPick, TestConnectionResult } from "@shared/domain";
import { DEFAULT_PROVISIONING } from "@shared/domain";
import { useEffect, useMemo, useState } from "react";
import { FlickeringGrid } from "./flickering-grid";
import { CircleCheckIcon, LayersIcon, RefreshIcon } from "./icons";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import { Field } from "./ui/field";
import { Input } from "./ui/input";
import { Notice } from "./ui/notice";
import { SectionHeader } from "./ui/section-header";

type SetupPhase = { step: "form"; error: string | null } | { step: "submitting" };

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

  const create = async () => {
    if (!(repo && naming)) {
      return;
    }
    setPhase({ step: "submitting" });
    const test = await window.api.projects.testConnection(connection);
    if (!test.ok) {
      setPhase({ step: "form", error: test.error ?? "connection failed" });
      return;
    }
    let projectId: string;
    try {
      const project = await window.api.projects.add({
        name: name.trim(),
        repoDir: repo.path,
        baseConnectionString: connection,
        naming,
        // Either signal picks Prisma: the fresh probe of the base DB (not the possibly
        // stale debounced one) or a migrations dir found in the repo — whose real
        // location wins over the conventional default.
        migration:
          test.detectedMigration === "prisma" || repo.prismaMigrationsPath
            ? { type: "prisma", migrationsPath: repo.prismaMigrationsPath ?? "prisma/migrations" }
            : { type: "none" },
        injection: DEFAULT_INJECTION,
        provisioning: DEFAULT_PROVISIONING,
      });
      projectId = project.id;
    } catch (err) {
      setPhase({ step: "form", error: err instanceof Error ? err.message : "failed to create project" });
      return;
    }
    // Point the tray + topology poll at the new project up front, before onComplete
    // reloads the list and navigates. Non-fatal on failure: the project already exists
    // (going back to the form would invite a duplicate create), and the topology route
    // re-points the poll via its own setActive effect once it mounts.
    await window.api.projects.setActive(projectId).catch(() => {});
    onComplete(projectId);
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
        <Card className="w-full max-w-md p-8 shadow-[0_25px_100px_25px_rgba(0,0,0,0.65)]" variant="shell">
          <div className="mx-auto flex size-14 items-center justify-center rounded-2xl bg-panel-2 text-green">
            <LayersIcon className="size-7" />
          </div>
          <SectionHeader align="center" className="mt-4" description="Branch your database the way you branch code." title={title} />
          <div className="mt-8 flex flex-col gap-3">
            <Field label="Project name">
              <Input onChange={(e) => setName(e.target.value)} placeholder="My App" value={name} />
            </Field>
            <Field
              error={repo && !repo.isGitRepo ? "Not a git repository — choose the repo root." : undefined}
              label="Repository directory"
            >
              <div className="flex gap-2">
                <Input className="min-w-0 flex-1" placeholder="Choose your repo folder" readOnly value={repo?.path ?? ""} />
                <Button onClick={browse} variant="outline">
                  Browse…
                </Button>
              </div>
            </Field>
            <Field
              error={
                connection && !naming
                  ? "Enter a postgres:// URL whose database name uses only letters, digits, and underscores."
                  : connectionCheck && !connectionCheck.ok
                    ? `✕ ${connectionCheck.error}`
                    : undefined
              }
              hint="Stored encrypted in the OS keychain."
              label="Connection string"
            >
              <div className="relative">
                <Input
                  className="w-full pr-8"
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
              {connectionCheck?.ok && connectionCheck.warning ? <Notice tone="amber">{connectionCheck.warning}</Notice> : null}
            </Field>
            <Card variant="inset">
              <p className="text-muted text-xs">You'll get</p>
              <dl className="flex flex-col gap-1 text-xs">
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
                    {repo?.prismaMigrationsPath
                      ? `Prisma · ${repo.prismaMigrationsPath}`
                      : connectionCheck?.detectedMigration === "prisma"
                        ? "Prisma"
                        : connectionCheck?.detectedMigration === "none"
                          ? "none detected"
                          : "—"}
                  </dd>
                </div>
              </dl>
            </Card>
            {phase.step === "form" && phase.error ? <Notice tone="red">{phase.error}</Notice> : null}
            <div className="flex gap-2">
              {onCancel ? (
                <Button className="flex-1" onClick={onCancel} variant="outline">
                  Cancel
                </Button>
              ) : null}
              <Button className="flex-1" disabled={!canCreate} onClick={create} variant="default">
                {phase.step === "submitting" ? "Creating…" : "Create project"}
              </Button>
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}

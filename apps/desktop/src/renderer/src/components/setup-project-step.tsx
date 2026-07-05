/**
 * Step 1 of the onboarding wizard: the project-creation form (name, repo directory,
 * connection string with a Test button) plus the core-derived "You'll get" preview. Continue
 * creates the project (or, when the wizard passes an existingProjectId because the user
 * stepped Back to this form, updates it — never a duplicate) and hands its id + name up via
 * `onCreated`. Renders only the card's inner content — the wizard owns the shell, the
 * FlickeringGrid backdrop, the step rail, and the surrounding Card, and keeps this form
 * mounted (hidden) past step 1 so its input survives a Back.
 *
 * Talks to `window.api` directly (not the projects context) because it owns the whole
 * test-then-create/update flow and only hands the id/name onward.
 */
import { DEFAULT_INJECTION } from "@pg-worktrees/core/injection-settings";
import { dbNameFromConnectionString, defaultNamingForBase } from "@pg-worktrees/core/worktree-naming";
import type { ProjectInput, RepoDirPick, TestConnectionResult } from "@shared/domain";
import { DEFAULT_PROVISIONING } from "@shared/domain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CircleCheckIcon, LayersIcon, RefreshIcon } from "./icons";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import { Field } from "./ui/field";
import { Input, InputGroup } from "./ui/input";
import { Notice } from "./ui/notice";

type FormPhase = { step: "form"; error: string | null } | { step: "submitting" };

export function SetupProjectStep({
  onCreated,
  onCancel,
  existingProjectId,
  title,
}: {
  /** Fired after the project exists and is active; the wizard takes it from here. */
  onCreated: (projectId: string, projectName: string) => Promise<void> | void;
  /** When present (the "Add project" flow), renders a Cancel button. */
  onCancel?: () => void;
  /** Non-null when the project already exists (the user stepped Back here) → update, not add. */
  existingProjectId: string | null;
  title: string;
}) {
  const [phase, setPhase] = useState<FormPhase>({ step: "form", error: null });
  const [name, setName] = useState("");
  // The basename we last auto-filled the name with; re-picking the repo replaces it unless the
  // user has renamed the project (so it no longer matches this).
  const autoFilledName = useRef("");
  const [repo, setRepo] = useState<RepoDirPick | null>(null);
  const [connection, setConnection] = useState("");
  // The last value we auto-filled from a repo's env files. Re-picking the repo re-runs detection
  // and replaces it, but a value the user hand-edited (so it no longer matches this) is left alone.
  const autoFilledConnection = useRef("");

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

  // The connection probe surfaces an unreachable server, a role that can't CREATE DATABASE,
  // and bundled-tools compatibility warnings (server newer than our pg_dump/pg_restore). The
  // Test button, the input's onBlur, the debounced auto-test, and `create` all run this same call.
  const [connectionCheck, setConnectionCheck] = useState<TestConnectionResult | null>(null);
  const [checkingConnection, setCheckingConnection] = useState(false);
  const testSeq = useRef(0);
  const runTest = useCallback(async () => {
    if (!dbNameFromConnectionString(connection)) {
      return;
    }
    const seq = ++testSeq.current;
    setCheckingConnection(true);
    const result = await window.api.projects.testConnection(connection);
    if (seq === testSeq.current) {
      setConnectionCheck(result);
      setCheckingConnection(false);
    }
  }, [connection]);

  // A changed string invalidates any prior/in-flight result, then — once it parses — auto-runs the
  // test so results appear without pressing Test (debounced so typing doesn't hammer the server).
  // Browse's auto-fill flows through here too; onBlur and the Test button probe immediately.
  useEffect(() => {
    setConnectionCheck(null);
    setCheckingConnection(false);
    testSeq.current++;
    if (!dbNameFromConnectionString(connection)) {
      return;
    }
    const timer = setTimeout(() => runTest(), 500);
    return () => clearTimeout(timer);
  }, [connection, runTest]);

  const browse = async () => {
    const pick = await window.api.pickRepoDir();
    if (!pick) {
      return;
    }
    setRepo(pick);
    // Update the name to the new repo's basename when it's empty or still the previous auto-fill —
    // never clobber a name the user typed.
    if (name === "" || name === autoFilledName.current) {
      autoFilledName.current = pick.defaultName;
      setName(pick.defaultName);
    }
    // Re-run the env-file lookup for the newly chosen repo. Replace the field when it's empty or
    // still holds our previous auto-fill (untouched) — never clobber what the user typed by hand.
    const detected = pick.detectedConnection ?? "";
    if (connection === "" || connection === autoFilledConnection.current) {
      autoFilledConnection.current = detected;
      setConnection(detected);
    }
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
    const trimmedName = name.trim();
    const input: ProjectInput = {
      name: trimmedName,
      repoDir: repo.path,
      baseConnectionString: connection,
      naming,
      // Either signal picks Prisma: the fresh probe of the base DB (not the possibly stale
      // debounced one) or a migrations dir found in the repo — whose real location wins over
      // the conventional default.
      migration:
        test.detectedMigration === "prisma" || repo.prismaMigrationsPath
          ? { type: "prisma", migrationsPath: repo.prismaMigrationsPath ?? "prisma/migrations" }
          : { type: "none" },
      injection: DEFAULT_INJECTION,
      provisioning: DEFAULT_PROVISIONING,
    };
    try {
      let projectId: string;
      if (existingProjectId) {
        // Stepping Back and continuing again: update the same project, never a duplicate.
        await window.api.projects.update(existingProjectId, input);
        projectId = existingProjectId;
      } else {
        const project = await window.api.projects.add(input);
        projectId = project.id;
        // Point the tray + topology poll at the new project (add only; on update it's already active).
        await window.api.projects.setActive(projectId).catch(() => {});
      }
      await onCreated(projectId, trimmedName);
      // Reset so a later Back → re-Continue can submit again (this form stays mounted, just hidden).
      setPhase({ step: "form", error: null });
    } catch (err) {
      setPhase({ step: "form", error: err instanceof Error ? err.message : "failed to save project" });
    }
  };

  const canContinue = Boolean(name.trim() && repo?.isGitRepo && naming) && phase.step === "form";

  return (
    <>
      <div className="mx-auto flex size-14 items-center justify-center rounded-2xl bg-panel-2 text-green">
        <LayersIcon className="size-7" />
      </div>
      <div className="mt-4 text-center">
        <h1 className="font-semibold text-text text-xl">{title}</h1>
        <p className="mt-1 text-muted text-sm">Branch your database the way you branch code.</p>
      </div>
      <div className="mt-8 flex flex-col gap-3">
        <Field error={repo && !repo.isGitRepo ? "Not a git repository — choose the repo root." : undefined} label="Project directory">
          <InputGroup>
            <Input placeholder="Choose your repo folder" readOnly value={repo?.path ?? ""} variant="bare" />
            <button
              className="flex shrink-0 cursor-pointer items-center border-line border-l px-3 font-mono text-text text-xs hover:bg-panel-2"
              onClick={browse}
              type="button"
            >
              Browse
            </button>
          </InputGroup>
        </Field>
        <Field label="Project name">
          <Input onChange={(e) => setName(e.target.value)} placeholder="My App" value={name} />
        </Field>
        <Field
          error={
            connection && !naming
              ? "Enter a postgres:// URL whose database name uses only letters, digits, and underscores."
              : connectionCheck && !connectionCheck.ok
                ? `✕ ${connectionCheck.error}`
                : undefined
          }
          label="Connection string"
        >
          <InputGroup>
            <Input
              onBlur={() => runTest()}
              onChange={(e) => setConnection(e.target.value)}
              placeholder="postgres://postgres:postgres@localhost:5432/myapp_development"
              value={connection}
              variant="bare"
            />
            {checkingConnection ? (
              <RefreshIcon className="mr-1.5 size-3.5 shrink-0 animate-spin self-center text-muted" />
            ) : connectionCheck?.ok ? (
              <CircleCheckIcon className="mr-1.5 size-3.5 shrink-0 self-center text-green" />
            ) : null}
            <button
              className="flex shrink-0 cursor-pointer items-center border-line border-l px-3 font-mono text-text text-xs hover:bg-panel-2 disabled:cursor-not-allowed disabled:opacity-40"
              disabled={!baseDb || checkingConnection}
              onClick={() => runTest()}
              type="button"
            >
              Test
            </button>
          </InputGroup>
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
          <Button className="flex-1" disabled={!canContinue} onClick={create} variant="default">
            {phase.step === "submitting" ? (existingProjectId ? "Saving…" : "Creating…") : "Continue"}
          </Button>
        </div>
      </div>
    </>
  );
}

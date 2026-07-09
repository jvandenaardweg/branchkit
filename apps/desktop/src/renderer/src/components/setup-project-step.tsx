/**
 * Step 1 of the onboarding wizard: the project-creation form (name, repo directory,
 * connection string with a Test button) plus the core-derived "You'll get" preview. Continue
 * creates the project (or, when the wizard passes an existingProjectId because the user
 * stepped Back to this form, updates it — never a duplicate) and hands its id + name up via
 * `onCreated`. Renders only the card's inner content — the wizard owns the shell, the
 * FlickeringGrid backdrop, the step rail, and the surrounding Card, and keeps this form
 * mounted (hidden) past step 1 so its input survives a Back.
 *
 * Field validity (Continue enabled) comes from the renderer-local setupProjectSchema via a
 * react-hook-form resolver, which reuses the same core helpers the preview does. Runtime
 * outcomes that aren't schema rules — the async connection probe and the add/update result —
 * stay imperative: a failing Test blocks Continue, and submit failures go to the form's root
 * error — connection failures there carry a "Check again" retry, since nothing else re-probes
 * when the database comes back.
 *
 * Talks to `window.api` directly (not the projects context) because it owns the whole
 * test-then-create/update flow and only hands the id/name onward.
 */
import { zodResolver } from "@hookform/resolvers/zod";
import { DEFAULT_INJECTION } from "@pg-worktrees/core/injection-settings";
import { dbNameFromConnectionString, defaultNamingForBase } from "@pg-worktrees/core/worktree-naming";
import { Button } from "@pg-worktrees/ui/components/button";
import { Card } from "@pg-worktrees/ui/components/card";
import { Input } from "@pg-worktrees/ui/components/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@pg-worktrees/ui/components/input-group";
import { Field } from "@pg-worktrees/ui/components/labeled-field";
import { Notice } from "@pg-worktrees/ui/components/notice";
import type { ProjectInput, TestConnectionResult } from "@shared/domain";
import { DEFAULT_PROVISIONING } from "@shared/domain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useController, useForm } from "react-hook-form";

import { useProjectsContext } from "../hooks/projects-context";
import { type SetupProjectValues, setupProjectSchema } from "../lib/setup-project-schema";
import { CircleCheckIcon, RefreshIcon, XIcon } from "./icons";
import { SetupStepIcon } from "./setup-step-icon";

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
  const { watch, setValue, handleSubmit, setError, clearErrors, trigger, formState, control } = useForm<SetupProjectValues>({
    resolver: zodResolver(setupProjectSchema),
    defaultValues: { name: "", repo: null, connection: "" },
    mode: "onTouched",
  });
  const name = watch("name");
  const repo = watch("repo");
  const connection = watch("connection");
  // Register the typed fields with the form so RHF's shouldFocusError can focus the first
  // invalid one on submit; onChange still flows through setValue (the browse auto-fill relies on it).
  const { field: nameControl } = useController({ control, name: "name" });
  const { field: connectionControl } = useController({ control, name: "connection" });

  // Refuse a directory already managed by another project — a second project on the same repo
  // would derive the same database names and stomp the first. Editing (existingProjectId) skips
  // its own row. Compare paths with a trailing slash normalised away.
  const { projects } = useProjectsContext();
  const duplicateProject = useMemo(() => {
    if (!repo) {
      return null;
    }
    const normalize = (p: string) => p.replace(/\/+$/, "");
    const target = normalize(repo.path);
    return projects.find((p) => p.id !== existingProjectId && normalize(p.repoDir) === target) ?? null;
  }, [projects, repo, existingProjectId]);

  // The basename / env-file value we last auto-filled with; re-picking the repo replaces
  // them unless the user has since edited the field (so it no longer matches these).
  const autoFilledName = useRef("");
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
  const runTest = useCallback(async (): Promise<TestConnectionResult | null> => {
    if (!dbNameFromConnectionString(connection)) {
      return null;
    }
    const seq = ++testSeq.current;
    setCheckingConnection(true);
    const result = await window.api.projects.testConnection(connection);
    if (seq !== testSeq.current) {
      // The connection string changed while probing — a newer run owns the state now.
      return null;
    }
    setConnectionCheck(result);
    setCheckingConnection(false);
    return result;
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
    setValue("repo", pick, { shouldValidate: true });
    // Update the name to the new repo's basename when it's empty or still the previous auto-fill —
    // never clobber a name the user typed.
    if (name === "" || name === autoFilledName.current) {
      autoFilledName.current = pick.defaultName;
      setValue("name", pick.defaultName, { shouldValidate: true });
    }
    // Re-run the env-file lookup for the newly chosen repo. Replace the field when it's empty or
    // still holds our previous auto-fill (untouched) — never clobber what the user typed by hand.
    const detected = pick.detectedConnection ?? "";
    if (connection === "" || connection === autoFilledConnection.current) {
      autoFilledConnection.current = detected;
      setValue("connection", detected, { shouldValidate: true });
    }
  };

  const create = async (values: SetupProjectValues) => {
    // Guarded by the schema (Continue is disabled until both are set); the checks satisfy TS.
    if (!(values.repo && naming)) {
      return;
    }
    // Enter can submit even while the button is disabled — re-block a duplicate directory here.
    if (duplicateProject) {
      return;
    }
    clearErrors("root");
    const test = await window.api.projects.testConnection(values.connection);
    if (!test.ok) {
      // Typed "connection" so the error notice offers Check again — nothing else re-runs
      // this probe when the database comes back (the auto-test only fires on string changes).
      setError("root", { type: "connection", message: test.error ?? "connection failed" });
      return;
    }
    const trimmedName = values.name.trim();
    const input: ProjectInput = {
      name: trimmedName,
      repoDir: values.repo.path,
      baseConnectionString: values.connection,
      naming,
      // Prisma signals win first (the fresh probe of the base DB — not the possibly stale
      // debounced one — or a migrations dir found in the repo, whose real location wins over
      // the conventional default), then Drizzle signals, else no adapter.
      migration:
        test.detectedMigration === "prisma" || values.repo.prismaMigrationsPath
          ? { type: "prisma", migrationsPath: values.repo.prismaMigrationsPath ?? "prisma/migrations" }
          : test.detectedMigration === "drizzle" || values.repo.drizzleMigrationsPath
            ? { type: "drizzle", migrationsPath: values.repo.drizzleMigrationsPath ?? "drizzle" }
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
    } catch (err) {
      setError("root", { message: err instanceof Error ? err.message : "failed to save project" });
    }
  };

  // Check again on the connection root error: re-probe and clear (or refresh) the error,
  // so restarting the database doesn't leave a stale failure on screen.
  const retryConnection = async () => {
    const result = await runTest();
    if (!result) {
      return;
    }
    if (result.ok) {
      clearErrors("root");
      // setError forced isValid to false and clearErrors doesn't recompute it — re-validate
      // so Continue re-enables without requiring a field edit.
      await trigger();
    } else {
      setError("root", { type: "connection", message: result.error ?? "connection failed" });
    }
  };

  const canContinue = formState.isValid && !formState.isSubmitting && !duplicateProject;
  const rootError = formState.errors.root;

  return (
    <form onSubmit={handleSubmit(create)}>
      <SetupStepIcon step="project" />
      <div className="mt-4 text-center">
        <h1 className="font-semibold text-foreground text-xl">{title}</h1>
        <p className="mt-1 text-muted-foreground text-sm">Branch your database the way you branch code.</p>
      </div>
      <div className="mt-8 flex flex-col gap-3">
        <Field
          error={
            duplicateProject
              ? `Already used by project “${duplicateProject.name}”. Pick a different directory.`
              : repo && !repo.isGitRepo
                ? "Not a git repository — choose the repo root."
                : undefined
          }
          label="Project directory"
        >
          <InputGroup>
            <InputGroupInput placeholder="Choose your repo folder" readOnly value={repo?.path ?? ""} />
            <InputGroupAddon align="inline-end">
              <InputGroupButton onClick={browse}>Browse</InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </Field>
        <Field label="Project name">
          <Input
            onBlur={nameControl.onBlur}
            onChange={(e) => setValue("name", e.target.value, { shouldValidate: true })}
            placeholder="My App"
            ref={nameControl.ref}
            value={name}
          />
        </Field>
        <Field
          error={
            connection && !naming ? (
              "Enter a postgres:// URL whose database name uses only letters, digits, and underscores."
            ) : connectionCheck && !connectionCheck.ok ? (
              <span className="inline-flex items-center gap-1">
                <XIcon aria-hidden className="size-3.5 shrink-0" />
                {connectionCheck.error}
              </span>
            ) : undefined
          }
          label="Connection string"
        >
          <InputGroup>
            <InputGroupInput
              autoCapitalize="off"
              autoComplete="off"
              autoCorrect="off"
              onBlur={() => {
                connectionControl.onBlur();
                runTest();
              }}
              onChange={(e) => setValue("connection", e.target.value, { shouldValidate: true })}
              placeholder="postgres://postgres:postgres@localhost:5432/myapp_development"
              ref={connectionControl.ref}
              spellCheck={false}
              value={connection}
            />
            <InputGroupAddon align="inline-end">
              {checkingConnection ? (
                <RefreshIcon className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
              ) : connectionCheck?.ok ? (
                <CircleCheckIcon className="size-3.5 shrink-0 text-green" />
              ) : null}
              <InputGroupButton disabled={!baseDb || checkingConnection} onClick={() => runTest()}>
                Test
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
          {connectionCheck?.ok && connectionCheck.warning ? <Notice tone="amber">{connectionCheck.warning}</Notice> : null}
        </Field>
        <Card variant="inset">
          <p className="text-muted-foreground text-xs">You'll get</p>
          <dl className="flex flex-col gap-1 text-xs">
            <div className="flex gap-3">
              <dt className="w-20 shrink-0 text-muted-foreground">base</dt>
              <dd className="truncate font-mono text-foreground">{naming?.baseDbName ?? "—"}</dd>
            </div>
            <div className="flex gap-3">
              <dt className="w-20 shrink-0 text-muted-foreground">snapshot</dt>
              <dd className="truncate font-mono text-foreground">{naming?.snapshotDbName ?? "—"}</dd>
            </div>
            <div className="flex gap-3">
              <dt className="w-20 shrink-0 text-muted-foreground">branches</dt>
              <dd className="truncate font-mono text-foreground">{naming ? `${naming.devDbPrefix}<slug>` : "—"}</dd>
            </div>
            <div className="flex gap-3">
              <dt className="w-20 shrink-0 text-muted-foreground">env</dt>
              <dd className="truncate font-mono text-foreground">auto-detect · DATABASE_URL</dd>
            </div>
            <div className="flex gap-3">
              <dt className="w-20 shrink-0 text-muted-foreground">migrations</dt>
              <dd className="truncate font-mono text-foreground">
                {repo?.prismaMigrationsPath
                  ? `Prisma · ${repo.prismaMigrationsPath}`
                  : connectionCheck?.detectedMigration === "prisma"
                    ? "Prisma"
                    : repo?.drizzleMigrationsPath
                      ? `Drizzle · ${repo.drizzleMigrationsPath}`
                      : connectionCheck?.detectedMigration === "drizzle"
                        ? "Drizzle"
                        : connectionCheck?.detectedMigration === "none"
                          ? "none detected"
                          : "—"}
              </dd>
            </div>
          </dl>
        </Card>
        {rootError?.message ? (
          <Notice className="flex items-center justify-between gap-3" tone="red">
            <span>{rootError.message}</span>
            {rootError.type === "connection" ? (
              <Button disabled={checkingConnection} onClick={retryConnection} size="sm" type="button" variant="outline">
                {checkingConnection ? (
                  <RefreshIcon aria-hidden className="animate-spin motion-reduce:animate-none" data-icon="inline-start" />
                ) : null}
                Check again
              </Button>
            ) : null}
          </Notice>
        ) : null}
        <div className="flex gap-2">
          {onCancel ? (
            <Button className="flex-1" disabled={formState.isSubmitting} onClick={onCancel} type="button" variant="outline">
              Cancel
            </Button>
          ) : null}
          <Button className="flex-1" disabled={!canContinue} type="submit">
            {formState.isSubmitting ? (
              <>
                <RefreshIcon aria-hidden className="size-4 animate-spin motion-reduce:animate-none" data-icon="inline-start" />
                {existingProjectId ? "Saving…" : "Creating…"}
              </>
            ) : (
              "Continue"
            )}
          </Button>
        </div>
      </div>
    </form>
  );
}

import { zodResolver } from "@hookform/resolvers/zod";
import { DEFAULT_INJECTION } from "@pg-worktrees/core/injection-settings";
import { type ProjectInput, projectInputSchema } from "@pg-worktrees/core/project-schema";
import { dbNameFromConnectionString } from "@pg-worktrees/core/worktree-naming";
import type { InjectionFormat, InjectionMode, InjectionPreview, MigrationType, ProjectSummary, TestConnectionResult } from "@shared/domain";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { DeleteProjectSection } from "./delete-project-section";
import { ProjectTabs } from "./project-tabs";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import { Field } from "./ui/field";
import { FormCheckboxField, FormSegmentedControl, FormSelect, FormTextField } from "./ui/form";
import { Input } from "./ui/input";
import { Notice } from "./ui/notice";
import { Page } from "./ui/page";
import { SectionHeader } from "./ui/section-header";
import { Select } from "./ui/select";

interface ProjectFormProps {
  /** The project being edited (creation goes through the setup wizard). */
  initial: ProjectSummary;
  onCancel: () => void;
  onDelete?: (id: string) => Promise<void>;
  /** Renders the General | Integrations tab strip. */
  onOpenIntegrations?: () => void;
  onSubmit: (input: ProjectInput) => Promise<void>;
}

const MIGRATION_OPTIONS: ReadonlyArray<{ label: string; value: MigrationType }> = [
  { label: "Prisma", value: "prisma" },
  { label: "None", value: "none" },
];

const INJECTION_OPTIONS: ReadonlyArray<{ label: string; value: InjectionMode }> = [
  { label: "Write to file", value: "file" },
  { label: "Run a command", value: "command" },
  { label: "Display / copy only", value: "display" },
];

const INJECTION_FORMAT_OPTIONS: ReadonlyArray<{ label: string; value: InjectionFormat }> = [
  { label: "dotenv (KEY=value)", value: "dotenv" },
  { label: "shell (export KEY=value)", value: "shell" },
];

/** Env files offered explicitly in the target-file Select, plus "auto"/"custom" sentinels. */
const KNOWN_TARGET_FILES = [".env.local", ".env", ".env.development.local", ".env.development", ".envrc"] as const;
const TARGET_AUTO = "auto";
const TARGET_CUSTOM = "custom";
const TARGET_OPTIONS: ReadonlyArray<{ label: string; value: string }> = [
  { label: "Auto-detect (recommended)", value: TARGET_AUTO },
  ...KNOWN_TARGET_FILES.map((file) => ({ label: file === ".envrc" ? ".envrc (direnv)" : file, value: file })),
  { label: "Custom…", value: TARGET_CUSTOM },
];

/** ProjectInput-shaped defaults from the edited project. The connection stays blank so a
 * blank submit keeps the stored secret (the schema treats blank as "unchanged"). */
function fromSummary(initial: ProjectSummary): ProjectInput {
  return {
    name: initial.name,
    repoDir: initial.repoDir,
    baseConnectionString: "",
    naming: initial.naming,
    migration: { type: initial.migration.type, migrationsPath: initial.migration.migrationsPath ?? "prisma/migrations" },
    injection: {
      mode: initial.injection.mode,
      targetFile: initial.injection.targetFile ?? DEFAULT_INJECTION.targetFile ?? "",
      key: initial.injection.key ?? DEFAULT_INJECTION.key ?? "",
      // Existing projects predate autoDetect (they carry an explicit targetFile), so a
      // missing flag means "explicit file" — they keep behaving exactly as before.
      autoDetect: initial.injection.autoDetect ?? false,
      format: initial.injection.format ?? "dotenv",
      command: initial.injection.command ?? "",
    },
    provisioning: initial.provisioning,
  };
}

/**
 * Strip the fields that don't apply to the selected injection mode so the stored
 * config matches it (the schema tolerates extras, but the store shouldn't keep them).
 * When auto-detecting, the file + format are resolved per worktree at inject time, so
 * an explicit targetFile/format is dropped too.
 */
function normalizeInjection(injection: ProjectInput["injection"]): ProjectInput["injection"] {
  if (injection.mode === "command") {
    return { mode: "command", command: injection.command, key: injection.key || undefined };
  }
  if (injection.mode === "file") {
    return {
      mode: "file",
      key: injection.key,
      autoDetect: injection.autoDetect ?? false,
      targetFile: injection.autoDetect ? undefined : injection.targetFile,
      format: injection.autoDetect ? undefined : (injection.format ?? "dotenv"),
    };
  }
  return { mode: "display" };
}

/**
 * Neutral inset callout showing the detection dry-run against the primary worktree:
 * which file auto-detect would touch and the exact line it would write. Uses the
 * nested-surface tokens (not a status-toned Notice) — this is information, not a verdict.
 */
function InjectionPreviewCallout({ preview, envKey }: { preview: InjectionPreview | null; envKey: string }) {
  const key = envKey.trim() || "DATABASE_URL";
  return (
    <div className="rounded-lg border border-line bg-panel-2 px-3 py-2 text-xs">
      {preview ? (
        <>
          <div className="text-muted">
            In <span className="text-text">{preview.worktreeName}</span> we'd {preview.willCreate ? "create" : "update"}{" "}
            <span className="font-mono text-text">{preview.targetFile}</span> <span className="text-faint">({preview.format})</span>
          </div>
          <div className="mt-1.5 font-mono text-text">
            {preview.format === "shell" ? `export ${key}=` : `${key}=`}
            <span className="text-faint">…</span>
          </div>
        </>
      ) : (
        <span className="text-muted">Detecting the worktree's env file…</span>
      )}
    </div>
  );
}

export function ProjectForm({ initial, onSubmit, onCancel, onDelete, onOpenIntegrations }: ProjectFormProps) {
  const { control, handleSubmit, watch, setValue, setError, formState } = useForm<ProjectInput>({
    resolver: zodResolver(projectInputSchema),
    defaultValues: fromSummary(initial),
    mode: "onTouched",
  });

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestConnectionResult | null>(null);

  // The base DB is never typed — it is the database in the connection string. Keep the
  // disabled Base-DB field and the validated naming.baseDbName in sync as the connection
  // changes (mirrors the main process's resolveNaming). While blank/invalid, fall back to
  // the name the main process previously derived.
  const connection = watch("baseConnectionString");
  const derivedBaseDb = watch("naming.baseDbName");
  useEffect(() => {
    setValue("naming.baseDbName", dbNameFromConnectionString(connection ?? "") ?? initial.naming.baseDbName);
  }, [connection, setValue, initial.naming.baseDbName]);

  const migrationType = watch("migration.type");
  const injectionMode = watch("injection.mode");
  const injectionKey = watch("injection.key");
  const injectionAutoDetect = watch("injection.autoDetect");
  const injectionTargetFile = watch("injection.targetFile");

  // Live dry-run of auto-detect against the primary worktree, so the hint shows the
  // file it would actually pick (not just the precedence rules). Only while auto-detect
  // is the active file-mode choice; cleared otherwise. Detection is fs-bound, so it runs
  // in main over IPC (the renderer can't scan the worktree).
  const [injectionPreview, setInjectionPreview] = useState<InjectionPreview | null>(null);
  useEffect(() => {
    if (injectionMode !== "file" || !injectionAutoDetect) {
      setInjectionPreview(null);
      return;
    }
    let cancelled = false;
    window.api.projects.previewInjection(initial.id).then(
      (preview) => {
        if (!cancelled) {
          setInjectionPreview(preview);
        }
      },
      () => {
        if (!cancelled) {
          setInjectionPreview(null);
        }
      }
    );
    return () => {
      cancelled = true;
    };
  }, [injectionMode, injectionAutoDetect, initial.id]);

  // The target-file Select drives two fields (autoDetect + targetFile). "custom" is
  // sticky so choosing it keeps the text input open even while the typed path happens
  // to match a known file name.
  const [customTarget, setCustomTarget] = useState(false);
  const targetChoice = injectionAutoDetect
    ? TARGET_AUTO
    : customTarget || !KNOWN_TARGET_FILES.includes(injectionTargetFile as (typeof KNOWN_TARGET_FILES)[number])
      ? TARGET_CUSTOM
      : (injectionTargetFile ?? TARGET_CUSTOM);

  const onTargetChoice = (value: string) => {
    if (value === TARGET_AUTO) {
      setValue("injection.autoDetect", true);
      setCustomTarget(false);
      return;
    }
    setValue("injection.autoDetect", false);
    if (value === TARGET_CUSTOM) {
      setCustomTarget(true);
      return;
    }
    setCustomTarget(false);
    setValue("injection.targetFile", value);
    // Auto-pick the format that matches the file (.envrc is a shell script); still
    // overridable via the format control below.
    setValue("injection.format", value === ".envrc" ? "shell" : "dotenv");
  };

  const test = async () => {
    if (!connection) {
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      setTestResult(await window.api.projects.testConnection(connection));
    } finally {
      setTesting(false);
    }
  };

  const onValid = async (values: ProjectInput) => {
    // Strip the fields that only apply in their branch so the stored config matches the
    // selected mode (the schema tolerates the extras, but the store should not keep them).
    const input: ProjectInput = {
      name: values.name,
      repoDir: values.repoDir,
      baseConnectionString: values.baseConnectionString || undefined,
      naming: values.naming,
      migration: {
        type: values.migration.type,
        migrationsPath: values.migration.type === "prisma" ? values.migration.migrationsPath : undefined,
      },
      injection: normalizeInjection(values.injection),
      provisioning: values.provisioning,
    };
    try {
      await onSubmit(input);
    } catch (err) {
      setError("root", { message: err instanceof Error ? err.message : "failed to save project" });
    }
  };

  return (
    <Page>
      <SectionHeader
        actions={onOpenIntegrations ? <ProjectTabs active="general" onSelect={onOpenIntegrations} /> : undefined}
        description="A project pairs a git repository with the Postgres server that hosts its per-worktree databases."
        title="Edit project"
      />

      <form className="flex flex-col gap-4" onSubmit={handleSubmit(onValid)}>
        <Card>
          <FormTextField control={control} label="Name" name="name" placeholder="My App" />
          <FormTextField
            control={control}
            hint="Absolute path to the git repo whose worktrees this manages."
            label="Repository directory"
            name="repoDir"
            placeholder="/Users/you/Projects/my-app"
          />
          <FormTextField
            control={control}
            hint="Leave blank to keep the stored secret. The role must be able to CREATE DATABASE."
            label="Base connection string"
            name="baseConnectionString"
            placeholder={initial.hasConnection ? "•••••• (stored)" : "postgres://postgres:postgres@localhost:5432/postgres"}
            type="password"
          />
          <div className="flex items-center gap-2">
            <Button disabled={!connection || testing} onClick={test} size="sm" type="button" variant="outline">
              {testing ? "testing…" : "Test connection"}
            </Button>
            {testResult ? <TestResultBadge result={testResult} /> : null}
          </div>
        </Card>

        <Card as="fieldset" legend="Database naming">
          <div className="grid grid-cols-2 gap-3">
            <Field hint="Read from the connection string's database." label="Base DB">
              <Input disabled placeholder="derived from connection string" value={derivedBaseDb ?? ""} />
            </Field>
            <FormTextField control={control} label="Snapshot DB" name="naming.snapshotDbName" />
            <FormTextField control={control} label="Worktree DB prefix" name="naming.devDbPrefix" />
            <FormTextField control={control} label="Backup infix" name="naming.backupInfix" />
          </div>
          {formState.errors.naming?.message ? <Notice tone="red">{formState.errors.naming.message}</Notice> : null}
        </Card>

        <Card as="fieldset" legend="Migrations">
          <FormSelect
            control={control}
            hint="'none' disables drift + the promote guard (promote allowed with a warning)."
            label="Adapter"
            name="migration.type"
            options={MIGRATION_OPTIONS}
          />
          {migrationType === "prisma" ? (
            <FormTextField control={control} hint="Relative to a worktree root." label="Migrations path" name="migration.migrationsPath" />
          ) : null}
        </Card>

        <Card as="fieldset" legend="Connection injection">
          <FormSelect
            control={control}
            hint="How the per-worktree connection string reaches your app after create."
            label="Mode"
            name="injection.mode"
            options={INJECTION_OPTIONS}
          />
          {injectionMode === "file" ? (
            <>
              <div className="grid grid-cols-2 gap-3">
                <Field
                  hint={
                    injectionAutoDetect ? "Resolved per worktree at create time — the preview below is the primary checkout." : undefined
                  }
                  label="Target file"
                >
                  <Select onValueChange={onTargetChoice} options={TARGET_OPTIONS} value={targetChoice} />
                </Field>
                <FormTextField control={control} label="Key" name="injection.key" />
              </div>
              {injectionAutoDetect ? <InjectionPreviewCallout envKey={injectionKey ?? ""} preview={injectionPreview} /> : null}
              {targetChoice === TARGET_CUSTOM ? (
                <FormTextField
                  control={control}
                  hint="Relative to a worktree root."
                  label="Custom file"
                  name="injection.targetFile"
                  placeholder=".env.local"
                />
              ) : null}
              {injectionAutoDetect ? null : (
                <FormSegmentedControl
                  control={control}
                  hint="'shell' writes export KEY=value for a direnv .envrc."
                  label="Format"
                  name="injection.format"
                  options={INJECTION_FORMAT_OPTIONS}
                />
              )}
            </>
          ) : null}
          {injectionMode === "command" ? (
            <FormTextField
              control={control}
              hint="Runs in the worktree with PGWT_DATABASE_URL, PGWT_SHADOW_DATABASE_URL, PGWT_ENV_KEY, and PGWT_WORKTREE_PATH set. Use it to push the connection string into a secret manager or custom writer."
              label="Command"
              name="injection.command"
              placeholder="doppler secrets set DATABASE_URL=$PGWT_DATABASE_URL"
            />
          ) : null}
        </Card>

        <Card as="fieldset" legend="Automatic provisioning">
          <FormCheckboxField
            control={control}
            hint="When the app notices a worktree without a database, it clones one from the snapshot. Backstop for tools without hooks; applies to the active project."
            label="Provision new worktrees automatically"
            name="provisioning.autoEnsure"
          />
          <FormCheckboxField
            control={control}
            hint="Only databases this app cloned; protected databases are never dropped."
            label="Drop databases when their worktree disappears"
            name="provisioning.autoDrop"
          />
          <FormCheckboxField
            control={control}
            hint={`Provisions <name>_shadow and writes SHADOW_${injectionKey || "DATABASE_URL"}, so parallel Prisma migrations never fight over one shadow DB. Requires shadowDatabaseUrl = env("SHADOW_DATABASE_URL") in schema.prisma.`}
            label="Also create a shadow database"
            name="provisioning.shadowDb"
          />
          <FormCheckboxField
            control={control}
            hint="Failures are always notified."
            label="Notify when a database is auto-provisioned"
            name="provisioning.notifyOnSuccess"
          />
        </Card>

        {formState.errors.root?.message ? <Notice tone="red">{formState.errors.root.message}</Notice> : null}

        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            {onDelete ? <DeleteProjectSection baseDbName={initial.naming.baseDbName} onDelete={onDelete} projectId={initial.id} /> : null}
          </div>
          <div className="flex gap-2">
            <Button onClick={onCancel} type="button" variant="ghost">
              Cancel
            </Button>
            <Button disabled={formState.isSubmitting} type="submit" variant="default">
              {formState.isSubmitting ? "saving…" : "Save changes"}
            </Button>
          </div>
        </div>
      </form>
    </Page>
  );
}

function TestResultBadge({ result }: { result: TestConnectionResult }) {
  if (!result.ok) {
    return <span className="text-red text-xs">✕ {result.error}</span>;
  }
  return (
    <span className="text-xs">
      <span className="text-green">
        ✓ {result.serverVersion ? `Postgres ${result.serverVersion}` : "connected"}
        {result.isSuperuser ? " · superuser" : result.canCreateDatabase ? " · can create DB" : ""}
      </span>
      {result.warning ? <span className="text-amber"> · {result.warning}</span> : null}
    </span>
  );
}

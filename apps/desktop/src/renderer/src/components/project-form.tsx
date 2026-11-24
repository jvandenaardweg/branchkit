import { DEFAULT_INJECTION } from "@branchkit/core/injection-settings";
import {
  DEFAULT_DRIZZLE_MIGRATIONS_PATH,
  DEFAULT_PRISMA_MIGRATIONS_PATH,
  type ProjectInput,
  projectInputSchema,
} from "@branchkit/core/project-schema";
import { dbNameFromConnectionString } from "@branchkit/core/worktree-naming";
import { FieldError } from "@branchkit/ui/components/field";
import { Input } from "@branchkit/ui/components/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@branchkit/ui/components/input-group";
import { Notice } from "@branchkit/ui/components/notice";
import { SimpleSelect } from "@branchkit/ui/components/select-simple";
import { zodResolver } from "@hookform/resolvers/zod";
import type {
  DrizzleMigrateStrategy,
  InjectionFormat,
  InjectionMode,
  InjectionPreview,
  PrismaMigrateStrategy,
  ProjectSummary,
  TestConnectionResult,
} from "@shared/domain";
import { useCallback, useEffect, useRef, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";

import { DeleteProjectSection } from "./delete-project-section";
import { BotIcon, BranchIcon, CircleCheckIcon, DatabaseIcon, KeyRoundIcon, MergeIcon, RefreshIcon, Settings2Icon, XIcon } from "./icons";
import { OrmCards } from "./orm-cards";
import { ProjectIntegrationsSection } from "./project-integrations";
import { FormInput, FormPathInput, FormSegmentedControl, FormSelect, FormSwitch } from "./ui/form";
import { type SaveState, SettingRow, SettingsLayout, type SettingsNavItem, SettingsSection } from "./ui/settings-layout";

/** Settings sections, in nav order. The route validates `?section=` against these. */
export const PROJECT_SECTIONS = ["project", "git", "connection", "migrations", "integrations", "env", "provisioning"] as const;
export type ProjectSection = (typeof PROJECT_SECTIONS)[number];

interface ProjectFormProps {
  /** The project being edited (creation goes through the setup wizard). */
  initial: ProjectSummary;
  /** Leaves the settings screen (back to the project's topology). */
  onClose?: () => void;
  onDelete?: (id: string) => Promise<void>;
  onSectionChange: (section: ProjectSection) => void;
  /** Persists a normalized input (autosaved; no navigation). */
  onSubmit: (input: ProjectInput) => Promise<void>;
  /** The visible section, driven by the `?section=` search param. */
  section: ProjectSection;
}

const MIGRATE_STRATEGY_OPTIONS: ReadonlyArray<{ label: string; value: PrismaMigrateStrategy }> = [
  { label: "prisma migrate deploy", value: "migrate-deploy" },
  { label: "prisma migrate dev", value: "migrate-dev" },
  { label: "prisma db push", value: "db-push" },
];

const DRIZZLE_STRATEGY_OPTIONS: ReadonlyArray<{ label: string; value: DrizzleMigrateStrategy }> = [
  { label: "drizzle-kit migrate", value: "migrate" },
  { label: "drizzle-kit push", value: "push" },
];

/** Per-adapter defaults for the flat migrate-strategy/path fields — used both to prefill an
 * existing "none" project (so switching the Adapter cards shows sensible values) and to
 * reset those fields when the user switches adapter. */
const PRISMA_MIGRATION_DEFAULTS = { migrateStrategy: "migrate-deploy", migrationsPath: DEFAULT_PRISMA_MIGRATIONS_PATH } as const;
const DRIZZLE_MIGRATION_DEFAULTS = { migrateStrategy: "migrate", migrationsPath: DEFAULT_DRIZZLE_MIGRATIONS_PATH } as const;

/**
 * `migration` as a flat, non-discriminated shape for the form. RHF's `Path<T>` degrades on
 * union field paths (`migration.migrateStrategy` isn't statically known to exist unless the
 * discriminant narrows first), so the form works on this flat shape and {@link ProjectForm}'s
 * submit handler builds the real {@link ProjectInput} union variant from it.
 */
const migrationFormValuesSchema = z
  .object({
    migrateStrategy: z.string(),
    migrationsPath: z.string(),
    type: z.enum(["prisma", "drizzle", "none"]),
  })
  .superRefine((migration, ctx) => {
    if (migration.type !== "none" && !migration.migrationsPath.trim()) {
      ctx.addIssue({ code: "custom", message: "migrationsPath cannot be blank", path: ["migrationsPath"] });
    }
  });

/** {@link projectInputSchema} with its migration field replaced by the flat form shape above. */
const projectFormSchema = projectInputSchema.extend({ migration: migrationFormValuesSchema });
type ProjectFormValues = z.infer<typeof projectFormSchema>;

const INJECTION_OPTIONS: ReadonlyArray<{ label: string; value: InjectionMode }> = [
  { label: "Write to file", value: "file" },
  { label: "Run a command", value: "command" },
  { label: "Display / copy only", value: "display" },
];

const INJECTION_FORMAT_OPTIONS: ReadonlyArray<{ label: string; value: InjectionFormat }> = [
  { label: "dotenv (KEY=value)", value: "dotenv" },
  { label: "shell (export KEY=value)", value: "shell" },
];

/** Background fetch cadences; string values because Select works on strings — submit maps back to minutes. */
const AUTO_FETCH_OPTIONS: ReadonlyArray<{ label: string; value: string }> = [
  { label: "Off", value: "0" },
  { label: "Every minute", value: "1" },
  { label: "Every 5 minutes", value: "5" },
  { label: "Every 10 minutes", value: "10" },
  { label: "Every 15 minutes", value: "15" },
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

/** ProjectFormValues-shaped defaults from the edited project. The connection stays blank so a
 * blank submit keeps the stored secret (the schema treats blank as "unchanged"). A stored
 * "none" project is prefilled with Prisma's defaults so switching the Adapter cards away
 * from "none" shows sensible values (restores pre-union behavior). */
function fromSummary(initial: ProjectSummary): ProjectFormValues {
  const migration: ProjectFormValues["migration"] =
    initial.migration.type === "prisma"
      ? {
          type: "prisma",
          migrateStrategy: initial.migration.migrateStrategy ?? PRISMA_MIGRATION_DEFAULTS.migrateStrategy,
          migrationsPath: initial.migration.migrationsPath ?? PRISMA_MIGRATION_DEFAULTS.migrationsPath,
        }
      : initial.migration.type === "drizzle"
        ? {
            type: "drizzle",
            migrateStrategy: initial.migration.migrateStrategy ?? DRIZZLE_MIGRATION_DEFAULTS.migrateStrategy,
            migrationsPath: initial.migration.migrationsPath ?? DRIZZLE_MIGRATION_DEFAULTS.migrationsPath,
          }
        : { type: "none", ...PRISMA_MIGRATION_DEFAULTS };
  return {
    name: initial.name,
    repoDir: initial.repoDir,
    baseConnectionString: "",
    naming: initial.naming,
    migration,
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
    autoFetchIntervalMinutes: initial.autoFetchIntervalMinutes,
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
    <div className="rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs">
      {preview ? (
        <>
          <div className="text-muted-foreground">
            In <span className="text-foreground">{preview.worktreeName}</span> we'd {preview.willCreate ? "create" : "update"}{" "}
            <span className="font-mono text-foreground">{preview.targetFile}</span> <span className="text-faint">({preview.format})</span>
          </div>
          <div className="mt-1.5 font-mono text-foreground">
            {preview.format === "shell" ? `export ${key}=` : `${key}=`}
            <span className="text-faint">…</span>
          </div>
        </>
      ) : (
        <span className="text-muted-foreground">Detecting the worktree's env file…</span>
      )}
    </div>
  );
}

export function ProjectForm({ initial, section, onClose, onSectionChange, onSubmit, onDelete }: ProjectFormProps) {
  const { control, handleSubmit, watch, setValue, setError, getValues, formState } = useForm<ProjectFormValues>({
    resolver: zodResolver(projectFormSchema),
    defaultValues: fromSummary(initial),
    mode: "onTouched",
  });

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestConnectionResult | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [remoteUrl, setRemoteUrl] = useState<string | null>(null);

  // The base DB is never typed — it is the database in the connection string. Keep the
  // disabled Base-DB field and the validated naming.baseDbName in sync as the connection
  // changes (mirrors the main process's resolveNaming). While blank/invalid, fall back to
  // the name the main process previously derived.
  const connection = watch("baseConnectionString");
  const derivedBaseDb = watch("naming.baseDbName");
  useEffect(() => {
    setValue("naming.baseDbName", dbNameFromConnectionString(connection ?? "") ?? initial.naming.baseDbName);
  }, [connection, setValue, initial.naming.baseDbName]);

  // Prefill the field with the stored connection string (decrypted in main), so it shows and
  // edits the real value. setValue on baseConnectionString is ignored by the autosave watch,
  // so hydrating on mount never triggers a save.
  useEffect(() => {
    let cancelled = false;
    window.api.projects.connectionString(initial.id).then(
      (value) => {
        if (!cancelled && value) {
          setValue("baseConnectionString", value);
        }
      },
      () => {}
    );
    return () => {
      cancelled = true;
    };
  }, [initial.id, setValue]);

  // The repo's origin remote as a browsable URL, shown disabled under the repository path.
  useEffect(() => {
    let cancelled = false;
    window.api.projects.remoteUrl(initial.id).then(
      (url) => {
        if (!cancelled) {
          setRemoteUrl(url);
        }
      },
      () => {}
    );
    return () => {
      cancelled = true;
    };
  }, [initial.id]);

  const migrationType = watch("migration.type");
  // Reset the flat migrate-strategy/path fields to the new adapter's defaults whenever the
  // user actually switches adapter (not on the initial mount, where they already hold
  // fromSummary's values).
  const previousMigrationType = useRef(migrationType);
  useEffect(() => {
    if (previousMigrationType.current === migrationType) {
      return;
    }
    previousMigrationType.current = migrationType;
    if (migrationType === "prisma") {
      setValue("migration.migrateStrategy", PRISMA_MIGRATION_DEFAULTS.migrateStrategy);
      setValue("migration.migrationsPath", PRISMA_MIGRATION_DEFAULTS.migrationsPath);
    } else if (migrationType === "drizzle") {
      setValue("migration.migrateStrategy", DRIZZLE_MIGRATION_DEFAULTS.migrateStrategy);
      setValue("migration.migrationsPath", DRIZZLE_MIGRATION_DEFAULTS.migrationsPath);
    }
  }, [migrationType, setValue]);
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

  // --- Autosave: debounced per-field persistence replaces an explicit Save button. ---
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedResetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // `commit` validates the whole form and, only when valid, maps to a normalized input
  // and saves; an invalid form keeps its errors (which light the nav dots) and never
  // persists. Recreated each render so it closes over the latest onSubmit — captured in
  // a ref so the stable `scheduleSave` always calls the current one.
  const commit = handleSubmit(
    async (values) => {
      const input: ProjectInput = {
        name: values.name,
        repoDir: values.repoDir,
        baseConnectionString: values.baseConnectionString || undefined,
        naming: values.naming,
        migration:
          values.migration.type === "prisma"
            ? {
                type: "prisma",
                migrateStrategy: values.migration.migrateStrategy as PrismaMigrateStrategy,
                migrationsPath: values.migration.migrationsPath,
              }
            : values.migration.type === "drizzle"
              ? {
                  type: "drizzle",
                  migrateStrategy: values.migration.migrateStrategy as DrizzleMigrateStrategy,
                  migrationsPath: values.migration.migrationsPath,
                }
              : { type: "none" },
        injection: normalizeInjection(values.injection),
        provisioning: values.provisioning,
        autoFetchIntervalMinutes: values.autoFetchIntervalMinutes ?? 0,
      };
      if (savedResetTimer.current) {
        clearTimeout(savedResetTimer.current);
      }
      setSaveState("saving");
      try {
        await onSubmit(input);
        setSaveState("saved");
        savedResetTimer.current = setTimeout(() => setSaveState("idle"), 2000);
      } catch (err) {
        setSaveState("error");
        setError("root", { message: err instanceof Error ? err.message : "failed to save project" });
      }
    },
    // Invalid: surface nothing new here — the field/nav errors already show why.
    () => setSaveState("idle")
  );
  const commitRef = useRef(commit);
  commitRef.current = commit;

  const scheduleSave = useCallback(() => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
    }
    saveTimer.current = setTimeout(() => {
      void commitRef.current();
    }, 500);
  }, []);

  // Every field change schedules a save, except the connection string (a password that
  // commits on blur — see the wrapper's onBlur) and its derived Base-DB mirror.
  useEffect(() => {
    const sub = watch((_, { name }) => {
      if (!name || name === "baseConnectionString" || name === "naming.baseDbName") {
        return;
      }
      scheduleSave();
    });
    return () => sub.unsubscribe();
  }, [watch, scheduleSave]);

  useEffect(
    () => () => {
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
      }
      if (savedResetTimer.current) {
        clearTimeout(savedResetTimer.current);
      }
    },
    []
  );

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

  const browseRepoDir = async () => {
    const picked = await window.api.pickDirectory({ defaultPath: getValues("repoDir") });
    if (picked) {
      setValue("repoDir", picked, { shouldDirty: true, shouldTouch: true, shouldValidate: true });
    }
  };

  // migrationsPath is stored relative to a worktree root, so the absolute pick is
  // converted against the repo dir (the primary checkout) in main. A pick outside the
  // repo (or the repo root itself) can't be a worktree-relative migrations dir.
  const browseMigrationsPath = async () => {
    const repoDir = getValues("repoDir");
    const picked = await window.api.pickDirectory({ defaultPath: repoDir, relativeTo: repoDir });
    if (picked === null) {
      return;
    }
    if (!picked || picked.startsWith("..")) {
      setError("migration.migrationsPath", { message: "choose a folder inside the repository" });
      return;
    }
    setValue("migration.migrationsPath", picked, { shouldDirty: true, shouldTouch: true, shouldValidate: true });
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

  const errors = formState.errors;
  const sectionError: Record<ProjectSection, boolean> = {
    project: Boolean(errors.name),
    git: Boolean(errors.repoDir),
    connection: Boolean(errors.baseConnectionString || errors.naming),
    migrations: Boolean(errors.migration),
    env: Boolean(errors.injection),
    provisioning: Boolean(errors.provisioning),
    integrations: false,
  };
  const sectionMeta: { value: ProjectSection; label: string; description: string; icon: SettingsNavItem["icon"]; group?: "more" }[] = [
    {
      value: "project",
      label: "General",
      icon: Settings2Icon,
      description: "Basic details for this project.",
    },
    {
      value: "git",
      label: "Git",
      icon: BranchIcon,
      description: "The git repository whose worktrees this project manages.",
    },
    {
      value: "connection",
      label: "Database",
      icon: DatabaseIcon,
      description: "The Postgres server that hosts this project's per-worktree databases.",
    },
    {
      value: "migrations",
      label: "Migrations",
      icon: MergeIcon,
      description: "How this project runs migrations — used to detect schema drift and decide when a promote is safe.",
    },
    {
      value: "integrations",
      label: "AI Agents",
      icon: BotIcon,
      description: `Let coding tools provision a database branch for every worktree they create in ${initial.name}.`,
    },
    {
      value: "env",
      label: "Environment",
      icon: KeyRoundIcon,
      description: "How the per-worktree connection string reaches your app after create.",
    },
    {
      value: "provisioning",
      label: "Provisioning",
      icon: RefreshIcon,
      description: "Backstop automation for worktrees created outside a hook.",
    },
  ];
  const nav: SettingsNavItem[] = sectionMeta.map((meta) => ({
    value: meta.value,
    label: meta.label,
    icon: meta.icon,
    group: meta.group,
    error: sectionError[meta.value],
  }));
  const activeMeta = sectionMeta.find((meta) => meta.value === section) ?? sectionMeta[0];

  return (
    <SettingsLayout
      active={section}
      description={activeMeta.description}
      nav={nav}
      onClose={onClose}
      onNavigate={(value) => onSectionChange(value as ProjectSection)}
      status={saveState}
      title={activeMeta.label}
    >
      {/* React onBlur bubbles (focusout), so the connection commit is delegated here. */}
      <div
        className="flex flex-col gap-4"
        onBlur={(event) => {
          if ((event.target as HTMLInputElement).name === "baseConnectionString") {
            scheduleSave();
          }
        }}
      >
        {errors.root?.message ? <Notice tone="red">{errors.root.message}</Notice> : null}
        {section === "project" ? (
          <>
            <SettingsSection>
              <SettingRow
                control={<FormInput control={control} mono={false} name="name" placeholder="My App" />}
                description="The display name for this project, shown in the sidebar and menu bar."
                label="Name"
                layout="stacked"
              />
            </SettingsSection>
            {onDelete ? (
              <div className="flex flex-col gap-3 rounded-xl border border-red/40 p-4">
                <div>
                  <h2 className="font-medium text-red text-sm">Danger zone</h2>
                  <p className="mt-0.5 text-muted-foreground text-xs">
                    Removes this project from the app. Its databases stay on Postgres unless you also drop them.
                  </p>
                </div>
                <DeleteProjectSection baseDbName={initial.naming.baseDbName} onDelete={onDelete} projectId={initial.id} />
              </div>
            ) : null}
          </>
        ) : null}

        {section === "git" ? (
          <SettingsSection>
            <SettingRow
              control={<FormPathInput control={control} name="repoDir" onBrowse={browseRepoDir} placeholder="/Users/you/Projects/my-app" />}
              description="Absolute path to the git repo whose worktrees this manages."
              label="Repository directory"
              layout="stacked"
            />
            <SettingRow
              control={<Input className="w-full" disabled placeholder="no origin remote" value={remoteUrl ?? ""} />}
              description="Derived from the repository's origin remote — where the code lives externally."
              label="Git remote URL"
              layout="stacked"
            />
            <SettingRow
              control={
                <Controller
                  control={control}
                  name="autoFetchIntervalMinutes"
                  render={({ field }) => (
                    <SimpleSelect
                      className="w-[180px]"
                      onValueChange={(value) => field.onChange(Number(value))}
                      options={AUTO_FETCH_OPTIONS}
                      value={String(field.value ?? 0)}
                    />
                  )}
                />
              }
              description="Checks origin for new migrations at this interval so drift warnings stay current. Never prompts for credentials — if your repo needs them, run `branchkit status --fetch` from a terminal instead."
              label="Fetch origin automatically"
            />
          </SettingsSection>
        ) : null}

        {section === "connection" ? (
          <SettingsSection>
            <SettingRow
              control={
                <div className="flex flex-col gap-1.5">
                  <InputGroup>
                    <InputGroupInput
                      autoCapitalize="off"
                      autoComplete="off"
                      autoCorrect="off"
                      name="baseConnectionString"
                      onChange={(event) => setValue("baseConnectionString", event.target.value, { shouldValidate: true })}
                      placeholder="postgres://postgres:postgres@localhost:5432/myapp_development"
                      spellCheck={false}
                      value={connection ?? ""}
                    />
                    <InputGroupAddon align="inline-end">
                      <InputGroupButton disabled={!connection} loading={testing} onClick={test}>
                        {testing ? "Testing…" : "Test"}
                      </InputGroupButton>
                    </InputGroupAddon>
                  </InputGroup>
                  {errors.baseConnectionString?.message ? (
                    <FieldError className="text-red text-xs">{errors.baseConnectionString.message}</FieldError>
                  ) : null}
                  {/* role=status so the test outcome (and the "Testing…" swap above) is announced when it appears. */}
                  <div role="status">
                    {testing ? <span className="sr-only">Testing connection…</span> : null}
                    {!testing && testResult ? <ConnectionTestResult result={testResult} /> : null}
                  </div>
                </div>
              }
              description="The base Postgres connection. The role must be able to CREATE DATABASE."
              label="Base connection string"
              layout="stacked"
            />

            <SettingRow
              control={<Input className="w-full" disabled placeholder="derived from connection string" value={derivedBaseDb ?? ""} />}
              description="Your live development database — the source of truth every branch is cloned from. Read from the connection string."
              label="Base DB"
              layout="stacked"
            />
            <SettingRow
              control={<FormInput control={control} name="naming.snapshotDbName" />}
              description="An idle point-in-time copy of the base. Worktree databases clone from this, so the live base is never locked."
              label="Snapshot DB"
              layout="stacked"
            />
            <SettingRow
              control={<FormInput control={control} name="naming.devDbPrefix" />}
              description="Prepended to each per-worktree database name (e.g. myapp_dev_my-branch)."
              label="Worktree DB prefix"
              layout="stacked"
            />
            <SettingRow
              control={<FormInput control={control} name="naming.backupInfix" />}
              description="Separates the base name from the timestamp in the safety backup taken before every promote (e.g. myapp_bak_20260101)."
              label="Backup infix"
              layout="stacked"
            />
            {errors.naming?.message ? <Notice tone="red">{errors.naming.message}</Notice> : null}
          </SettingsSection>
        ) : null}

        {section === "migrations" ? (
          <SettingsSection>
            <SettingRow
              control={
                <Controller
                  control={control}
                  name="migration.type"
                  render={({ field }) => <OrmCards onSelect={field.onChange} value={field.value} />}
                />
              }
              description="The migration tool your app uses. Drift detection and the promote guard compare its migration history per branch; Other disables both, so promote is always allowed (with a warning)."
              label="Adapter"
              layout="stacked"
            />
            {migrationType === "none" ? null : (
              <>
                <SettingRow
                  control={
                    <FormSelect
                      control={control}
                      name="migration.migrateStrategy"
                      options={migrationType === "drizzle" ? DRIZZLE_STRATEGY_OPTIONS : MIGRATE_STRATEGY_OPTIONS}
                      selectClassName="w-[190px]"
                    />
                  }
                  description="The command to run when applying pending migrations to the base database."
                  label="Migrate strategy"
                />
                <SettingRow
                  control={<FormPathInput control={control} name="migration.migrationsPath" onBrowse={browseMigrationsPath} />}
                  description="Relative to a worktree root."
                  label="Migrations path"
                  layout="stacked"
                />
              </>
            )}
          </SettingsSection>
        ) : null}

        {section === "env" ? (
          <SettingsSection>
            <SettingRow
              control={<FormSelect control={control} name="injection.mode" options={INJECTION_OPTIONS} selectClassName="w-[180px]" />}
              description="Write it into the worktree's env file, hand it to a command, or only display it in the app."
              label="Mode"
            />
            {injectionMode === "file" ? (
              <>
                <SettingRow
                  control={
                    <SimpleSelect className="w-[236px]" onValueChange={onTargetChoice} options={TARGET_OPTIONS} value={targetChoice} />
                  }
                  description={
                    injectionAutoDetect ? "Resolved per worktree at create time — the preview below is the primary checkout." : undefined
                  }
                  label="Target file"
                />
                <SettingRow
                  control={<FormInput control={control} name="injection.key" placeholder="DATABASE_URL" />}
                  description="The variable name written to the env file."
                  label="Key"
                  layout="stacked"
                />
                {injectionAutoDetect ? <InjectionPreviewCallout envKey={injectionKey ?? ""} preview={injectionPreview} /> : null}
                {targetChoice === TARGET_CUSTOM ? (
                  <SettingRow
                    control={<FormInput control={control} name="injection.targetFile" placeholder=".env.local" />}
                    description="Relative to a worktree root."
                    label="Custom file"
                    layout="stacked"
                  />
                ) : null}
                {injectionAutoDetect ? null : (
                  <SettingRow
                    control={<FormSegmentedControl control={control} name="injection.format" options={INJECTION_FORMAT_OPTIONS} />}
                    description="'shell' writes export KEY=value for a direnv .envrc."
                    label="Format"
                    layout="stacked"
                  />
                )}
              </>
            ) : null}
            {injectionMode === "command" ? (
              <SettingRow
                control={
                  <FormInput
                    control={control}
                    name="injection.command"
                    placeholder="doppler secrets set DATABASE_URL=$BRANCHKIT_DATABASE_URL"
                  />
                }
                description="Runs in the worktree with BRANCHKIT_DATABASE_URL, BRANCHKIT_SHADOW_DATABASE_URL, BRANCHKIT_ENV_KEY, and BRANCHKIT_WORKTREE_PATH set. Use it to push the connection string into a secret manager or custom writer."
                label="Command"
                layout="stacked"
              />
            ) : null}
          </SettingsSection>
        ) : null}

        {section === "provisioning" ? (
          <SettingsSection>
            <SettingRow
              control={<FormSwitch control={control} name="provisioning.autoEnsure" />}
              description="When the app notices a worktree without a database, it clones one from the snapshot. Backstop for tools without hooks; applies to the active project."
              label="Provision new worktrees automatically"
            />
            <SettingRow
              control={<FormSwitch control={control} name="provisioning.autoDrop" />}
              description="Only databases this app cloned; protected databases are never dropped."
              label="Drop databases when their worktree disappears"
            />
            <SettingRow
              control={<FormSwitch control={control} name="provisioning.shadowDb" />}
              description={`Provisions <name>_shadow and writes SHADOW_${injectionKey || "DATABASE_URL"}, so parallel Prisma migrations never fight over one shadow DB. Requires shadowDatabaseUrl = env("SHADOW_DATABASE_URL") in schema.prisma. No effect for other adapters.`}
              label="Also create a shadow database (Prisma)"
            />
            <SettingRow
              control={<FormSwitch control={control} name="provisioning.notifyOnSuccess" />}
              description="Failures are always notified."
              label="Notify when a database is auto-provisioned"
            />
          </SettingsSection>
        ) : null}

        {section === "integrations" ? (
          <SettingsSection>
            <ProjectIntegrationsSection project={initial} />
          </SettingsSection>
        ) : null}
      </div>
    </SettingsLayout>
  );
}

function ConnectionTestResult({ result }: { result: TestConnectionResult }) {
  if (!result.ok) {
    return (
      <Notice tone="red">
        <XIcon aria-hidden className="mr-1 inline size-3.5 align-middle" />
        {result.error}
      </Notice>
    );
  }
  return (
    <span className="flex flex-col gap-1.5 text-xs">
      <span className="text-green">
        <CircleCheckIcon aria-hidden className="mr-1 inline size-3.5 align-middle" />
        {result.serverVersion ? `Postgres ${result.serverVersion}` : "connected"}
        {result.isSuperuser ? " · superuser" : result.canCreateDatabase ? " · can create DB" : ""}
      </span>
      {result.warning ? <Notice tone="amber">{result.warning}</Notice> : null}
    </span>
  );
}

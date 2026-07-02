import { DEFAULT_INJECTION } from "@pg-worktrees/core/injection-settings";
import { dbNameFromConnectionString } from "@pg-worktrees/core/worktree-naming";
import {
  DEFAULT_PROVISIONING,
  type InjectionMode,
  type MigrationType,
  type NamingSettings,
  type ProjectInput,
  type ProjectSummary,
  type ProvisioningSettings,
  type TestConnectionResult,
} from "@shared/domain";
import { type ReactNode, useState } from "react";
import { ProjectTabs } from "./project-tabs";
import { Button } from "./ui/button";

interface ProjectFormProps {
  /** Existing project to edit, or null to create a new one. */
  initial: ProjectSummary | null;
  onCancel: () => void;
  onDelete?: (id: string) => Promise<void>;
  /** Present in edit mode: renders the General | Integrations tab strip. */
  onOpenIntegrations?: () => void;
  onSubmit: (input: ProjectInput) => Promise<void>;
}

const DEFAULT_NAMING = {
  baseDbName: "app_development",
  snapshotDbName: "app_snapshot",
  devDbPrefix: "app_dev_",
  backupInfix: "_bak_",
};

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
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

const inputClass = "rounded-md border border-line bg-panel px-2.5 py-1.5 font-mono text-text text-xs outline-none focus:border-green";

function CheckRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="flex items-start gap-2">
      <input checked={checked} className="mt-0.5 accent-green" onChange={(e) => onChange(e.target.checked)} type="checkbox" />
      <span className="flex flex-col gap-0.5">
        <span className="font-medium text-text text-xs">{label}</span>
        {hint ? <span className="text-faint text-xs">{hint}</span> : null}
      </span>
    </label>
  );
}

interface FormState {
  connection: string;
  injectionMode: InjectionMode;
  key: string;
  migrationsPath: string;
  migrationType: MigrationType;
  name: string;
  naming: NamingSettings;
  provisioning: ProvisioningSettings;
  repoDir: string;
  targetFile: string;
}

export function ProjectForm({ initial, onSubmit, onCancel, onDelete, onOpenIntegrations }: ProjectFormProps) {
  const [form, setForm] = useState<FormState>(() => ({
    name: initial?.name ?? "",
    repoDir: initial?.repoDir ?? "",
    connection: "",
    naming: initial?.naming ?? DEFAULT_NAMING,
    migrationType: initial?.migration.type ?? "prisma",
    migrationsPath: initial?.migration.migrationsPath ?? "prisma/migrations",
    injectionMode: initial?.injection.mode ?? "display",
    targetFile: initial?.injection.targetFile ?? DEFAULT_INJECTION.targetFile ?? "",
    key: initial?.injection.key ?? DEFAULT_INJECTION.key ?? "",
    provisioning: initial?.provisioning ?? DEFAULT_PROVISIONING,
  }));
  const setField = <K extends keyof FormState>(field: K, value: FormState[K]) => setForm((prev) => ({ ...prev, [field]: value }));

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestConnectionResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const isEdit = Boolean(initial);

  // The base DB is never typed — it is the database in the connection string.
  // While the connection field is blank/invalid (e.g. editing with a stored
  // secret), fall back to the name previously derived by the main process.
  const derivedBaseDb = dbNameFromConnectionString(form.connection) ?? initial?.naming.baseDbName ?? "";

  const buildInput = (): ProjectInput => ({
    name: form.name,
    repoDir: form.repoDir,
    baseConnectionString: form.connection || undefined,
    naming: { ...form.naming, baseDbName: derivedBaseDb || form.naming.baseDbName },
    migration: { type: form.migrationType, migrationsPath: form.migrationType === "prisma" ? form.migrationsPath : undefined },
    injection: {
      mode: form.injectionMode,
      targetFile: form.injectionMode === "file" ? form.targetFile : undefined,
      key: form.injectionMode === "file" ? form.key : undefined,
    },
    provisioning: form.provisioning,
  });

  const test = async () => {
    if (!form.connection) {
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      setTestResult(await window.api.projects.testConnection(form.connection));
    } finally {
      setTesting(false);
    }
  };

  const submit = async () => {
    setError(null);
    setSaving(true);
    try {
      await onSubmit(buildInput());
    } catch (err) {
      setError(err instanceof Error ? err.message : "failed to save project");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-2xl flex-col gap-5 p-8">
        <div>
          <h1 className="font-semibold text-lg text-text">{isEdit ? "Edit project" : "Add a project"}</h1>
          <p className="mt-1 text-muted text-sm">
            A project pairs a git repository with the Postgres server that hosts its per-worktree databases.
          </p>
          {isEdit && onOpenIntegrations ? (
            <div className="mt-3">
              <ProjectTabs active="general" onOpenGeneral={() => {}} onOpenIntegrations={onOpenIntegrations} />
            </div>
          ) : null}
        </div>

        <div className="flex flex-col gap-3 rounded-xl border border-line bg-panel p-4">
          <Row label="Name">
            <input className={inputClass} onChange={(e) => setField("name", e.target.value)} placeholder="My App" value={form.name} />
          </Row>
          <Row hint="Absolute path to the git repo whose worktrees this manages." label="Repository directory">
            <input
              className={inputClass}
              onChange={(e) => setField("repoDir", e.target.value)}
              placeholder="/Users/you/Projects/my-app"
              value={form.repoDir}
            />
          </Row>
          <Row
            hint={
              isEdit
                ? "Leave blank to keep the stored secret. The role must be able to CREATE DATABASE."
                : "postgres://user:pass@localhost:5432/db — stored in your OS keychain."
            }
            label="Base connection string"
          >
            <input
              className={inputClass}
              onChange={(e) => setField("connection", e.target.value)}
              placeholder={isEdit && initial?.hasConnection ? "•••••• (stored)" : "postgres://postgres:postgres@localhost:5432/postgres"}
              type="password"
              value={form.connection}
            />
          </Row>
          <div className="flex items-center gap-2">
            <Button disabled={!form.connection || testing} onClick={test} size="sm" variant="outline">
              {testing ? "testing…" : "Test connection"}
            </Button>
            {testResult ? <TestResultBadge result={testResult} /> : null}
          </div>
        </div>

        <fieldset className="flex flex-col gap-3 rounded-xl border border-line bg-panel p-4">
          <legend className="px-1 text-muted text-xs">Database naming</legend>
          <div className="grid grid-cols-2 gap-3">
            <Row hint="Read from the connection string's database." label="Base DB">
              <input
                className={`${inputClass} disabled:cursor-not-allowed disabled:opacity-40`}
                disabled
                placeholder="derived from connection string"
                value={derivedBaseDb}
              />
            </Row>
            <Row label="Snapshot DB">
              <input
                className={inputClass}
                onChange={(e) => setField("naming", { ...form.naming, snapshotDbName: e.target.value })}
                value={form.naming.snapshotDbName}
              />
            </Row>
            <Row label="Worktree DB prefix">
              <input
                className={inputClass}
                onChange={(e) => setField("naming", { ...form.naming, devDbPrefix: e.target.value })}
                value={form.naming.devDbPrefix}
              />
            </Row>
            <Row label="Backup infix">
              <input
                className={inputClass}
                onChange={(e) => setField("naming", { ...form.naming, backupInfix: e.target.value })}
                value={form.naming.backupInfix}
              />
            </Row>
          </div>
        </fieldset>

        <fieldset className="flex flex-col gap-3 rounded-xl border border-line bg-panel p-4">
          <legend className="px-1 text-muted text-xs">Migrations</legend>
          <Row hint="'none' disables drift + the promote guard (promote allowed with a warning)." label="Adapter">
            <select
              className={inputClass}
              onChange={(e) => setField("migrationType", e.target.value as MigrationType)}
              value={form.migrationType}
            >
              <option value="prisma">Prisma</option>
              <option value="none">None</option>
            </select>
          </Row>
          {form.migrationType === "prisma" ? (
            <Row hint="Relative to a worktree root." label="Migrations path">
              <input className={inputClass} onChange={(e) => setField("migrationsPath", e.target.value)} value={form.migrationsPath} />
            </Row>
          ) : null}
        </fieldset>

        <fieldset className="flex flex-col gap-3 rounded-xl border border-line bg-panel p-4">
          <legend className="px-1 text-muted text-xs">Connection injection</legend>
          <Row hint="'file' writes the per-worktree connection string into a file after create." label="Mode">
            <select
              className={inputClass}
              onChange={(e) => setField("injectionMode", e.target.value as InjectionMode)}
              value={form.injectionMode}
            >
              <option value="display">Display / copy only</option>
              <option value="file">Write to file</option>
            </select>
          </Row>
          {form.injectionMode === "file" ? (
            <div className="grid grid-cols-2 gap-3">
              <Row label="Target file">
                <input className={inputClass} onChange={(e) => setField("targetFile", e.target.value)} value={form.targetFile} />
              </Row>
              <Row label="Key">
                <input className={inputClass} onChange={(e) => setField("key", e.target.value)} value={form.key} />
              </Row>
            </div>
          ) : null}
        </fieldset>

        <fieldset className="flex flex-col gap-3 rounded-xl border border-line bg-panel p-4">
          <legend className="px-1 text-muted text-xs">Automatic provisioning</legend>
          <CheckRow
            checked={form.provisioning.autoEnsure}
            hint="When the app notices a worktree without a database, it clones one from the snapshot. Backstop for tools without hooks; applies to the active project."
            label="Provision new worktrees automatically"
            onChange={(autoEnsure) => setField("provisioning", { ...form.provisioning, autoEnsure })}
          />
          <CheckRow
            checked={form.provisioning.autoDrop}
            hint="Only databases this app cloned; protected databases are never dropped."
            label="Drop databases when their worktree disappears"
            onChange={(autoDrop) => setField("provisioning", { ...form.provisioning, autoDrop })}
          />
          <CheckRow
            checked={form.provisioning.shadowDb}
            hint={`Provisions <name>_shadow and writes SHADOW_${form.key || "DATABASE_URL"}, so parallel Prisma migrations never fight over one shadow DB. Requires shadowDatabaseUrl = env("SHADOW_DATABASE_URL") in schema.prisma.`}
            label="Also create a shadow database"
            onChange={(shadowDb) => setField("provisioning", { ...form.provisioning, shadowDb })}
          />
          <CheckRow
            checked={form.provisioning.notifyOnSuccess}
            hint="Failures are always notified."
            label="Notify when a database is auto-provisioned"
            onChange={(notifyOnSuccess) => setField("provisioning", { ...form.provisioning, notifyOnSuccess })}
          />
        </fieldset>

        {error ? <p className="rounded-lg border border-red/30 bg-red-soft px-3 py-2 text-red text-xs">{error}</p> : null}

        <div className="flex items-center justify-between">
          <div>
            {isEdit && onDelete && initial ? (
              <Button onClick={() => onDelete(initial.id)} variant="destructive">
                Delete project
              </Button>
            ) : null}
          </div>
          <div className="flex gap-2">
            <Button onClick={onCancel} variant="ghost">
              Cancel
            </Button>
            <Button disabled={saving} onClick={submit} variant="default">
              {saving ? "saving…" : isEdit ? "Save changes" : "Add project"}
            </Button>
          </div>
        </div>
      </div>
    </div>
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

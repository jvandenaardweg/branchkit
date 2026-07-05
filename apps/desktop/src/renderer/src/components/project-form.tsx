import { DEFAULT_INJECTION } from "@pg-worktrees/core/injection-settings";
import { dbNameFromConnectionString } from "@pg-worktrees/core/worktree-naming";
import type {
  InjectionMode,
  MigrationType,
  NamingSettings,
  ProjectInput,
  ProjectSummary,
  ProvisioningSettings,
  TestConnectionResult,
} from "@shared/domain";
import { useState } from "react";
import { DeleteProjectSection } from "./delete-project-section";
import { ProjectTabs } from "./project-tabs";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import { CheckboxField } from "./ui/checkbox";
import { Field } from "./ui/field";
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
  { label: "Display / copy only", value: "display" },
  { label: "Write to file", value: "file" },
];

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
    name: initial.name,
    repoDir: initial.repoDir,
    connection: "",
    naming: initial.naming,
    migrationType: initial.migration.type,
    migrationsPath: initial.migration.migrationsPath ?? "prisma/migrations",
    injectionMode: initial.injection.mode,
    targetFile: initial.injection.targetFile ?? DEFAULT_INJECTION.targetFile ?? "",
    key: initial.injection.key ?? DEFAULT_INJECTION.key ?? "",
    provisioning: initial.provisioning,
  }));
  const setField = <K extends keyof FormState>(field: K, value: FormState[K]) => setForm((prev) => ({ ...prev, [field]: value }));

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestConnectionResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // The base DB is never typed — it is the database in the connection string.
  // While the connection field is blank/invalid (e.g. editing with a stored
  // secret), fall back to the name previously derived by the main process.
  const derivedBaseDb = dbNameFromConnectionString(form.connection) ?? initial.naming.baseDbName;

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
    <Page>
      <SectionHeader
        actions={onOpenIntegrations ? <ProjectTabs active="general" onSelect={onOpenIntegrations} /> : undefined}
        description="A project pairs a git repository with the Postgres server that hosts its per-worktree databases."
        title="Edit project"
      />

      <Card>
        <Field label="Name">
          <Input onChange={(e) => setField("name", e.target.value)} placeholder="My App" value={form.name} />
        </Field>
        <Field hint="Absolute path to the git repo whose worktrees this manages." label="Repository directory">
          <Input onChange={(e) => setField("repoDir", e.target.value)} placeholder="/Users/you/Projects/my-app" value={form.repoDir} />
        </Field>
        <Field hint="Leave blank to keep the stored secret. The role must be able to CREATE DATABASE." label="Base connection string">
          <Input
            onChange={(e) => setField("connection", e.target.value)}
            placeholder={initial.hasConnection ? "•••••• (stored)" : "postgres://postgres:postgres@localhost:5432/postgres"}
            type="password"
            value={form.connection}
          />
        </Field>
        <div className="flex items-center gap-2">
          <Button disabled={!form.connection || testing} onClick={test} size="sm" variant="outline">
            {testing ? "testing…" : "Test connection"}
          </Button>
          {testResult ? <TestResultBadge result={testResult} /> : null}
        </div>
      </Card>

      <Card as="fieldset" legend="Database naming">
        <div className="grid grid-cols-2 gap-3">
          <Field hint="Read from the connection string's database." label="Base DB">
            <Input disabled placeholder="derived from connection string" value={derivedBaseDb} />
          </Field>
          <Field label="Snapshot DB">
            <Input
              onChange={(e) => setField("naming", { ...form.naming, snapshotDbName: e.target.value })}
              value={form.naming.snapshotDbName}
            />
          </Field>
          <Field label="Worktree DB prefix">
            <Input onChange={(e) => setField("naming", { ...form.naming, devDbPrefix: e.target.value })} value={form.naming.devDbPrefix} />
          </Field>
          <Field label="Backup infix">
            <Input onChange={(e) => setField("naming", { ...form.naming, backupInfix: e.target.value })} value={form.naming.backupInfix} />
          </Field>
        </div>
      </Card>

      <Card as="fieldset" legend="Migrations">
        <Field hint="'none' disables drift + the promote guard (promote allowed with a warning)." label="Adapter">
          <Select onValueChange={(value) => setField("migrationType", value)} options={MIGRATION_OPTIONS} value={form.migrationType} />
        </Field>
        {form.migrationType === "prisma" ? (
          <Field hint="Relative to a worktree root." label="Migrations path">
            <Input onChange={(e) => setField("migrationsPath", e.target.value)} value={form.migrationsPath} />
          </Field>
        ) : null}
      </Card>

      <Card as="fieldset" legend="Connection injection">
        <Field hint="'file' writes the per-worktree connection string into a file after create." label="Mode">
          <Select onValueChange={(value) => setField("injectionMode", value)} options={INJECTION_OPTIONS} value={form.injectionMode} />
        </Field>
        {form.injectionMode === "file" ? (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Target file">
              <Input onChange={(e) => setField("targetFile", e.target.value)} value={form.targetFile} />
            </Field>
            <Field label="Key">
              <Input onChange={(e) => setField("key", e.target.value)} value={form.key} />
            </Field>
          </div>
        ) : null}
      </Card>

      <Card as="fieldset" legend="Automatic provisioning">
        <CheckboxField
          checked={form.provisioning.autoEnsure}
          hint="When the app notices a worktree without a database, it clones one from the snapshot. Backstop for tools without hooks; applies to the active project."
          label="Provision new worktrees automatically"
          onCheckedChange={(autoEnsure) => setField("provisioning", { ...form.provisioning, autoEnsure })}
        />
        <CheckboxField
          checked={form.provisioning.autoDrop}
          hint="Only databases this app cloned; protected databases are never dropped."
          label="Drop databases when their worktree disappears"
          onCheckedChange={(autoDrop) => setField("provisioning", { ...form.provisioning, autoDrop })}
        />
        <CheckboxField
          checked={form.provisioning.shadowDb}
          hint={`Provisions <name>_shadow and writes SHADOW_${form.key || "DATABASE_URL"}, so parallel Prisma migrations never fight over one shadow DB. Requires shadowDatabaseUrl = env("SHADOW_DATABASE_URL") in schema.prisma.`}
          label="Also create a shadow database"
          onCheckedChange={(shadowDb) => setField("provisioning", { ...form.provisioning, shadowDb })}
        />
        <CheckboxField
          checked={form.provisioning.notifyOnSuccess}
          hint="Failures are always notified."
          label="Notify when a database is auto-provisioned"
          onCheckedChange={(notifyOnSuccess) => setField("provisioning", { ...form.provisioning, notifyOnSuccess })}
        />
      </Card>

      {error ? <Notice tone="red">{error}</Notice> : null}

      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          {onDelete ? <DeleteProjectSection baseDbName={initial.naming.baseDbName} onDelete={onDelete} projectId={initial.id} /> : null}
        </div>
        <div className="flex gap-2">
          <Button onClick={onCancel} variant="ghost">
            Cancel
          </Button>
          <Button disabled={saving} onClick={submit} variant="default">
            {saving ? "saving…" : "Save changes"}
          </Button>
        </div>
      </div>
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

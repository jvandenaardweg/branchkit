import type { InjectionMode, MigrationType, ProjectInput, ProjectSummary, TestConnectionResult } from "@shared/domain";
import { type ReactNode, useState } from "react";
import { Button } from "./ui/button";

interface ProjectFormProps {
  /** Existing project to edit, or null to create a new one. */
  initial: ProjectSummary | null;
  onSubmit: (input: ProjectInput) => Promise<void>;
  onCancel: () => void;
  onDelete?: (id: string) => Promise<void>;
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

export function ProjectForm({ initial, onSubmit, onCancel, onDelete }: ProjectFormProps) {
  const [name, setName] = useState(initial?.name ?? "");
  const [repoDir, setRepoDir] = useState(initial?.repoDir ?? "");
  const [connection, setConnection] = useState("");
  const [naming, setNaming] = useState(initial?.naming ?? DEFAULT_NAMING);
  const [migrationType, setMigrationType] = useState<MigrationType>(initial?.migration.type ?? "prisma");
  const [migrationsPath, setMigrationsPath] = useState(initial?.migration.migrationsPath ?? "prisma/migrations");
  const [injectionMode, setInjectionMode] = useState<InjectionMode>(initial?.injection.mode ?? "display");
  const [targetFile, setTargetFile] = useState(initial?.injection.targetFile ?? ".env");
  const [key, setKey] = useState(initial?.injection.key ?? "DATABASE_URL");

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestConnectionResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const isEdit = Boolean(initial);

  const buildInput = (): ProjectInput => ({
    name,
    repoDir,
    baseConnectionString: connection || undefined,
    naming,
    migration: { type: migrationType, migrationsPath: migrationType === "prisma" ? migrationsPath : undefined },
    injection: { mode: injectionMode, targetFile: injectionMode === "file" ? targetFile : undefined, key: injectionMode === "file" ? key : undefined },
  });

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
    <div className="mx-auto flex max-w-2xl flex-col gap-5 p-8">
      <div>
        <h1 className="font-semibold text-lg text-text">{isEdit ? "Edit project" : "Add a project"}</h1>
        <p className="mt-1 text-muted text-sm">A project pairs a git repository with the Postgres server that hosts its per-worktree databases.</p>
      </div>

      <div className="flex flex-col gap-3 rounded-xl border border-line bg-panel p-4">
        <Row label="Name">
          <input className={inputClass} onChange={(e) => setName(e.target.value)} placeholder="My App" value={name} />
        </Row>
        <Row label="Repository directory" hint="Absolute path to the git repo whose worktrees this manages.">
          <input className={inputClass} onChange={(e) => setRepoDir(e.target.value)} placeholder="/Users/you/Projects/my-app" value={repoDir} />
        </Row>
        <Row
          label="Base connection string"
          hint={isEdit ? "Leave blank to keep the stored secret. The role must be able to CREATE DATABASE." : "postgres://user:pass@localhost:5432/db — stored in your OS keychain."}
        >
          <input
            className={inputClass}
            onChange={(e) => setConnection(e.target.value)}
            placeholder={isEdit && initial?.hasConnection ? "•••••• (stored)" : "postgres://postgres:postgres@localhost:5432/postgres"}
            type="password"
            value={connection}
          />
        </Row>
        <div className="flex items-center gap-2">
          <Button disabled={!connection || testing} onClick={test} size="sm" variant="outline">
            {testing ? "testing…" : "Test connection"}
          </Button>
          {testResult ? <TestResultBadge result={testResult} /> : null}
        </div>
      </div>

      <fieldset className="flex flex-col gap-3 rounded-xl border border-line bg-panel p-4">
        <legend className="px-1 text-muted text-xs">Database naming</legend>
        <div className="grid grid-cols-2 gap-3">
          <Row label="Base DB">
            <input className={inputClass} onChange={(e) => setNaming({ ...naming, baseDbName: e.target.value })} value={naming.baseDbName} />
          </Row>
          <Row label="Snapshot DB">
            <input className={inputClass} onChange={(e) => setNaming({ ...naming, snapshotDbName: e.target.value })} value={naming.snapshotDbName} />
          </Row>
          <Row label="Worktree DB prefix">
            <input className={inputClass} onChange={(e) => setNaming({ ...naming, devDbPrefix: e.target.value })} value={naming.devDbPrefix} />
          </Row>
          <Row label="Backup infix">
            <input className={inputClass} onChange={(e) => setNaming({ ...naming, backupInfix: e.target.value })} value={naming.backupInfix} />
          </Row>
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-3 rounded-xl border border-line bg-panel p-4">
        <legend className="px-1 text-muted text-xs">Migrations</legend>
        <Row label="Adapter" hint="'none' disables drift + the promote guard (promote allowed with a warning).">
          <select className={inputClass} onChange={(e) => setMigrationType(e.target.value as MigrationType)} value={migrationType}>
            <option value="prisma">Prisma</option>
            <option value="none">None</option>
          </select>
        </Row>
        {migrationType === "prisma" ? (
          <Row label="Migrations path" hint="Relative to a worktree root.">
            <input className={inputClass} onChange={(e) => setMigrationsPath(e.target.value)} value={migrationsPath} />
          </Row>
        ) : null}
      </fieldset>

      <fieldset className="flex flex-col gap-3 rounded-xl border border-line bg-panel p-4">
        <legend className="px-1 text-muted text-xs">Connection injection</legend>
        <Row label="Mode" hint="'file' writes the per-worktree connection string into a file after create.">
          <select className={inputClass} onChange={(e) => setInjectionMode(e.target.value as InjectionMode)} value={injectionMode}>
            <option value="display">Display / copy only</option>
            <option value="file">Write to file</option>
          </select>
        </Row>
        {injectionMode === "file" ? (
          <div className="grid grid-cols-2 gap-3">
            <Row label="Target file">
              <input className={inputClass} onChange={(e) => setTargetFile(e.target.value)} value={targetFile} />
            </Row>
            <Row label="Key">
              <input className={inputClass} onChange={(e) => setKey(e.target.value)} value={key} />
            </Row>
          </div>
        ) : null}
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
  );
}

function TestResultBadge({ result }: { result: TestConnectionResult }) {
  if (!result.ok) {
    return <span className="text-red text-xs">✕ {result.error}</span>;
  }
  return (
    <span className="text-green text-xs">
      ✓ {result.serverVersion ? `Postgres ${result.serverVersion}` : "connected"}
      {result.isSuperuser ? " · superuser" : result.canCreateDatabase ? " · can create DB" : ""}
    </span>
  );
}

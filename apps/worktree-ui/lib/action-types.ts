export type ActionKind = "backup" | "create" | "drop" | "dropBackup" | "promote" | "refresh";

export interface ActionRequest {
  /** Backup database name; required for dropBackup. */
  dbName?: string;
  kind: ActionKind;
  /** Absolute worktree path; passed to the CLI as `--worktree`. Omit for base/snapshot ops. */
  worktreePath?: string;
}

export type ActionEventType = "error" | "exit" | "log" | "start";

export interface ActionEvent {
  data: string;
  type: ActionEventType;
}

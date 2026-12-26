# apps/desktop

The desktop app, a beta: one window and a tray icon for the databases of several projects. Its own CLI, `branchkit-desktop`, is in
`src/cli`. Most files say at the top what they are for. The rules for the window's design are in
`.claude/rules/ui-conventions.md`.

## Rules

- **Main doesn't trust the renderer.** The renderer reaches it only through `window.api`. A new channel goes into the contract in
  `src/shared/api.ts` and is registered with `handle` or `on` in `src/main/ipc.ts`, which check who sent it. What reaches the
  shell or the file system also checks what was sent: only http(s) links are opened, and only folders of known worktrees.
- **Whoever can write `cli-projects.json` can run code.** The `injection.command` of a project in it is run with `sh -c`, so treat that
  file and `$BRANCHKIT_CONFIG` like git hooks. It never has the connection string: the app keeps that one encrypted.
- **There is one poll**, in `topology-service.ts`, for the project that is open. The window and the tray both show what it finds, so
  don't add another. `TopologyDataProvider` gets its project from the route that matches and not from `$projectId`, which the
  settings of another project have too: that would move the poll to that project.
- **Every action runs through `action-service.ts`**, whether the window or the tray starts it.
- **Logic goes in a file without Electron**, with a thin file around it, as `tray-model.ts` and `tray.ts` are: only then can a test run it.
- **`src/cli` never imports `src/main`**, as it runs without Electron. Share code through `packages/node`.
- **The output of the hook commands is fixed**: `hook`, `claude-create`, `claude-remove` and `codex-setup` have no `--json`. An agent's
  session must not fail because of them, unless git can't make the worktree. All other commands have `--json`, with progress on stderr.
- **The CLI takes a project's names and settings from `cli-projects.json`**, else from `defaultNamingForBase`, so that it can't come up
  with other names than the app.

## Commands

```bash
pnpm desktop                                                                    # start the app
pnpm --filter=@branchkit/desktop exec tsx src/cli/index.ts <command>            # its CLI, from source
```

On anything but a Mac with Apple silicon, add the Postgres tools once first: `resources/pg/README.md`. How to package the app is in
`CONTRIBUTING.md`.

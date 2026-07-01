/** Open a worktree path in the OS file manager via the main process. */
export async function reveal(path: string): Promise<void> {
  try {
    await window.api.reveal(path);
  } catch {
    // best-effort; nothing actionable in the UI
  }
}

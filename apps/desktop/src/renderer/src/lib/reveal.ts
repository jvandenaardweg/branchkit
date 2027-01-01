/** Open a worktree path in the OS file manager via the main process. */
export async function reveal(path: string): Promise<void> {
  await window.api.reveal(path);
}

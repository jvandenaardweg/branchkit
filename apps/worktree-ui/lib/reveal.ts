/** Ask the server to open a worktree path in the OS file manager (Finder/Explorer/xdg). */
export async function revealPath(path: string): Promise<void> {
  try {
    await fetch("/api/reveal", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
    });
  } catch {
    // best-effort; nothing actionable in the UI
  }
}

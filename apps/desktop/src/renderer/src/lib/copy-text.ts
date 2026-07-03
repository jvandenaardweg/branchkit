/**
 * Copy via main's Electron clipboard — navigator.clipboard.writeText is denied
 * in the sandboxed renderer. Returns whether the copy succeeded so callers only
 * show a success state when it did.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    return await window.api.copyText(text);
  } catch {
    return false;
  }
}

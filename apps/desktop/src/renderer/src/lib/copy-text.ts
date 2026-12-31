import { reportFailure } from "./report-failure";

/**
 * Copy via main's Electron clipboard — navigator.clipboard.writeText is denied
 * in the sandboxed renderer. Returns whether the copy succeeded so callers only
 * show a success state when it did; it says itself that it did not.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (await window.api.copyText(text)) {
      return true;
    }

    throw new Error("The clipboard has something else.");
  } catch (error) {
    reportFailure("Could not copy", error);

    return false;
  }
}

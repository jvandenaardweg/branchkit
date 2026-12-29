/** The structural slice of KeyboardEvent the mapping needs — plain-object testable. */
export interface HotkeyEventLike {
  altKey: boolean;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

/**
 * The worktree row index (0–8) a ⌘/Ctrl+digit keydown addresses, or null when the event
 * isn't exactly that chord (wrong primary modifier, any extra modifier, not a digit).
 * Matches on physical `code` (Digit1–9), not `key`, so layouts where digits need Shift
 * can't alias; mac uses ⌘, everything else Ctrl, and the other primary is excluded so
 * e.g. Ctrl+1 on mac stays free.
 */
export function hotkeyIndex(event: HotkeyEventLike, isMac: boolean): number | null {
  const primary = isMac ? event.metaKey : event.ctrlKey;
  const otherPrimary = isMac ? event.ctrlKey : event.metaKey;

  if (!primary || otherPrimary || event.altKey || event.shiftKey) {
    return null;
  }

  const match = /^Digit([1-9])$/.exec(event.code);

  return match ? Number(match[1]) - 1 : null;
}

/** True for targets where typing must win over shortcuts (form fields + contenteditable). */
export function isEditableTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") {
    return false;
  }

  const el = target as { isContentEditable?: boolean; tagName?: string };

  return el.isContentEditable === true || el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT";
}

/**
 * True while any dialog is open — Base UI unmounts closed dialogs, so presence in the
 * DOM equals open. Takes a `querySelector` carrier (normally `document`) so it's
 * fake-testable.
 */
export function hasOpenDialog(root: { querySelector(selectors: string): unknown }): boolean {
  return root.querySelector('[role="dialog"], [role="alertdialog"]') !== null;
}

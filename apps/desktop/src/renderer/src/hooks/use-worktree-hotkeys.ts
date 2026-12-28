import { useEffect, useRef } from "react";

import { hasOpenDialog, hotkeyIndex, isEditableTarget } from "../lib/hotkeys";
import { isMac } from "../lib/platform";

/**
 * ⌘1–⌘9 (Ctrl+digit off mac) selects the Nth worktree row of the active project. One
 * stable window listener for the whole session — rows and onSelect ride refs so it
 * never re-subscribes. Bails while typing (editable targets) and while any dialog is
 * open; digits beyond the row count fall through without preventDefault. `rows` must
 * be the SAME array the sidebar renders, so the numbers can't diverge from the pixels.
 */
export function useWorktreeHotkeys(rows: Array<{ path: string }>, onSelect: (path: string) => void): void {
  const rowsRef = useRef(rows);
  const onSelectRef = useRef(onSelect);

  useEffect(() => {
    rowsRef.current = rows;
    onSelectRef.current = onSelect;
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const index = hotkeyIndex(event, isMac);

      if (index === null || isEditableTarget(event.target) || hasOpenDialog(document)) {
        return;
      }

      const row = rowsRef.current[index];

      if (!row) {
        return;
      }

      event.preventDefault();
      onSelectRef.current(row.path);
    };

    window.addEventListener("keydown", onKeyDown);

    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}

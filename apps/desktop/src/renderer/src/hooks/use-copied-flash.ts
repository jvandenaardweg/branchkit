import { useState } from "react";

import { copyText } from "../lib/copy-text";

/**
 * Copy-to-clipboard with a brief "copied" flash: `copied` turns true for 1.5s after a
 * copy that succeeded (a failed one is reported by `copyText`), so every copy affordance confirms alike.
 */
export function useCopiedFlash(): { copied: boolean; copy: (text: string) => Promise<void> } {
  const [copied, setCopied] = useState(false);

  const copy = async (text: string) => {
    if (!(await copyText(text))) {
      return;
    }

    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return { copied, copy };
}

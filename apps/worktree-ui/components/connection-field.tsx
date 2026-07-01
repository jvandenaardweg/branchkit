"use client";

import { useState } from "react";
import { CheckIcon, CopyIcon } from "@/components/icons";

export function ConnectionField({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard unavailable (e.g. non-secure context) — selecting still works
    }
  };

  return (
    <div className="flex flex-col gap-1">
      <span className="text-muted text-xs">connection string</span>
      <div className="flex items-stretch overflow-hidden rounded-md border border-line bg-panel">
        <input
          className="min-w-0 flex-1 bg-transparent px-2 py-1.5 font-mono text-text text-xs outline-none"
          onFocus={(event) => event.currentTarget.select()}
          readOnly
          value={value}
        />
        <button
          aria-label="Copy connection string"
          className="flex shrink-0 items-center gap-1 border-line border-l px-2 text-muted text-xs hover:bg-panel-2 hover:text-text"
          onClick={copy}
          type="button"
        >
          {copied ? <CheckIcon className="size-4 text-green" /> : <CopyIcon className="size-4" />}
          {copied ? "copied" : "copy"}
        </button>
      </div>
    </div>
  );
}

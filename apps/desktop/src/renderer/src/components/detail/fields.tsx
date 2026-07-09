import { Tooltip } from "@pg-worktrees/ui/components/tooltip";
import { cn } from "@pg-worktrees/ui/lib/utils";
import type { ReactNode } from "react";
import { useState } from "react";

import { copyText } from "../../lib/copy-text";
import { reveal } from "../../lib/reveal";
import { CheckIcon, CopyIcon } from "../icons";

// Row spacing comes from the wrapping Card's flex gap, so rows carry no padding.
// `title` lets callers supply the truncation-reveal text for a ReactNode value (a string value uses itself).
export function Field({ label, value, mono, title }: { label: string; mono?: boolean; title?: string; value: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <span className="shrink-0 text-muted-foreground text-xs">{label}</span>
      <span
        className={cn("min-w-0 truncate text-right text-foreground text-xs", mono && "font-mono")}
        title={title ?? (typeof value === "string" ? value : undefined)}
      >
        {value}
      </span>
    </div>
  );
}

export function PathField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (await copyText(value)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };
  return (
    <div className="flex items-start justify-between gap-3">
      <span className="shrink-0 text-muted-foreground text-xs">{label}</span>
      <div className="flex min-w-0 items-center gap-1.5">
        <Tooltip content={`Open in file manager: ${value}`}>
          <button
            className="min-w-0 cursor-pointer overflow-hidden text-ellipsis whitespace-nowrap text-left font-mono text-foreground text-xs hover:text-green hover:underline"
            dir="rtl"
            onClick={() => reveal(value)}
            type="button"
          >
            <bdi>{value}</bdi>
          </button>
        </Tooltip>
        <Tooltip content="Copy path">
          <button aria-label="Copy path" className="shrink-0 cursor-pointer text-faint hover:text-foreground" onClick={copy} type="button">
            {copied ? <CheckIcon className="size-3.5 text-green" /> : <CopyIcon className="size-3.5" />}
          </button>
        </Tooltip>
      </div>
    </div>
  );
}

/** A read-only value row with a copy button — like {@link PathField} but for a plain identifier (no file-manager reveal). */
export function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (await copyText(value)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };
  return (
    <div className="flex items-start justify-between gap-3">
      <span className="shrink-0 text-muted-foreground text-xs">{label}</span>
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="min-w-0 truncate font-mono text-foreground text-xs" title={value}>
          {value}
        </span>
        <Tooltip content={`Copy ${label}`}>
          <button
            aria-label={`Copy ${label}`}
            className="shrink-0 cursor-pointer text-faint hover:text-foreground"
            onClick={copy}
            type="button"
          >
            {copied ? <CheckIcon className="size-3.5 text-green" /> : <CopyIcon className="size-3.5" />}
          </button>
        </Tooltip>
      </div>
    </div>
  );
}

export function MigrationList({ items, title, tone }: { items: string[]; title: string; tone: "amber" | "red" }) {
  const toneClass = tone === "red" ? "border-red/30 bg-red-soft text-red-bright" : "bg-amber-soft text-amber";
  return (
    <div className={cn("flex flex-col gap-1.5 rounded-lg border border-transparent px-3 py-2 text-xs", toneClass)}>
      <p>{title}</p>
      <ul className="flex flex-col gap-0.5 font-mono opacity-90">
        {items.map((name) => (
          <li className="truncate" key={name} title={name}>
            {name}
          </li>
        ))}
      </ul>
    </div>
  );
}

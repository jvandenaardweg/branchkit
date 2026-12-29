import { Button } from "@branchkit/ui/components/button";
import { Notice } from "@branchkit/ui/components/notice";
import { Tooltip } from "@branchkit/ui/components/tooltip";
import { cn } from "@branchkit/ui/lib/utils";
import type { ReactNode } from "react";

import { useCopiedFlash } from "../../hooks/use-copied-flash";
import { reveal } from "../../lib/reveal";
import { CheckIcon, CopyIcon } from "../icons";

// Row spacing comes from the wrapping Card's flex gap, so rows carry no padding.
// `title` lets callers supply the truncation-reveal text for a ReactNode value (a string value uses itself).
export function DetailRow({ label, value, mono, title }: { label: string; mono?: boolean; title?: string; value: ReactNode }) {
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
  return (
    <div className="flex items-start justify-between gap-3">
      <span className="shrink-0 text-muted-foreground text-xs">{label}</span>
      <div className="flex min-w-0 items-center gap-1.5">
        {/* The tooltip explains the click; the native title reveals the start-truncated full path (rule 9). */}
        <Tooltip content="Open in file manager">
          <Button
            className="block min-w-0 shrink overflow-hidden text-ellipsis text-left"
            dir="rtl"
            inline
            onClick={() => reveal(value)}
            size="xs"
            title={value}
            variant="reveal"
          >
            <bdi>{value}</bdi>
          </Button>
        </Tooltip>
        <CopyButton label="Copy path" value={value} />
      </div>
    </div>
  );
}

/** A read-only value row with a copy button — like {@link PathField} but for a plain identifier (no file-manager reveal). */
export function CopyField({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <span className="shrink-0 text-muted-foreground text-xs">{label}</span>
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="min-w-0 truncate font-mono text-foreground text-xs" title={value}>
          {value}
        </span>
        <CopyButton label={`Copy ${label}`} value={value} />
      </div>
    </div>
  );
}

/** The ghost copy icon shared by {@link PathField} and {@link CopyField}; flips to a check after a successful copy. */
function CopyButton({ label, value }: { label: string; value: string }) {
  const { copied, copy } = useCopiedFlash();

  return (
    <Tooltip content={label}>
      <Button aria-label={label} className="-my-1.5 shrink-0" onClick={() => copy(value)} size="icon-xs" variant="ghost">
        {copied ? <CheckIcon className="size-3.5 text-green" /> : <CopyIcon className="size-3.5" />}
      </Button>
    </Tooltip>
  );
}

export function MigrationList({ items, title, tone }: { items: string[]; title: string; tone: "amber" | "red" }) {
  return (
    <Notice className="flex flex-col gap-1.5" tone={tone}>
      <p>{title}</p>
      <ul className="flex flex-col gap-0.5 font-mono opacity-90">
        {items.map((name) => (
          <li className="truncate" key={name} title={name}>
            {name}
          </li>
        ))}
      </ul>
    </Notice>
  );
}

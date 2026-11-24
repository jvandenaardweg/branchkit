import { Alert } from "@branchkit/ui/components/alert";
import type { Tone } from "@branchkit/ui/components/badge";
import { cn } from "@branchkit/ui/lib/utils";
import type * as React from "react";

export type NoticeTone = Extract<Tone, "amber" | "green" | "red">;
type Size = NonNullable<React.ComponentProps<typeof Alert>["size"]>;

interface NoticeProps extends React.ComponentProps<"div"> {
  /** Edge-to-edge strip under a header: square corners, bottom border only. */
  flush?: boolean;
  /** Toned border only (no fill, inherited text colors) — a set-apart block such as a danger zone; not announced as an alert. */
  outline?: boolean;
  size?: Size;
  tone: NoticeTone;
}

/**
 * Semantic callout block on the shadcn Alert. Status tones only — never use
 * these colors for focus states. Provider-free by design: it must render
 * inside the error boundary before any app providers mount.
 */
export function Notice({ className, flush = false, outline = false, size = "sm", tone, ...props }: NoticeProps) {
  return (
    <Alert
      className={cn(flush && "rounded-none border-x-0 border-t-0", className)}
      // A static outlined block isn't a live callout, so it drops Alert's role="alert".
      role={outline ? undefined : "alert"}
      size={size}
      variant={outline ? `${tone}-outline` : tone}
      {...props}
    />
  );
}

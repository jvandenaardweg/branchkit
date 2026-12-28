import { cn } from "@branchkit/ui/lib/utils";
import { Fragment } from "react";

import { CheckIcon } from "../icons";

export interface Step {
  id: string;
  label: string;
}

/**
 * Horizontal progress rail for a multi-step flow. Steps before `current` render a green
 * check (done), the `current` step reads as filled/`text-foreground`, and upcoming steps are
 * dark dots with a faint label (`text-faint`). Token-styled; no Base UI needed. `current` is the id
 * of the active step — an id not in `steps` marks every step upcoming.
 */
export function StepIndicator({ steps, current }: { steps: Step[]; current: string }) {
  const currentIndex = steps.findIndex((step) => step.id === current);

  return (
    <div className="flex items-center gap-2" role="list">
      {steps.map((step, index) => {
        const status = currentIndex >= 0 && index < currentIndex ? "done" : index === currentIndex ? "current" : "upcoming";

        return (
          <Fragment key={step.id}>
            {index > 0 ? <span aria-hidden className="h-px flex-1 bg-border" /> : null}
            <span aria-current={status === "current" ? "step" : undefined} className="flex items-center gap-1.5" role="listitem">
              <Marker status={status} />
              {status === "current" ? (
                <span className="sr-only">
                  Step {index + 1} of {steps.length}:{" "}
                </span>
              ) : null}
              <span
                className={cn(
                  "whitespace-nowrap font-medium text-sm",
                  status === "current" ? "text-foreground" : status === "done" ? "text-muted-foreground" : "text-faint"
                )}
              >
                {step.label}
              </span>
            </span>
          </Fragment>
        );
      })}
    </div>
  );
}

function Marker({ status }: { status: "current" | "done" | "upcoming" }) {
  if (status === "done") {
    return (
      <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-green text-black">
        <CheckIcon className="size-2.5" strokeWidth={3} />
      </span>
    );
  }

  if (status === "current") {
    return (
      <span className="flex size-4 shrink-0 items-center justify-center rounded-full border-2 border-foreground bg-background">
        <span className="size-1.5 rounded-full bg-foreground" />
      </span>
    );
  }

  return <span className="size-4 shrink-0 rounded-full border border-border-strong bg-background" />;
}

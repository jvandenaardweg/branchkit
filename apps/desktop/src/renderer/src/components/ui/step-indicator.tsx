import { Fragment } from "react";
import { cn } from "../../lib/cn";

export interface Step {
  id: string;
  label: string;
}

/**
 * Horizontal progress rail for a multi-step flow. Steps before `current` render a green
 * check (done), the `current` step reads as filled/`text-text`, and upcoming steps are
 * dark dots with a faint label (`text-faint`). Token-styled; no Base UI needed. `current` is the id
 * of the active step — an id not in `steps` marks every step upcoming.
 */
export function StepIndicator({ steps, current }: { steps: Step[]; current: string }) {
  const currentIndex = steps.findIndex((step) => step.id === current);
  return (
    <div className="flex items-center gap-2">
      {steps.map((step, index) => {
        const status = currentIndex >= 0 && index < currentIndex ? "done" : index === currentIndex ? "current" : "upcoming";
        return (
          <Fragment key={step.id}>
            {index > 0 ? <span aria-hidden className="h-px flex-1 bg-line" /> : null}
            <span className="flex items-center gap-1.5">
              <Marker status={status} />
              <span
                className={cn(
                  "whitespace-nowrap font-medium text-sm",
                  status === "current" ? "text-text" : status === "done" ? "text-muted" : "text-faint"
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
        <svg aria-hidden className="size-2.5" fill="none" stroke="currentColor" strokeWidth={3} viewBox="0 0 24 24">
          <path d="M20 6 9 17l-5-5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
    );
  }
  if (status === "current") {
    return (
      <span className="flex size-4 shrink-0 items-center justify-center rounded-full border-2 border-text bg-bg">
        <span className="size-1.5 rounded-full bg-text" />
      </span>
    );
  }
  return <span className="size-4 shrink-0 rounded-full border border-line-strong bg-bg" />;
}

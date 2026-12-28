/**
 * Looping fake-terminal demo for the setup wizard's CLI step: types
 * `branchkit-desktop ensure`, plays the CLI's spinner→checkmark checklist (labels
 * mirror worktree-ops' clone step and provision's env log line), holds the
 * done state, then restarts. One interval advances a tick counter and every
 * frame derives purely from it; prefers-reduced-motion renders the finished
 * frame statically.
 */

import { cn } from "@branchkit/ui/lib/utils";
import { useEffect, useMemo, useState } from "react";

const TICK_MS = 60;
const COMMAND = "branchkit-desktop ensure";
const STEPS = ["create app_dev_feature_x from app_snapshot", "wrote DATABASE_URL to .env.local"] as const;
// The CLI renderer's braille spinner (cli/output.ts), at its ~120ms cadence (2 ticks).
const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

// Phase boundaries in ticks: idle prompt → typing → beat → step 1 runs → step 2 runs → done hold.
const TYPE_START = 8;
const TYPE_END = TYPE_START + COMMAND.length;
const STEP1_START = TYPE_END + 5;
const STEP2_START = STEP1_START + 20;
const DONE_START = STEP2_START + 12;
const LOOP_TICKS = DONE_START + 40;

type StepState = "pending" | "active" | "done";

function StepLine({ label, state, tick }: { label: string; state: StepState; tick: number }) {
  if (state === "pending") {
    return null;
  }

  // The leading glyph sits in a fixed-width slot: spinner and checkmark come from
  // different fallback fonts with different advance widths, so inline flow would
  // nudge the label when one replaces the other.
  return (
    <p className="flex text-muted-foreground">
      <span className={cn("w-4 shrink-0", state === "done" && "text-green")}>
        {state === "done" ? "✓" : SPINNER_FRAMES[Math.floor(tick / 2) % SPINNER_FRAMES.length]}
      </span>
      <span>{label}</span>
    </p>
  );
}

function TerminalLines({ cursorVisible, tick }: { cursorVisible: boolean; tick: number }) {
  const typed = COMMAND.slice(0, Math.max(0, Math.min(tick - TYPE_START, COMMAND.length)));
  const stepState = (start: number, end: number): StepState => (tick >= end ? "done" : tick >= start ? "active" : "pending");

  return (
    <div className="flex flex-col gap-1">
      <p className="text-foreground">
        <span className="text-muted-foreground">$ </span>
        {typed}
        {cursorVisible ? <span className="text-muted-foreground">▍</span> : null}
      </p>
      <StepLine label={STEPS[0]} state={stepState(STEP1_START, STEP2_START)} tick={tick} />
      <StepLine label={STEPS[1]} state={stepState(STEP2_START, DONE_START)} tick={tick} />
    </div>
  );
}

export function CliDemoTerminal() {
  const animate = useMemo(() => !window.matchMedia("(prefers-reduced-motion: reduce)").matches, []);
  const [tick, setTick] = useState(animate ? 0 : DONE_START);

  useEffect(() => {
    if (!animate) {
      return;
    }

    // ~16 renders/sec — pause while the document is hidden (Chromium only
    // throttles background timers when the window is fully hidden, and even
    // then this animation has no audience).
    let id: ReturnType<typeof setInterval> | null = null;

    const sync = () => {
      if (document.hidden) {
        if (id !== null) {
          clearInterval(id);
          id = null;
        }
      } else {
        id ??= setInterval(() => setTick((t) => (t + 1) % LOOP_TICKS), TICK_MS);
      }
    };

    sync();
    document.addEventListener("visibilitychange", sync);

    return () => {
      document.removeEventListener("visibilitychange", sync);

      if (id !== null) {
        clearInterval(id);
      }
    };
  }, [animate]);

  const cursorVisible = animate && tick < STEP1_START && Math.floor(tick / 5) % 2 === 0;

  return (
    // Not a Card: terminals read darker than surfaces, so this drops to the window
    // background instead of the inset surface tokens.
    <div className="overflow-hidden rounded-lg border border-border bg-background">
      <div aria-hidden className="flex items-center gap-1.5 border-border border-b px-3 py-2">
        <span className="size-2 rounded-full bg-surface-3" />
        <span className="size-2 rounded-full bg-surface-3" />
        <span className="size-2 rounded-full bg-surface-3" />
      </div>
      <div className="relative p-3 text-left font-mono text-xs">
        {/* Invisible finished frame reserves the final height (even when lines wrap), so the
            box never grows as the loop plays; the live frame overlays it. */}
        <div aria-hidden className="invisible">
          <TerminalLines cursorVisible={false} tick={DONE_START} />
        </div>
        <div className="absolute inset-x-3 top-3">
          <TerminalLines cursorVisible={cursorVisible} tick={tick} />
        </div>
      </div>
    </div>
  );
}

/**
 * The circular header icon at the top of each onboarding wizard step, keyed by the
 * step so the glyph matches the content: database (project) · terminal (cli) ·
 * bot (agent hooks) · check (done). One component so every step's header tile
 * stays identical in size, shape, and tint.
 */
import type { WizardStep } from "@shared/setup-wizard-model";

import { BotIcon, CheckIcon, DatabaseIcon, TerminalIcon } from "./icons";

const STEP_ICONS: Record<WizardStep, typeof DatabaseIcon> = {
  project: DatabaseIcon,
  cli: TerminalIcon,
  hooks: BotIcon,
  done: CheckIcon,
};

export function SetupStepIcon({ step }: { step: WizardStep }) {
  const Icon = STEP_ICONS[step];

  return (
    <div className="mx-auto flex size-14 items-center justify-center rounded-full bg-surface-2 text-primary">
      <Icon className="size-7" />
    </div>
  );
}

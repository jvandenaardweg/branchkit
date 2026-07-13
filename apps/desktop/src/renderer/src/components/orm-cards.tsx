/**
 * The ORM/adapter picker: three selectable cards (Prisma, Drizzle, Other) that set the
 * project's migration type. Used by the onboarding wizard's project form and by project
 * settings → Migrations. In the wizard, auto-detection (repo scan + connection probe)
 * pre-selects a card and marks it with a "Detected" badge; clicking another card
 * overrides it — the parent owns that state and the selected type's consequences
 * (migrations path, promote guards), this component only renders and reports clicks.
 * A null `value` renders the group with nothing selected (the wizard, pre-detection).
 *
 * The Prisma/Drizzle brand marks are inlined here (from simple-icons) rather than in
 * icons.tsx, which is reserved for lucide re-exports; they render in currentColor so
 * they tint like every other icon in the dark UI.
 */
import { Badge } from "@branchkit/ui/components/badge";
import { useFieldControlContext } from "@branchkit/ui/components/labeled-field";
import { cn } from "@branchkit/ui/lib/utils";
import type { MigrationType } from "@shared/domain";
import type { ComponentProps, ComponentType, KeyboardEvent } from "react";

import { CircleCheckIcon, CircleIcon, DatabaseIcon } from "./icons";

function PrismaLogoIcon(props: ComponentProps<"svg">) {
  return (
    <svg aria-hidden fill="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" {...props}>
      <path d="M21.8068 18.2848L13.5528.7565c-.207-.4382-.639-.7273-1.1286-.7541-.5023-.0293-.9523.213-1.2062.6253L2.266 15.1271c-.2773.4518-.2718 1.0091.0158 1.4555l4.3759 6.7786c.2608.4046.7127.6388 1.1823.6388.1332 0 .267-.0188.3987-.0577l12.7019-3.7568c.3891-.1151.7072-.3904.8737-.7553s.1633-.7828-.0075-1.1454zm-1.8481.7519L9.1814 22.2242c-.3292.0975-.6448-.1873-.5756-.5194l3.8501-18.4386c.072-.3448.5486-.3996.699-.0803l7.1288 15.138c.1344.2856-.019.6224-.325.7128z" />
    </svg>
  );
}

function DrizzleLogoIcon(props: ComponentProps<"svg">) {
  return (
    <svg aria-hidden fill="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" {...props}>
      <path d="M5.353 11.823a1.036 1.036 0 0 0-.395-1.422 1.063 1.063 0 0 0-1.437.399L.138 16.702a1.035 1.035 0 0 0 .395 1.422 1.063 1.063 0 0 0 1.437-.398l3.383-5.903Zm11.216 0a1.036 1.036 0 0 0-.394-1.422 1.064 1.064 0 0 0-1.438.399l-3.382 5.902a1.036 1.036 0 0 0 .394 1.422c.506.283 1.15.104 1.438-.398l3.382-5.903Zm7.293-4.525a1.036 1.036 0 0 0-.395-1.422 1.062 1.062 0 0 0-1.437.399l-3.383 5.902a1.036 1.036 0 0 0 .395 1.422 1.063 1.063 0 0 0 1.437-.399l3.383-5.902Zm-11.219 0a1.035 1.035 0 0 0-.394-1.422 1.064 1.064 0 0 0-1.438.398l-3.382 5.903a1.036 1.036 0 0 0 .394 1.422c.506.282 1.15.104 1.438-.399l3.382-5.902Z" />
    </svg>
  );
}

const CARDS: { type: MigrationType; label: string; Icon: ComponentType<ComponentProps<"svg">> }[] = [
  { type: "prisma", label: "Prisma", Icon: PrismaLogoIcon },
  { type: "drizzle", label: "Drizzle", Icon: DrizzleLogoIcon },
  { type: "none", label: "Other", Icon: DatabaseIcon },
];

export function OrmCards({
  value,
  detected = null,
  onSelect,
}: {
  /** The selected type, or null when nothing is selected yet (the wizard, before detection has run). */
  value: MigrationType | null;
  /** The auto-detected type, if any — gets the "Detected" badge (independent of selection). */
  detected?: MigrationType | null;
  onSelect: (type: MigrationType) => void;
}) {
  // The cards are one exclusive choice → radiogroup with roving focus (one tab stop,
  // arrows move+select), named by the enclosing Field's label when there is one.
  const fieldCtx = useFieldControlContext();
  const selectedIndex = CARDS.findIndex((card) => card.type === value);
  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const offset =
      event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (offset === 0) {
      return;
    }
    event.preventDefault();
    // With nothing selected the arrows select the end of the group they move toward.
    const next =
      selectedIndex === -1 ? CARDS[offset > 0 ? 0 : CARDS.length - 1] : CARDS[(selectedIndex + offset + CARDS.length) % CARDS.length];
    onSelect(next.type);
    event.currentTarget.closest('[role="radiogroup"]')?.querySelector<HTMLButtonElement>(`[data-orm="${next.type}"]`)?.focus();
  };
  return (
    <div
      aria-label={fieldCtx?.labelId ? undefined : "ORM"}
      aria-labelledby={fieldCtx?.labelId}
      className="grid grid-cols-3 gap-2"
      role="radiogroup"
    >
      {CARDS.map(({ type, label, Icon }, index) => {
        const selected = value === type;
        return (
          <button
            aria-checked={selected}
            className={cn(
              "relative flex cursor-pointer select-none flex-col items-center gap-2 rounded-lg border bg-surface-2 px-2 py-4 text-sm outline-none transition-colors focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
              selected ? "border-primary text-foreground" : "border-border text-muted-foreground hover:bg-surface-3"
            )}
            data-orm={type}
            key={type}
            onClick={() => onSelect(type)}
            onKeyDown={handleKeyDown}
            role="radio"
            // Roving tab stop; with nothing selected the group is still reachable via the first card.
            tabIndex={selectedIndex === -1 ? (index === 0 ? 0 : -1) : selected ? 0 : -1}
            type="button"
          >
            {/* Straddles the top border, centered — the top-right corner belongs to the
                radio indicator. Smaller than the stock badge; the cards are tiny. */}
            {detected === type ? (
              <Badge className="-top-2 absolute left-1/2 -translate-x-1/2 px-1.5 py-px text-[10px]" tone="green">
                Detected
              </Badge>
            ) : null}
            {selected ? (
              <CircleCheckIcon aria-hidden className="absolute top-1.5 right-1.5 size-3.5 text-green" />
            ) : (
              <CircleIcon aria-hidden className="absolute top-1.5 right-1.5 size-3.5 text-faint" />
            )}
            <Icon className="size-5 shrink-0" />
            <span className="font-medium">{label}</span>
          </button>
        );
      })}
    </div>
  );
}

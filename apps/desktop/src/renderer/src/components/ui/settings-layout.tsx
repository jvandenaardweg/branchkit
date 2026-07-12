import { Badge, DOT_TONES } from "@branchkit/ui/components/badge";
import { Button } from "@branchkit/ui/components/button";
import { FieldControlProvider } from "@branchkit/ui/components/labeled-field";
import { cn } from "@branchkit/ui/lib/utils";
import { type ComponentType, type ReactNode, type SVGProps, useId } from "react";

import { isMac } from "../../lib/platform";
import { CheckIcon, XIcon } from "../icons";

export type SaveState = "error" | "idle" | "saved" | "saving";

/** One entry in the settings sub-nav. `error` lights a red dot so a hidden section's blocking error stays visible. */
export interface SettingsNavItem {
  error?: boolean;
  group?: "main" | "more";
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  label: string;
  value: string;
}

interface SettingsLayoutProps {
  active: string;
  children: ReactNode;
  description?: ReactNode;
  nav: SettingsNavItem[];
  /** Leaves the settings screen — without it the only way out is re-clicking a sidebar row. */
  onClose?: () => void;
  onNavigate: (value: string) => void;
  status?: SaveState;
  title: ReactNode;
}

/**
 * Two-column settings shell (sub-nav + content pane) that sits beside the app's
 * project sidebar. The pane shows one section at a time, left-aligned and capped for
 * line length; the header carries the title, description, an autosave status pill,
 * and a close button back to where the user came from.
 */
export function SettingsLayout({ nav, active, onClose, onNavigate, title, description, status, children }: SettingsLayoutProps) {
  return (
    <div className="flex h-full min-h-0">
      <div className="w-60 shrink-0 overflow-y-auto border-border border-r p-3">
        <SettingsNav active={active} items={nav} onNavigate={onNavigate} />
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Frameless-mac drag strip: settings has no h-10 header like the topology screen,
            so without this the window can't be dragged right of the sidebar. */}
        {isMac ? <div className="app-drag h-10 shrink-0" /> : null}
        <div className="min-w-0 flex-1 overflow-y-auto">
          <div className="flex max-w-2xl flex-col gap-6 p-8">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                {/* text-lg: the same screen-title scale as SectionHeader, so settings doesn't read as a different app tier. */}
                <h1 className="font-semibold text-foreground text-lg">{title}</h1>
                {description ? <p className="mt-1 text-muted-foreground text-sm">{description}</p> : null}
              </div>
              <div className="flex shrink-0 items-center gap-3">
                {status ? <SaveStatus state={status} /> : null}
                {onClose ? (
                  <Button aria-label="Close settings" onClick={onClose} size="sm" square variant="ghost">
                    <XIcon />
                  </Button>
                ) : null}
              </div>
            </div>
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}

/** The settings sub-nav list. Reuses the project-sidebar row pattern; a `more` group is set off by a gap. */
export function SettingsNav({
  items,
  active,
  onNavigate,
}: {
  items: SettingsNavItem[];
  active: string;
  onNavigate: (value: string) => void;
}) {
  const main = items.filter((item) => item.group !== "more");
  const more = items.filter((item) => item.group === "more");
  return (
    <nav className="flex flex-col gap-1">
      {main.map((item) => (
        <SettingsNavRow active={item.value === active} item={item} key={item.value} onNavigate={onNavigate} />
      ))}
      {more.length > 0 ? (
        <div className="mt-3 flex flex-col gap-1 border-border border-t pt-3">
          {more.map((item) => (
            <SettingsNavRow active={item.value === active} item={item} key={item.value} onNavigate={onNavigate} />
          ))}
        </div>
      ) : null}
    </nav>
  );
}

function SettingsNavRow({ item, active, onNavigate }: { item: SettingsNavItem; active: boolean; onNavigate: (value: string) => void }) {
  const Icon = item.icon;
  return (
    <button
      aria-current={active ? "page" : undefined}
      className={cn(
        "relative flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-left text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
        // Selected reads brighter than the hover fill (surface-3 vs surface-2), so the
        // active section never looks merely hovered.
        active ? "bg-surface-3 text-foreground" : "text-muted-foreground hover:bg-surface-2 hover:text-foreground"
      )}
      onClick={() => onNavigate(item.value)}
      type="button"
    >
      <Icon className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate font-medium">{item.label}</span>
      {item.error ? <span className={cn("size-2 shrink-0 rounded-full", DOT_TONES.red)} /> : null}
    </button>
  );
}

/** A `<section>` heading block: title + optional description above its rows. */
export function SettingsSection({ title, description, children }: { title?: ReactNode; description?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col">
      {title || description ? (
        <div className="mb-3">
          {title ? <h2 className="font-medium text-foreground text-sm">{title}</h2> : null}
          {description ? <p className="mt-0.5 text-muted-foreground text-xs">{description}</p> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

interface SettingRowProps {
  control: ReactNode;
  description?: ReactNode;
  /** Optional full-width content under the label/control block but still inside the row (e.g. an illustration of the setting). */
  footer?: ReactNode;
  /** Optional — omit when the `control` already renders its own label (e.g. a Form* adapter). */
  label?: ReactNode;
  /** `stacked` puts the control full-width under the label (text inputs); `inline` right-aligns it (toggles/selects/buttons). */
  layout?: "inline" | "stacked";
}

/** One settings row: label + description on the left, control beside or below it, closed by a hairline divider. */
export function SettingRow({ label, description, control, footer, layout = "inline" }: SettingRowProps) {
  const uid = useId();
  const controlId = `${uid}-control`;
  const labelId = `${uid}-label`;
  const descriptionId = `${uid}-description`;
  const labelBlock =
    label || description ? (
      <div className="min-w-0">
        {/* A real <label htmlFor> so clicking the label focuses the control the row wraps (via FieldControlProvider). */}
        {label ? (
          <label className="block font-medium text-foreground text-sm" htmlFor={controlId} id={labelId}>
            {label}
          </label>
        ) : null}
        {description ? (
          <p className="mt-0.5 text-muted-foreground text-sm" id={descriptionId}>
            {description}
          </p>
        ) : null}
      </div>
    ) : null;

  return (
    <div className="border-border border-b py-5 last:border-b-0">
      <FieldControlProvider
        value={{ controlId, describedBy: description ? descriptionId : undefined, invalid: false, labelId: label ? labelId : undefined }}
      >
        {layout === "inline" ? (
          <div className="flex items-center justify-between gap-8">
            {labelBlock}
            <div className="shrink-0">{control}</div>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {labelBlock}
            <div className="w-full">{control}</div>
          </div>
        )}
        {footer ? <div className="mt-4">{footer}</div> : null}
      </FieldControlProvider>
    </div>
  );
}

/** Autosave status pill: idle renders nothing, saving/saved/error are small text/Badge indicators. */
export function SaveStatus({ state }: { state: SaveState }) {
  if (state === "idle") {
    return null;
  }
  if (state === "saving") {
    return <span className="shrink-0 text-faint text-xs">Saving…</span>;
  }
  if (state === "saved") {
    return (
      <Badge tone="green">
        <CheckIcon className="size-3" />
        Saved
      </Badge>
    );
  }
  return <Badge tone="red">Couldn't save</Badge>;
}

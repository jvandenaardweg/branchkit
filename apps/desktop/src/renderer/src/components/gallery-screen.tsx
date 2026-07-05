import type { MigrationSqlSummary } from "@shared/domain";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { ClaudeBrandIcon, CursorBrandIcon } from "./brand-icons";
import { EllipsisIcon } from "./icons";
import { MigrationRow } from "./migration-diff-screen";
import { Badge, DOT_TONES, TONES, type Tone } from "./ui/badge";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import { Checkbox, CheckboxField } from "./ui/checkbox";
import { Collapsible } from "./ui/collapsible";
import { ConfirmDialog } from "./ui/confirm-dialog";
import { EmptyState } from "./ui/empty-state";
import { Field } from "./ui/field";
import { FormCheckboxField, FormSegmentedControl, FormSelect, FormTextField } from "./ui/form";
import { Input, InputGroup } from "./ui/input";
import { Menu, MenuItem, MenuSeparator } from "./ui/menu";
import { Notice } from "./ui/notice";
import { Page } from "./ui/page";
import { SectionHeader, SectionTitle } from "./ui/section-header";
import { SegmentedControl } from "./ui/segmented-control";
import { Select } from "./ui/select";
import { StepIndicator } from "./ui/step-indicator";
import { useToast } from "./ui/toast";
import { Tooltip } from "./ui/tooltip";

const BUTTON_VARIANTS = ["default", "outline", "ghost", "destructive", "snapshot"] as const;
const BADGE_TONES = Object.keys(TONES) as Tone[];

/**
 * Dev-only component gallery (sidebar footer → "Components"). Every primitive and
 * variant in `components/ui/` must appear here — add new ones in the same change.
 */
export function GalleryScreen({ onClose }: { onClose: () => void }) {
  return (
    <Page className="max-w-3xl">
      <SectionHeader
        actions={
          <Button onClick={onClose} variant="ghost">
            Close
          </Button>
        }
        description="Dev-only reference of every primitive in components/ui. New primitives and variants land here in the same change."
        title="Components"
      />
      <ButtonsSection />
      <BadgesSection />
      <StepIndicatorSection />
      <BrandIconsSection />
      <FormSection />
      <FormRhfSection />
      <SelectSection />
      <CheckboxSection />
      <SegmentedSection />
      <MenuSection />
      <CollapsibleSection />
      <MigrationDiffSection />
      <CardsSection />
      <EmptyStateSection />
      <TooltipSection />
      <ToastSection />
      <ConfirmDialogSection />
      <SwatchSection />
    </Page>
  );
}

function ButtonsSection() {
  return (
    <Card>
      <SectionTitle>Button</SectionTitle>
      {(["default", "sm"] as const).map((size) => (
        <div className="flex flex-wrap items-center gap-2" key={size}>
          {BUTTON_VARIANTS.map((variant) => (
            <Button key={variant} size={size} variant={variant}>
              {variant}
            </Button>
          ))}
          <Button disabled size={size}>
            disabled
          </Button>
        </div>
      ))}
      <p className="text-muted text-xs">square (icon-only)</p>
      {(["default", "sm"] as const).map((size) => (
        <div className="flex flex-wrap items-center gap-2" key={`square-${size}`}>
          {BUTTON_VARIANTS.map((variant) => (
            <Button aria-label={`${variant} action`} key={variant} size={size} square variant={variant}>
              <EllipsisIcon />
            </Button>
          ))}
          <Button aria-label="disabled action" disabled size={size} square>
            <EllipsisIcon />
          </Button>
        </div>
      ))}
    </Card>
  );
}

function BadgesSection() {
  return (
    <Card>
      <SectionTitle>Badge, dot tones, Notice</SectionTitle>
      <div className="flex flex-wrap items-center gap-2">
        {BADGE_TONES.map((tone) => (
          <Badge key={tone} tone={tone}>
            {tone}
          </Badge>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {BADGE_TONES.map((tone) => (
          <Badge key={tone} size="count" tone={tone}>
            {tone.charAt(0).toUpperCase()}
          </Badge>
        ))}
        <span className="text-muted text-xs">size="count" — fixed 16px circle for a single number/glyph</span>
      </div>
      <div className="flex items-center gap-3">
        {BADGE_TONES.map((tone) => (
          <span className="flex items-center gap-1.5 text-muted text-xs" key={tone}>
            <span className={`inline-block size-2 rounded-full ${DOT_TONES[tone]}`} />
            {tone}
          </span>
        ))}
      </div>
      <Notice tone="red">Red notice (sm) — errors and blocked states.</Notice>
      <Notice tone="amber">Amber notice (sm) — warnings and overwrite advisories.</Notice>
      <Notice tone="green">Green notice (sm) — success confirmations.</Notice>
      <Notice size="md" tone="red">
        Red notice (md) — screen-level banner, e.g. Postgres unreachable.
      </Notice>
    </Card>
  );
}

const STEP_FIXTURE = [
  { id: "project", label: "Project" },
  { id: "cli", label: "CLI" },
  { id: "hooks", label: "Agent" },
  { id: "done", label: "Done" },
];

function StepIndicatorSection() {
  return (
    <Card>
      <SectionTitle>StepIndicator</SectionTitle>
      <Card variant="inset">
        <StepIndicator current="hooks" steps={STEP_FIXTURE} />
      </Card>
      <Card variant="inset">
        <StepIndicator current="project" steps={STEP_FIXTURE} />
      </Card>
      <Card variant="inset">
        <StepIndicator
          current="done"
          steps={[
            { id: "project", label: "Project" },
            { id: "done", label: "Done" },
          ]}
        />
      </Card>
      <p className="text-faint text-xs">
        Done = green check, current = filled/text, upcoming = dark dot. The wizard drops the Agent step when a repo is already fully
        configured.
      </p>
    </Card>
  );
}

function BrandIconsSection() {
  return (
    <Card>
      <SectionTitle>Brand marks</SectionTitle>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex flex-col items-center gap-1">
          <span className="flex size-8 items-center justify-center rounded-lg bg-panel-2">
            <ClaudeBrandIcon className="size-5 text-claude" />
          </span>
          <span className="text-faint text-xs">Claude · text-claude</span>
        </div>
        <div className="flex flex-col items-center gap-1">
          <span className="flex size-8 items-center justify-center rounded-lg bg-panel-2">
            <CursorBrandIcon className="size-5 text-text" />
          </span>
          <span className="text-faint text-xs">Cursor · text-text</span>
        </div>
      </div>
      <p className="text-faint text-xs">Own filled SVGs (not the stroked icons.tsx base); consumers tint via currentColor.</p>
    </Card>
  );
}

function FormSection() {
  const [value, setValue] = useState("");
  return (
    <Card>
      <SectionTitle>Input + Field</SectionTitle>
      <div className="grid grid-cols-2 gap-3">
        <Field hint="With a hint. Inputs are mono by default." label="Field with hint">
          <Input onChange={(e) => setValue(e.target.value)} placeholder="postgres://…" value={value} />
        </Field>
        <Field error="This value is not valid." label="Field with error">
          <Input defaultValue="bad value" />
        </Field>
        <Field label="Disabled">
          <Input disabled placeholder="derived elsewhere" />
        </Field>
        <Field hint="mono={false} for prose values." label="Prose input">
          <Input mono={false} placeholder="My App" />
        </Field>
      </div>
      <Field hint="InputGroup: bare input + adjacent button under one border." label="Input group">
        <InputGroup>
          <Input readOnly value="postgres://postgres@localhost:5432/app_dev" variant="bare" />
          <button className="flex shrink-0 items-center border-line border-l px-2 text-text text-xs hover:bg-panel-2" type="button">
            copy
          </button>
        </InputGroup>
      </Field>
    </Card>
  );
}

function FormRhfSection() {
  const { control } = useForm({
    defaultValues: { name: "", adapter: "prisma" as "none" | "prisma", auto: false, show: "db" as "all" | "db" },
    mode: "onTouched",
  });
  return (
    <Card>
      <SectionTitle>Form (react-hook-form)</SectionTitle>
      <p className="text-faint text-xs">useController adapters over the primitives — same look, bound to a form via a shared control.</p>
      <div className="grid grid-cols-2 gap-3">
        <FormTextField control={control} hint="Bound via useController." label="Name" mono={false} name="name" placeholder="My App" />
        <FormSelect
          control={control}
          label="Adapter"
          name="adapter"
          options={[
            { label: "Prisma", value: "prisma" },
            { label: "None", value: "none" },
          ]}
        />
      </div>
      <FormCheckboxField control={control} hint="Bound to a boolean field." label="Provision new worktrees automatically" name="auto" />
      <FormSegmentedControl
        control={control}
        label="Show"
        name="show"
        options={[
          { label: "With DB", value: "db" },
          { label: "All", value: "all" },
        ]}
      />
    </Card>
  );
}

function SelectSection() {
  const [adapter, setAdapter] = useState<"none" | "prisma">("prisma");
  const [inline, setInline] = useState<"a" | "b" | "c">("a");
  return (
    <Card>
      <SectionTitle>Select</SectionTitle>
      <div className="grid grid-cols-2 gap-3">
        <Field hint="Keyboard: arrows, Enter, typeahead." label="Default variant">
          <Select
            onValueChange={setAdapter}
            options={[
              { label: "Prisma", value: "prisma" },
              { label: "None", value: "none" },
            ]}
            value={adapter}
          />
        </Field>
        <Field hint="Inline variant inside a labeled shell." label="Inline variant">
          <div className="flex h-8 w-fit items-stretch overflow-hidden rounded-lg border border-line bg-panel-2">
            <span className="flex items-center border-line border-r px-3 text-muted text-xs">Worktree</span>
            <Select
              mono={false}
              onValueChange={setInline}
              options={[
                { label: "feature/checkout", value: "a" },
                { label: "fix/login-loop", value: "b" },
                { label: "main", value: "c" },
              ]}
              value={inline}
              variant="inline"
            />
          </div>
        </Field>
      </div>
    </Card>
  );
}

function CheckboxSection() {
  const [bare, setBare] = useState(true);
  const [withHint, setWithHint] = useState(false);
  return (
    <Card>
      <SectionTitle>Checkbox</SectionTitle>
      <div className="flex items-center gap-3">
        <Checkbox checked={bare} onCheckedChange={setBare} />
        <Checkbox checked disabled onCheckedChange={() => {}} />
        <span className="text-muted text-xs">bare + disabled</span>
      </div>
      <CheckboxField
        checked={withHint}
        hint="CheckboxField lays the checkbox out with a label and hint as one clickable row."
        label="Provision new worktrees automatically"
        onCheckedChange={setWithHint}
      />
    </Card>
  );
}

function SegmentedSection() {
  const [show, setShow] = useState<"all" | "db">("db");
  return (
    <Card>
      <SectionTitle>SegmentedControl</SectionTitle>
      <SegmentedControl
        leading="Show"
        onValueChange={setShow}
        options={[
          { label: "With DB", value: "db" },
          { label: "All", value: "all" },
        ]}
        value={show}
      />
    </Card>
  );
}

function MenuSection() {
  return (
    <Card>
      <SectionTitle>Menu</SectionTitle>
      <div className="flex items-center gap-3">
        <Menu
          trigger={
            <Button aria-label="More actions" size="sm" variant="ghost">
              <EllipsisIcon />
            </Button>
          }
        >
          <MenuItem onClick={() => {}}>Protect database</MenuItem>
          <MenuItem onClick={() => {}}>Reveal in file manager</MenuItem>
          <MenuSeparator />
          <MenuItem disabled onClick={() => {}}>
            Disabled item
          </MenuItem>
          <MenuItem onClick={() => {}} variant="destructive">
            Drop database…
          </MenuItem>
        </Menu>
        <span className="text-muted text-xs">Overflow menu for rare/secondary actions. Keyboard: arrows, Enter, Esc.</span>
      </div>
    </Card>
  );
}

function CollapsibleSection() {
  return (
    <Card>
      <SectionTitle>Collapsible</SectionTitle>
      <Card variant="inset">
        <Collapsible label="history">
          <p className="text-muted text-xs">Closed by default — the chevron rotates and the height animates open.</p>
        </Collapsible>
      </Card>
      <Card variant="inset">
        <Collapsible defaultOpen label="history">
          <p className="text-muted text-xs">This one starts open via defaultOpen.</p>
        </Collapsible>
      </Card>
    </Card>
  );
}

const DIFF_FIXTURES: MigrationSqlSummary[] = [
  {
    migration: "20260701093012_add_citext",
    relation: "ahead",
    counts: { destructive: 1, total: 3, warn: 1 },
    statements: [
      { kind: "drop_column", severity: "destructive", sql: 'ALTER TABLE "users" DROP COLUMN "email";' },
      { kind: "alter_column_type", severity: "warn", sql: 'ALTER TABLE "users" ALTER COLUMN "name" TYPE varchar(120);' },
      { kind: "other", severity: "info", sql: 'CREATE INDEX "users_name_idx" ON "users" ("name");' },
    ],
  },
  {
    migration: "20260703081200_backfill_fn",
    relation: "pending",
    counts: { destructive: 0, total: 2, warn: 1 },
    statements: [
      { kind: "drop_index", severity: "warn", sql: 'DROP INDEX "users_old_idx";' },
      { kind: "other", severity: "info", sql: "CREATE FUNCTION backfill() RETURNS void AS $$ BEGIN END $$ LANGUAGE plpgsql;" },
    ],
  },
  {
    migration: "20260630150000_users_email",
    relation: "behind",
    counts: { destructive: 0, total: 0, warn: 0 },
    statements: [],
    unreadable: true,
  },
];

function MigrationDiffSection() {
  return (
    <Card>
      <SectionTitle>Collapsible (rich label) + schema-diff rows</SectionTitle>
      <Card variant="inset">
        <Collapsible
          defaultOpen
          label={
            <span className="flex items-center gap-2">
              <span className="font-mono text-text text-xs">rich ReactNode label</span>
              <Badge tone="red">2 destructive</Badge>
            </span>
          }
        >
          <p className="text-muted text-xs">
            Collapsible now accepts a ReactNode label — a migration name plus severity badges live in the trigger.
          </p>
        </Collapsible>
      </Card>
      {/* Flat schema-diff list: left severity rail + line-numbered SQL (destructive fixture starts open). */}
      <div className="divide-y divide-line border-line border-t border-b">
        {DIFF_FIXTURES.map((migration) => (
          <MigrationRow key={migration.migration} migration={migration} />
        ))}
      </div>
    </Card>
  );
}

function CardsSection() {
  return (
    <Card>
      <SectionTitle>Card</SectionTitle>
      <Card variant="inset">
        <p className="text-muted text-xs">inset — nested panel surface (bg-panel-2, rounded-lg).</p>
      </Card>
      <Card as="fieldset" legend="fieldset legend" variant="inset">
        <p className="text-muted text-xs">as="fieldset" with a legend.</p>
      </Card>
      <Card className="p-4" variant="shell">
        <p className="text-muted text-xs">shell — screen-level container (rounded-2xl, no default padding).</p>
      </Card>
    </Card>
  );
}

function EmptyStateSection() {
  return (
    <Card>
      <SectionTitle>EmptyState</SectionTitle>
      <EmptyState description="Optional description line." title="Plain empty state" />
      <EmptyState title="Red tone for errors" tone="red" />
      <EmptyState description="Card variant wraps the message in a dashed shell." title="No linked worktrees" variant="card" />
    </Card>
  );
}

function TooltipSection() {
  return (
    <Card>
      <SectionTitle>Tooltip</SectionTitle>
      <div className="flex items-center gap-3">
        <Tooltip content="Explanatory hover content only — truncated-text reveal keeps native title=.">
          <Button variant="outline">Hover me</Button>
        </Tooltip>
        <Tooltip content="protected" side="bottom">
          <span className={`inline-block size-2 rounded-full ${DOT_TONES.green}`} />
        </Tooltip>
      </div>
    </Card>
  );
}

function ToastSection() {
  const toast = useToast();
  return (
    <Card>
      <SectionTitle>Toast</SectionTitle>
      <div className="flex flex-wrap gap-2">
        <Button
          onClick={() => toast({ description: "The worktree database is now the base.", title: "Promote complete" })}
          variant="outline"
        >
          Success toast
        </Button>
        <Button
          onClick={() =>
            toast({ description: "The base may be partially replaced — check the backups.", title: "Promote failed", tone: "red" })
          }
          variant="outline"
        >
          Failure toast
        </Button>
      </div>
      <p className="text-faint text-xs">Auto-dismiss after 5s; hover pauses the timer. Fired by finished actions via use-action-runner.</p>
    </Card>
  );
}

function ConfirmDialogSection() {
  const [open, setOpen] = useState<"busy" | "destructive" | "snapshot" | "typed" | null>(null);
  const [busy, setBusy] = useState(false);
  const closeAll = () => setOpen(null);
  return (
    <Card>
      <SectionTitle>ConfirmDialog</SectionTitle>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => setOpen("destructive")} variant="destructive">
          Destructive
        </Button>
        <Button onClick={() => setOpen("typed")} variant="destructive">
          Type-to-confirm
        </Button>
        <Button onClick={() => setOpen("snapshot")} variant="snapshot">
          Snapshot + advisory
        </Button>
        <Button onClick={() => setOpen("busy")} variant="snapshot">
          Simulated busy
        </Button>
      </div>
      <ConfirmDialog
        confirmLabel="Confirm drop"
        description="Drops the database. All branch-local data is lost."
        onConfirm={closeAll}
        onOpenChange={(next) => !next && closeAll()}
        open={open === "destructive"}
        title="Drop database?"
        tone="destructive"
      />
      <ConfirmDialog
        confirmLabel="Drop databases + delete project"
        description="Deleting removes this project from the app and drops every managed database."
        onConfirm={closeAll}
        onOpenChange={(next) => !next && closeAll()}
        open={open === "typed"}
        title="Delete project?"
        tone="destructive"
        typeToConfirm={{ expected: "app_development", prompt: "Type the base database name to confirm:" }}
      />
      <ConfirmDialog
        confirmLabel="Confirm restore"
        description="Overwrites base and snapshot; the current base is saved as a new backup first."
        onConfirm={closeAll}
        onOpenChange={(next) => !next && closeAll()}
        open={open === "snapshot"}
        title="Restore backup?"
        tone="snapshot"
      >
        <Notice tone="amber">2 migration(s) behind the main checkout — run your migrations after restoring.</Notice>
      </ConfirmDialog>
      <ConfirmDialog
        busy={busy}
        busyLabel="promoting…"
        confirmLabel="Promote to base"
        description="Confirm starts a 3-second fake run; both buttons lock while it's busy."
        onConfirm={() => {
          setBusy(true);
          setTimeout(() => {
            setBusy(false);
            closeAll();
          }, 3000);
        }}
        onOpenChange={(next) => !next && closeAll()}
        open={open === "busy"}
        title="Promote branch?"
        tone="snapshot"
      />
    </Card>
  );
}

const RADII = [
  { className: "rounded-2xl", label: "2xl · screen shells" },
  { className: "rounded-xl", label: "xl · page cards, dialogs" },
  { className: "rounded-lg", label: "lg · inset cards, segmented" },
  { className: "rounded-md", label: "md · controls" },
];

const SURFACES = [
  { className: "bg-panel", label: "panel · page card" },
  { className: "bg-panel-2", label: "panel-2 · nested/inset" },
  { className: "bg-panel-3", label: "panel-3 · hover/active" },
];

function SwatchSection() {
  return (
    <Card>
      <SectionTitle>Radius + surface reference</SectionTitle>
      <div className="flex flex-wrap gap-3">
        {RADII.map((radius) => (
          <div className="flex flex-col items-center gap-1" key={radius.className}>
            <div className={`size-14 border border-line bg-panel-2 ${radius.className}`} />
            <span className="text-faint text-xs">{radius.label}</span>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-3">
        {SURFACES.map((surface) => (
          <div className="flex flex-col items-center gap-1" key={surface.className}>
            <div className={`size-14 rounded-lg border border-line ${surface.className}`} />
            <span className="text-faint text-xs">{surface.label}</span>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-3">
        <div className="flex flex-col items-center gap-1">
          <div className="size-14 rounded-lg border border-line bg-claude" />
          <span className="text-faint text-xs">claude · brand tint</span>
        </div>
      </div>
      <p className="text-faint text-xs">
        Focus is always neutral (line-selected); green/amber/red are status tones, never focus. `claude` is a brand tint only.
      </p>
    </Card>
  );
}

import { Alert, AlertDescription, AlertTitle } from "@branchkit/ui/components/alert";
import { Badge, DOT_TONES, TONES, type Tone } from "@branchkit/ui/components/badge";
import { BUTTON_VARIANT_KEYS, Button } from "@branchkit/ui/components/button";
import { ButtonGroup, ButtonGroupSeparator, ButtonGroupText } from "@branchkit/ui/components/button-group";
import { Card } from "@branchkit/ui/components/card";
import { Checkbox } from "@branchkit/ui/components/checkbox";
import { CheckboxField } from "@branchkit/ui/components/checkbox-field";
import { Collapsible } from "@branchkit/ui/components/collapsible";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@branchkit/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@branchkit/ui/components/dropdown-menu";
import { EmptyState } from "@branchkit/ui/components/empty-state";
import { Input } from "@branchkit/ui/components/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@branchkit/ui/components/input-group";
import { Label } from "@branchkit/ui/components/label";
import { LabeledField } from "@branchkit/ui/components/labeled-field";
import { Notice } from "@branchkit/ui/components/notice";
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from "@branchkit/ui/components/popover";
import { SegmentedControl } from "@branchkit/ui/components/segmented-control";
import { SimpleSelect } from "@branchkit/ui/components/select-simple";
import { Separator } from "@branchkit/ui/components/separator";
import { Spinner } from "@branchkit/ui/components/spinner";
import { Switch } from "@branchkit/ui/components/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@branchkit/ui/components/tabs";
import { Textarea } from "@branchkit/ui/components/textarea";
import { Toggle } from "@branchkit/ui/components/toggle";
import { ToggleGroup, ToggleGroupItem } from "@branchkit/ui/components/toggle-group";
import { Tooltip } from "@branchkit/ui/components/tooltip";
import type { IntegrationStatus } from "@shared/api";
import type { MigrationSqlSummary } from "@shared/domain";
import { useState } from "react";
import { useForm } from "react-hook-form";

import { ClaudeBrandIcon, CodexBrandIcon, CursorBrandIcon } from "./brand-icons";
import { CliDemoTerminal } from "./cli-demo-terminal";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  EllipsisIcon,
  KeyRoundIcon,
  MergeIcon,
  PuzzleIcon,
  RefreshIcon,
  SettingsIcon,
  TagIcon,
  WarningIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "./icons";
import { HookToolRow } from "./integration-card-parts";
import { DiffLoading, MigrationRow } from "./schema-diff-view";
import { SetupStepIcon } from "./setup-step-icon";
import { type StatusTone, StatusToneIcon } from "./status-pill";
import { ConfirmDialog } from "./ui/confirm-dialog";
import { FormCheckboxField, FormInput, FormSegmentedControl, FormSelect, FormSwitch } from "./ui/form";
import { Page } from "./ui/page";
import { SectionHeader, SectionTitle } from "./ui/section-header";
import { type SaveState, SaveStatus, SettingRow, SettingsNav, type SettingsNavItem, SettingsSection } from "./ui/settings-layout";
import { StepIndicator } from "./ui/step-indicator";
import { useToast } from "./ui/toast";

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
      <ButtonGroupSection />
      <BadgesSection />
      <StatusIconsSection />
      <SpinnerSection />
      <StepIndicatorSection />
      <SetupStepIconSection />
      <CliDemoTerminalSection />
      <HookToolRowSection />
      <BrandIconsSection />
      <FormSection />
      <FormRhfSection />
      <SelectSection />
      <CheckboxSection />
      <SwitchSection />
      <SegmentedSection />
      <TabsSection />
      <ToggleSection />
      <MenuSection />
      <PopoverSection />
      <CollapsibleSection />
      <MigrationDiffSection />
      <CardsSection />
      <DangerZoneSection />
      <JumpToLatestSection />
      <SettingsLayoutSection />
      <EmptyStateSection />
      <TooltipSection />
      <ToastSection />
      <ConfirmDialogSection />
      <ConfirmDialogDefaultToneSection />
      <DialogSection />
      <SwatchSection />
    </Page>
  );
}

const BUTTON_SIZES = ["xs", "sm", "default", "lg"] as const;

function ButtonsSection() {
  return (
    <Card>
      <SectionTitle>Button</SectionTitle>
      {BUTTON_SIZES.map((size) => (
        <div className="flex flex-wrap items-center gap-2" key={size}>
          <span className="w-14 shrink-0 font-mono text-faint text-xs">{size}</span>
          {BUTTON_VARIANT_KEYS.map((variant) => (
            <Button key={variant} size={size} variant={variant}>
              {variant}
            </Button>
          ))}
          <Button disabled size={size} variant="outline">
            disabled
          </Button>
        </div>
      ))}
      <p className="text-muted-foreground text-xs">loading — the one busy-button pattern (spinner + aria-busy + disabled)</p>
      <div className="flex flex-wrap items-center gap-2">
        {BUTTON_VARIANT_KEYS.map((variant) => (
          <Button key={variant} loading variant={variant}>
            {variant}
          </Button>
        ))}
      </div>
      <p className="text-muted-foreground text-xs">square (icon-only)</p>
      {BUTTON_SIZES.map((size) => (
        <div className="flex flex-wrap items-center gap-2" key={`square-${size}`}>
          <span className="w-14 shrink-0 font-mono text-faint text-xs">{size}</span>
          {BUTTON_VARIANT_KEYS.map((variant) => (
            <Button aria-label={`${variant} action`} key={variant} size={size} square variant={variant}>
              <EllipsisIcon />
            </Button>
          ))}
          <Button aria-label="disabled action" disabled size={size} square variant="outline">
            <EllipsisIcon />
          </Button>
        </div>
      ))}
      <p className="text-muted-foreground text-xs">app pairings — floating + size="pill", nav + size="row", reveal + inline</p>
      <div className="relative h-16 overflow-hidden rounded-lg border border-border bg-card">
        <Button className="absolute bottom-2 left-1/2 -translate-x-1/2" size="pill" variant="floating">
          <ChevronDownIcon className="size-3.5" />
          New lines
        </Button>
      </div>
      <div className="flex w-60 flex-col gap-1">
        <Button aria-current="page" className="w-full" size="row" variant="nav">
          <SettingsIcon className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate font-medium">nav row (aria-current=page)</span>
        </Button>
        <Button className="w-full" size="row" variant="nav">
          <TagIcon className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate font-medium">nav row</span>
        </Button>
      </div>
      <div className="flex min-w-0 items-center gap-3">
        <Button className="block min-w-0 shrink overflow-hidden text-ellipsis text-left" dir="rtl" inline size="xs" variant="reveal">
          <bdi>/Users/you/Projects/app/worktrees/feature-branch</bdi>
        </Button>
        <span className="text-muted-foreground text-xs">
          Running text with an{" "}
          <Button inline size="sm" variant="link">
            inline link
          </Button>
        </span>
      </div>
    </Card>
  );
}

function ButtonGroupSection() {
  return (
    <Card>
      <SectionTitle>ButtonGroup</SectionTitle>
      <p className="text-faint text-xs">
        Joins related buttons into one segmented cluster: shared borders, only the outer corners rounded. Compose with a text cell or a
        separator; `orientation="vertical"` stacks them.
      </p>
      <div className="flex flex-wrap items-center gap-4">
        <ButtonGroup>
          <Button variant="outline">
            <ChevronLeftIcon data-icon="inline-start" />
            Prev
          </Button>
          <Button variant="outline">
            Next
            <ChevronRightIcon data-icon="inline-end" />
          </Button>
        </ButtonGroup>
        <ButtonGroup>
          <Button aria-label="Zoom out" square variant="outline">
            <ZoomOutIcon />
          </Button>
          <Button aria-label="Zoom in" square variant="outline">
            <ZoomInIcon />
          </Button>
          <Button aria-label="More" square variant="outline">
            <EllipsisIcon />
          </Button>
        </ButtonGroup>
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <ButtonGroup>
          <ButtonGroupText>Sort</ButtonGroupText>
          <Button variant="outline">Newest</Button>
          <Button variant="outline">Oldest</Button>
        </ButtonGroup>
        <ButtonGroup>
          <Button variant="outline">Copy</Button>
          <ButtonGroupSeparator />
          <Button variant="outline">Paste</Button>
        </ButtonGroup>
        {/* Split button: a primary action + an overflow trigger sharing one seam. */}
        <ButtonGroup>
          <Button>Promote</Button>
          <Button aria-label="More promote actions" square>
            <ChevronDownIcon />
          </Button>
        </ButtonGroup>
      </div>
      <ButtonGroup orientation="vertical">
        <Button variant="outline">Top</Button>
        <Button variant="outline">Middle</Button>
        <Button variant="outline">Bottom</Button>
      </ButtonGroup>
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
        <span className="text-muted-foreground text-xs">size="count" — fixed 16px circle for a single number/glyph</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {BADGE_TONES.map((tone) => (
          <Badge key={tone} size="sm" tone={tone}>
            {tone}
          </Badge>
        ))}
        <span className="text-muted-foreground text-xs">size="sm" — tiny chip for small cards (e.g. "Detected")</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Tooltip content="focusable badges are tooltip triggers reachable by keyboard">
          <Badge focusable tone="amber">
            focusable
          </Badge>
        </Tooltip>
        <span className="text-muted-foreground text-xs">focusable — tab stop + neutral focus ring</span>
      </div>
      <div className="flex items-center gap-3">
        {BADGE_TONES.map((tone) => (
          <span className="flex items-center gap-1.5 text-muted-foreground text-xs" key={tone}>
            <span className={`inline-block size-2 rounded-full ${DOT_TONES[tone]}`} />
            {tone}
          </span>
        ))}
      </div>
      <Notice tone="red">Red notice (sm) — errors and blocked states.</Notice>
      <Notice tone="amber">Amber notice (sm) — warnings and overwrite advisories.</Notice>
      <Notice tone="green">Green notice (sm) — success confirmations.</Notice>
      <Notice size="md" tone="amber">
        Amber notice (md) — upstream Alert density for standalone callouts.
      </Notice>
      <Notice size="lg" tone="red">
        Red notice (lg) — screen-level banner, e.g. Postgres unreachable.
      </Notice>
      <Notice className="flex items-center gap-3" size="lg" tone="amber">
        <span className="flex-1">
          Banner with nested controls — tones re-scope the neutral tokens<span className="text-muted-foreground"> · muted detail</span>
        </span>
        <Button size="sm" variant="outline">
          Outline
        </Button>
        <Button size="sm" variant="ghost">
          Ghost
        </Button>
      </Notice>
      <Notice className="flex flex-col gap-3" outline size="panel" tone="red">
        <h2 className="font-medium text-red text-sm">Outline red notice (size="panel")</h2>
        <p className="text-muted-foreground text-xs">Toned border only, no fill or token re-scoping — the settings danger zone.</p>
      </Notice>
      <Notice flush size="lg" tone="amber">
        Flush amber notice (lg) — edge-to-edge strip under a header (square corners, bottom border only).
      </Notice>
      <Alert>
        <AlertTitle>Raw Alert (default)</AlertTitle>
        <AlertDescription>Neutral card-toned callout; the app normally reaches Alert through Notice.</AlertDescription>
      </Alert>
      <Alert variant="destructive">
        <AlertTitle>Raw Alert (destructive)</AlertTitle>
        <AlertDescription>Upstream destructive variant, kept for shadcn parity.</AlertDescription>
      </Alert>
    </Card>
  );
}

const STATUS_TONES: StatusTone[] = ["green", "amber", "red", "muted"];
const MIGRATION_STATES: { label: string; state: string; tone: StatusTone }[] = [
  { label: "in_sync", state: "in_sync", tone: "green" },
  { label: "pending", state: "pending", tone: "amber" },
  { label: "ahead", state: "ahead", tone: "red" },
  { label: "behind", state: "behind", tone: "red" },
];

function SpinnerSection() {
  return (
    <Card>
      <SectionTitle>Spinner</SectionTitle>
      <p className="text-faint text-xs">
        The one loading indicator — never hand-roll a spinning icon. Sized via className; Button's `loading` renders it automatically. Pass
        aria-hidden when adjacent text or a live region already announces the loading state.
      </p>
      <div className="flex items-center gap-4">
        <Spinner className="size-3 text-muted-foreground" />
        <Spinner className="size-3.5 text-muted-foreground" />
        <Spinner className="text-muted-foreground" />
        <Spinner className="size-5" />
      </div>
    </Card>
  );
}

function StatusIconsSection() {
  return (
    <Card>
      <SectionTitle>StatusToneIcon</SectionTitle>
      <p className="text-faint text-xs">
        The single tone → Lucide-icon mapping that replaces the old ✓ ⛔ ▲ ▼ ⚠ – glyphs. Always aria-hidden; the adjacent text carries the
        meaning. Pass a migration `state` for the directional ahead/behind arrows.
      </p>
      <div className="flex flex-wrap items-center gap-4">
        {STATUS_TONES.map((tone) => (
          <span className="flex items-center gap-1.5 text-muted-foreground text-xs" key={tone}>
            <StatusToneIcon tone={tone} />
            {tone}
          </span>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-4">
        {MIGRATION_STATES.map(({ label, state, tone }) => (
          <span className="flex items-center gap-1.5 text-muted-foreground text-xs" key={label}>
            <StatusToneIcon state={state} tone={tone} />
            {label}
          </span>
        ))}
      </div>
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

function SetupStepIconSection() {
  const steps = ["project", "cli", "hooks", "done"] as const;
  return (
    <Card>
      <SectionTitle>SetupStepIcon</SectionTitle>
      <div className="flex items-center gap-6">
        {steps.map((step) => (
          <div className="flex flex-col items-center gap-2" key={step}>
            <SetupStepIcon step={step} />
            <span className="font-mono text-faint text-xs">{step}</span>
          </div>
        ))}
      </div>
      <p className="text-faint text-xs">The circular header tile at the top of each wizard step — the glyph tracks the step's subject.</p>
    </Card>
  );
}

function CliDemoTerminalSection() {
  return (
    <Card>
      <SectionTitle>CliDemoTerminal</SectionTitle>
      {/* max-w-md mirrors the setup wizard card, the component's only real home. */}
      <div className="max-w-md">
        <CliDemoTerminal />
      </div>
      <p className="text-faint text-xs">
        Looping type + checklist demo from the wizard's CLI step. The finished frame is rendered invisibly to reserve height (no layout
        shift); prefers-reduced-motion shows the finished frame statically.
      </p>
    </Card>
  );
}

const HOOK_ROW_FIXTURE: Omit<IntegrationStatus, "label" | "state" | "tool" | "detected"> = {
  description: "",
  docsUrl: "",
  relativePath: "",
};

function HookToolRowSection() {
  return (
    <Card>
      <SectionTitle>HookToolRow (wizard AI Agents step + settings' AI Agents)</SectionTitle>
      <div className="max-w-md">
        <Card padding="none">
          <div className="divide-y divide-border">
            <HookToolRow
              disabled={false}
              onApplied={() => {}}
              projectId="gallery-fixture"
              status={{ ...HOOK_ROW_FIXTURE, detected: true, label: "Claude Code", state: "configured", tool: "claude" }}
            />
            <HookToolRow
              disabled={false}
              onApplied={() => {}}
              projectId="gallery-fixture"
              status={{ ...HOOK_ROW_FIXTURE, detected: false, label: "Cursor", state: "not-configured", tool: "cursor" }}
            />
            <HookToolRow
              disabled={false}
              onApplied={() => {}}
              projectId="gallery-fixture"
              status={{ ...HOOK_ROW_FIXTURE, detected: true, label: "Claude Code", state: "stale", tool: "claude" }}
            />
            <HookToolRow
              disabled={false}
              onApplied={() => {}}
              projectId="gallery-fixture"
              status={{ ...HOOK_ROW_FIXTURE, detected: false, label: "Cursor", state: "manual", tool: "cursor" }}
            />
          </div>
        </Card>
      </div>
      <p className="text-faint text-xs">
        States top to bottom: configured + detected, not configured, stale, manual. "preview" reveals on row hover/focus. Set up / preview
        hit real IPC — against this fixture project they surface the error notice, which is itself a state worth seeing.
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
          <span className="flex size-8 items-center justify-center rounded-lg bg-surface-2">
            <ClaudeBrandIcon className="size-5 text-claude" />
          </span>
          <span className="text-faint text-xs">Claude · text-claude</span>
        </div>
        <div className="flex flex-col items-center gap-1">
          <span className="flex size-8 items-center justify-center rounded-lg bg-surface-2">
            <CursorBrandIcon className="size-5 text-foreground" />
          </span>
          <span className="text-faint text-xs">Cursor · text-foreground</span>
        </div>
        <div className="flex flex-col items-center gap-1">
          <span className="flex size-8 items-center justify-center rounded-lg bg-surface-2">
            <CodexBrandIcon className="size-5 text-foreground" />
          </span>
          <span className="text-faint text-xs">Codex · text-foreground</span>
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
        <LabeledField hint="The description sits between the label and the control. Inputs are mono by default." label="Field with hint">
          <Input onChange={(e) => setValue(e.target.value)} placeholder="postgres://…" value={value} />
        </LabeledField>
        <LabeledField error="This value is not valid." label="Field with error">
          <Input defaultValue="bad value" />
        </LabeledField>
        <LabeledField label="Disabled">
          <Input disabled placeholder="derived elsewhere" />
        </LabeledField>
        <LabeledField hint="mono={false} for prose values." label="Prose input">
          <Input mono={false} placeholder="My App" />
        </LabeledField>
      </div>
      <LabeledField hint="InputGroup: bare input + adjacent button under one border." label="Input group">
        <InputGroup>
          <InputGroupInput readOnly value="postgres://postgres@localhost:5432/app_dev" />
          <InputGroupAddon align="inline-end">
            <InputGroupButton>copy</InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
      </LabeledField>
      <LabeledField hint="Multi-line prose; border-only focus like Input." label="Textarea">
        <Textarea placeholder="Notes…" />
      </LabeledField>
      <div className="flex items-center gap-2">
        <Label htmlFor="gallery-raw-label">Raw Label</Label>
        <Checkbox id="gallery-raw-label" />
        <span className="text-faint text-xs">bare Label + control association; prefer Field for full rows</span>
      </div>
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
      <SectionTitle>Form adapters (react-hook-form)</SectionTitle>
      <p className="text-faint text-xs">
        Bare useController controls (FormInput / FormSelect / FormSegmentedControl / FormSwitch) — the SettingRow owns the label +
        description. FormCheckboxField keeps its own checkbox-left row.
      </p>
      <SettingRow
        control={<FormInput control={control} mono={false} name="name" placeholder="My App" />}
        description="Bound via useController."
        label="Name"
        layout="stacked"
      />
      <SettingRow
        control={
          <FormSelect
            control={control}
            name="adapter"
            options={[
              { label: "Prisma", value: "prisma" },
              { label: "None", value: "none" },
            ]}
          />
        }
        label="Adapter"
        layout="stacked"
      />
      <SettingRow
        control={
          <FormSegmentedControl
            control={control}
            name="show"
            options={[
              { label: "With DB", value: "db" },
              { label: "All", value: "all" },
            ]}
          />
        }
        label="Show"
        layout="stacked"
      />
      <FormCheckboxField
        control={control}
        hint="Checkbox-left row (unchanged)."
        label="Provision new worktrees automatically"
        name="auto"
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
        <LabeledField hint="Keyboard: arrows, Enter, typeahead." label="Default variant">
          <SimpleSelect
            onValueChange={setAdapter}
            options={[
              { label: "Prisma", value: "prisma" },
              { label: "None", value: "none" },
            ]}
            value={adapter}
          />
        </LabeledField>
        <LabeledField hint="Inline variant inside a labeled shell." label="Inline variant">
          <div className="flex h-8 w-fit items-stretch overflow-hidden rounded-lg border border-border bg-surface-2">
            <span className="flex items-center border-border border-r px-3 text-muted-foreground text-xs">Worktree</span>
            <SimpleSelect
              mono={false}
              onValueChange={setInline}
              options={[
                { label: "feature/new-prices", value: "a" },
                { label: "fix/login-loop", value: "b" },
                { label: "main", value: "c" },
              ]}
              value={inline}
              variant="inline"
            />
          </div>
        </LabeledField>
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
        <span className="text-muted-foreground text-xs">bare + disabled</span>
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

function SwitchSection() {
  const [on, setOn] = useState(true);
  const { control } = useForm({ defaultValues: { notify: true }, mode: "onChange" });
  return (
    <Card>
      <SectionTitle>Switch</SectionTitle>
      <div className="flex items-center gap-3">
        <Switch checked={on} onCheckedChange={setOn} />
        <Switch checked disabled onCheckedChange={() => {}} />
        <Switch checked={false} disabled onCheckedChange={() => {}} />
        <span className="text-muted-foreground text-xs">
          on · disabled-on · disabled-off — persistent boolean preferences (settings toggles).
        </span>
      </div>
      <Card variant="inset">
        <SettingRow
          control={<FormSwitch control={control} name="notify" />}
          description="FormSwitch binds a boolean field; the SettingRow supplies the label + description (inline layout right-aligns the control)."
          label="Notify when a database is auto-provisioned"
        />
      </Card>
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

function TabsSection() {
  return (
    <Card>
      <SectionTitle>Tabs</SectionTitle>
      <Tabs defaultValue="one">
        <TabsList>
          <TabsTrigger value="one">Overview</TabsTrigger>
          <TabsTrigger value="two">Details</TabsTrigger>
          <TabsTrigger disabled value="three">
            Disabled
          </TabsTrigger>
        </TabsList>
        <TabsContent value="one">
          <p className="text-muted-foreground text-xs">The first tab's panel.</p>
        </TabsContent>
        <TabsContent value="two">
          <p className="text-muted-foreground text-xs">The second tab's panel.</p>
        </TabsContent>
      </Tabs>
      <Tabs defaultValue="one">
        <TabsList variant="line">
          <TabsTrigger value="one">Overview</TabsTrigger>
          <TabsTrigger value="two">Details</TabsTrigger>
          <TabsTrigger disabled value="three">
            Disabled
          </TabsTrigger>
        </TabsList>
        <TabsContent value="one">
          <p className="text-muted-foreground text-xs">Line-variant tabs — the strip the detail pane uses.</p>
        </TabsContent>
        <TabsContent value="two">
          <p className="text-muted-foreground text-xs">The second tab's panel.</p>
        </TabsContent>
      </Tabs>
    </Card>
  );
}

function ToggleSection() {
  const [pressed, setPressed] = useState(false);
  const [group, setGroup] = useState<string[]>(["one"]);
  return (
    <Card>
      <SectionTitle>Toggle, ToggleGroup, Separator</SectionTitle>
      <div className="flex items-center gap-3">
        <Toggle aria-label="Toggle example" onPressedChange={setPressed} pressed={pressed}>
          Toggle
        </Toggle>
        <Toggle aria-label="Outline toggle" variant="outline">
          Outline
        </Toggle>
        <ToggleGroup onValueChange={setGroup} value={group}>
          <ToggleGroupItem value="one">One</ToggleGroupItem>
          <ToggleGroupItem value="two">Two</ToggleGroupItem>
          <ToggleGroupItem value="three">Three</ToggleGroupItem>
        </ToggleGroup>
      </div>
      <p className="text-faint text-xs">SegmentedControl wraps ToggleGroup for single-select; these are the raw parts.</p>
      <div className="flex h-6 items-center gap-3 text-muted-foreground text-xs">
        <span>above</span>
        <Separator orientation="vertical" />
        <span>beside</span>
      </div>
      <Separator />
      <p className="text-faint text-xs">Separator — horizontal (above) and vertical (inline).</p>
    </Card>
  );
}

function MenuSection() {
  return (
    <Card>
      <SectionTitle>Menu</SectionTitle>
      <div className="flex items-center gap-3">
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button aria-label="More actions" size="sm" variant="ghost">
                <EllipsisIcon />
              </Button>
            }
          />
          <DropdownMenuContent align="end" className="w-auto min-w-40">
            <DropdownMenuItem onClick={() => {}}>Protect database</DropdownMenuItem>
            <DropdownMenuItem onClick={() => {}}>Reveal in file manager</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled onClick={() => {}}>
              Disabled item
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => {}} variant="destructive">
              Drop database…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <span className="text-muted-foreground text-xs">Overflow menu for rare/secondary actions. Keyboard: arrows, Enter, Esc.</span>
      </div>
    </Card>
  );
}

function PopoverSection() {
  return (
    <Card>
      <SectionTitle>Popover</SectionTitle>
      <div className="flex items-center gap-3">
        <Popover>
          <PopoverTrigger
            render={
              <Button size="sm" variant="outline">
                Open popover
              </Button>
            }
          />
          <PopoverContent align="start" className="max-h-64 w-72 overflow-y-auto">
            <PopoverHeader>
              <PopoverTitle>Popover title</PopoverTitle>
              <PopoverDescription>Anchored below the trigger; the body scrolls once it overflows its max height.</PopoverDescription>
            </PopoverHeader>
            <div className="flex flex-col gap-1.5 text-muted-foreground text-xs">
              {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => (
                <p key={n}>Scrollable row {n}</p>
              ))}
            </div>
          </PopoverContent>
        </Popover>
        <span className="text-muted-foreground text-xs">Click-triggered overlay for richer content; scrolls past its max height.</span>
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
          <p className="text-muted-foreground text-xs">Closed by default — the chevron rotates and the height animates open.</p>
        </Collapsible>
      </Card>
      <Card variant="inset">
        <Collapsible defaultOpen label="history">
          <p className="text-muted-foreground text-xs">This one starts open via defaultOpen.</p>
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
              <span className="font-mono text-foreground text-xs">rich ReactNode label</span>
              <Badge tone="red">2 destructive</Badge>
            </span>
          }
        >
          <p className="text-muted-foreground text-xs">
            Collapsible now accepts a ReactNode label — a migration name plus severity badges live in the trigger.
          </p>
        </Collapsible>
      </Card>
      {/* Flat schema-diff list: left severity rail + line-numbered SQL (destructive fixture starts open). */}
      <div className="divide-y divide-border border-border border-t border-b">
        {DIFF_FIXTURES.map((migration) => (
          <MigrationRow key={migration.migration} migration={migration} />
        ))}
      </div>
      <p className="text-faint text-xs">
        DiffLoading — the section-list skeleton shown while the diff loads (shared by the route + screen):
      </p>
      <Card variant="inset">
        <DiffLoading />
      </Card>
    </Card>
  );
}

function CardsSection() {
  return (
    <Card>
      <SectionTitle>Card</SectionTitle>
      <Card variant="inset">
        <p className="text-muted-foreground text-xs">inset — nested panel surface (bg-surface-2, rounded-lg).</p>
      </Card>
      <Card as="fieldset" legend="fieldset legend" variant="inset">
        <p className="text-muted-foreground text-xs">as="fieldset" with a legend.</p>
      </Card>
      <Card className="p-4" variant="shell">
        <p className="text-muted-foreground text-xs">shell — screen-level container (rounded-2xl, no default padding).</p>
      </Card>
      <Card selected variant="inset">
        <p className="text-muted-foreground text-xs">selected — emphasis ring for the card picked elsewhere.</p>
      </Card>
      <Card elevated padding="lg" variant="shell">
        <p className="text-muted-foreground text-xs">elevated + padding="lg" — the setup wizard's floating shell.</p>
      </Card>
    </Card>
  );
}

function JumpToLatestSection() {
  return (
    <Card>
      <SectionTitle>Jump-to-latest pill</SectionTitle>
      <p className="text-faint text-xs">
        Appears over a scrolled-up log (e.g. the activity log) and scrolls back to the newest line on click. Focus-visible ring; the chevron
        is decorative.
      </p>
      <div className="relative h-16 overflow-hidden rounded-lg border border-border bg-card">
        <button
          className="absolute bottom-2 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full border border-border-strong bg-surface-3 px-2.5 py-1 text-muted-foreground shadow-md outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          type="button"
        >
          <ChevronDownIcon className="size-3.5" />
          New lines
        </button>
      </div>
    </Card>
  );
}

function DangerZoneSection() {
  return (
    <Card>
      <SectionTitle>Danger zone block</SectionTitle>
      <p className="text-faint text-xs">
        Bordered, visually set-apart container for irreversible actions — used at the bottom of a settings section so a destructive control
        never sits inline with ordinary rows.
      </p>
      <div className="flex flex-col gap-3 rounded-xl border border-red/40 p-4">
        <div>
          <h2 className="font-medium text-red text-sm">Danger zone</h2>
          <p className="mt-0.5 text-muted-foreground text-xs">Deleting removes this project and drops every managed database.</p>
        </div>
        <Button className="self-start" variant="destructive">
          Delete project…
        </Button>
      </div>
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
            toast({
              description: "The base is as it was, or was replaced with the old one kept as a backup.",
              title: "Promote failed",
              type: "error",
            })
          }
          variant="outline"
        >
          Error toast
        </Button>
        <Button
          onClick={() => toast({ description: "The snapshot is 3 migrations behind base.", title: "Snapshot is stale", type: "warning" })}
          variant="outline"
        >
          Warning toast
        </Button>
        <Button
          onClick={() => toast({ description: "Provisioning ran in the background.", title: "Database ensured", type: "info" })}
          variant="outline"
        >
          Info toast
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
        <Notice tone="amber">2 migrations behind the main checkout — run your migrations after restoring.</Notice>
      </ConfirmDialog>
      <ConfirmDialog
        busy={busy}
        busyLabel="Promoting…"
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

function ConfirmDialogDefaultToneSection() {
  const [open, setOpen] = useState(false);
  return (
    <Card>
      <SectionTitle>ConfirmDialog (tone default)</SectionTitle>
      <p className="text-faint text-xs">
        Primary confirm for reversible, no-data actions (e.g. prune stale worktrees); cancelLabel renames the dismiss button.
      </p>
      <Button onClick={() => setOpen(true)} variant="outline">
        Default tone
      </Button>
      <ConfirmDialog
        cancelLabel="Close"
        confirmLabel="Prune stale"
        description="Touches no files and no databases."
        onConfirm={() => setOpen(false)}
        onOpenChange={setOpen}
        open={open}
        title="Prune stale worktrees?"
        tone="default"
      />
    </Card>
  );
}

function DialogSection() {
  const [open, setOpen] = useState(false);
  const [compactOpen, setCompactOpen] = useState(false);
  return (
    <Card>
      <SectionTitle>Dialog (plain, informational)</SectionTitle>
      <p className="text-faint text-xs">
        Non-alert modal for read-only content (e.g. the changelog viewer): light-dismiss via Esc/outside click, role="dialog". Confirms stay
        on ConfirmDialog/AlertDialog.
      </p>
      <Button onClick={() => setOpen(true)} variant="outline">
        Open dialog
      </Button>
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Informational dialog</DialogTitle>
            <DialogDescription>Read-only content; Esc or a click outside closes it.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose>Close</DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Button onClick={() => setCompactOpen(true)} variant="outline">
        Open compact dialog
      </Button>
      <Dialog onOpenChange={setCompactOpen} open={compactOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle size="sm">Compact title (size="sm")</DialogTitle>
            <DialogDescription>The footer below uses variant="inline": flush, left-aligned, no muted band.</DialogDescription>
          </DialogHeader>
          <DialogFooter variant="inline">
            <DialogClose>Close</DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

const SETTINGS_NAV: SettingsNavItem[] = [
  { value: "connection", label: "Connection", icon: SettingsIcon },
  { value: "naming", label: "Naming", icon: TagIcon, error: true },
  { value: "migrations", label: "Migrations", icon: MergeIcon },
  { value: "env", label: "Environment", icon: KeyRoundIcon },
  { value: "provisioning", label: "Provisioning", icon: RefreshIcon },
  { value: "integrations", label: "Integrations", icon: PuzzleIcon, group: "more" },
  { value: "danger", label: "Danger zone", icon: WarningIcon, group: "more" },
];

const SAVE_STATES: SaveState[] = ["idle", "saving", "saved", "error"];

function SettingsLayoutSection() {
  const [active, setActive] = useState("naming");
  const [show, setShow] = useState(true);
  return (
    <Card>
      <SectionTitle>SettingsLayout (Nav · Section · Row · SaveStatus)</SectionTitle>
      <p className="text-faint text-xs">
        Two-column settings composition: sub-nav with a red error dot, one flat section at a time, hairline-divided rows, and an autosave
        pill. The full shell (with header) wraps the screen; the parts are shown here.
      </p>
      <div className="flex items-center gap-3">
        {SAVE_STATES.map((state) => (
          <span className="flex items-center gap-1.5 text-muted-foreground text-xs" key={state}>
            <SaveStatus state={state} />
            <span className="text-faint">{state}</span>
          </span>
        ))}
      </div>
      <div className="flex gap-4 rounded-xl border border-border bg-card p-3">
        <div className="w-48 shrink-0">
          <SettingsNav active={active} items={SETTINGS_NAV} onNavigate={setActive} />
        </div>
        <div className="min-w-0 flex-1">
          <SettingsSection description="A flat section with hairline-divided rows." title="Naming">
            <SettingRow
              control={<Input defaultValue="app_snapshot" />}
              description="Stacked layout puts the control full-width below the description."
              label="Snapshot DB"
              layout="stacked"
            />
            <SettingRow
              control={<Switch checked={show} onCheckedChange={setShow} />}
              description="Inline layout right-aligns the control."
              label="Also create a shadow database"
            />
          </SettingsSection>
        </div>
      </div>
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
  { className: "bg-card", label: "panel · page card" },
  { className: "bg-surface-2", label: "panel-2 · nested/inset" },
  { className: "bg-surface-3", label: "panel-3 · hover/active" },
];

function SwatchSection() {
  return (
    <Card>
      <SectionTitle>Radius + surface reference</SectionTitle>
      <div className="flex flex-wrap gap-3">
        {RADII.map((radius) => (
          <div className="flex flex-col items-center gap-1" key={radius.className}>
            <div className={`size-14 border border-border bg-surface-2 ${radius.className}`} />
            <span className="text-faint text-xs">{radius.label}</span>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-3">
        {SURFACES.map((surface) => (
          <div className="flex flex-col items-center gap-1" key={surface.className}>
            <div className={`size-14 rounded-lg border border-border ${surface.className}`} />
            <span className="text-faint text-xs">{surface.label}</span>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-3">
        <div className="flex flex-col items-center gap-1">
          <div className="size-14 rounded-lg border border-border bg-claude" />
          <span className="text-faint text-xs">claude · brand tint</span>
        </div>
      </div>
      <p className="text-faint text-xs">
        Focus is always neutral (ring); green/amber/red are status tones, never focus. `claude` is a brand tint only.
      </p>
    </Card>
  );
}

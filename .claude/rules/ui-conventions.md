---
paths:
  - "packages/ui/**"
  - "apps/desktop/src/renderer/**"
---

# Desktop renderer UI conventions

The design system is **shadcn/ui on Base UI** (style `base-nova`) living in
`packages/ui` (`@branchkit/ui`): shadcn-managed components + the CSS-variable token
sheet (`packages/ui/src/styles/globals.css`) + `cn`. A handful of app-specific composites
stay in `apps/desktop/src/renderer/src/components/ui/` (`ConfirmDialog`, `Form*` RHF
adapters, `useToast` shim, `Page`, `SectionHeader`, `SettingsLayout`, `StepIndicator`).

1. **Primitives first, from `@branchkit/ui/components/*`.** Never hand-roll a control
   that exists there: `Button`, `Badge`, `Card`, `Input`/`InputGroup`, `LabeledField`
   (`labeled-field`), `Checkbox`/`CheckboxField`, `SimpleSelect` (`select-simple` wrapper) or
   the compositional `select` parts, `Switch`, `SegmentedControl` (on ToggleGroup), `Notice`
   (on Alert), `EmptyState` (on Empty), `Tooltip`, `Collapsible`, `DropdownMenu`,
   `AlertDialog`, `Spinner` (the one loading indicator — never hand-roll a spinning icon),
   Sonner `Toaster`/`toast`. App-side: `ConfirmDialog`, `useToast` (action
   outcomes fire automatically via `use-action-runner` + `shared/action-outcome`).
2. **Add/upgrade shadcn components via the CLI, never by hand**:
   `pnpm dlx shadcn@latest add <name> -c packages/ui`, then
   `pnpm --filter=@branchkit/ui format`. Manage upstream drift with `add --diff`.
   **Never run `add --overwrite` or `eject` blindly** — `button`, `badge`, `card`,
   `alert`, `tooltip`, `collapsible`, `sonner`, `input`, `input-group`, `spinner`,
   `textarea`, `dialog` carry app customizations marked
   by header comments (re-apply them after any overwrite).
3. **`className` on a primitive stays layout-only by convention** (`flex-1`, `w-full`,
   `mt-2`); visual variation goes through props (`variant` / `tone` / `padding` / `size` /
   `mono`). `cn` is now `tailwind-merge`, so consumer classes *can* override primitive
   visuals — that power is for the wrappers in `packages/ui`, not feature code.
4. **Token rules** (all defined in `packages/ui/src/styles/globals.css`; raw `:root`
   vars, `--color-*` is `@theme inline` and not emitted). Surfaces: `bg-card` page card,
   `bg-surface-2` nested/inset, `bg-surface-3` hover/active (== `bg-muted`/`bg-accent`).
   Lines: `border-border`, stronger `border-border-strong` (== `--input`), selection
   `border-border-selected` (topology selected nodes). Text:
   `text-foreground` / `text-muted-foreground` / `text-faint`. Focus is always neutral
   (`ring`/`border-ring`); green/amber/red are status tones — never use them for focus.
   JS-consumed colors (React Flow, prism) must reference raw vars (`var(--ring)`,
   `var(--amber)`), never `--color-*`. Radii derive from `--radius: 0.45rem`:
   `rounded-2xl` screen shells, `rounded-xl` page cards + dialogs, `rounded-lg`
   inset/nested cards + segmented shells + controls (shadcn default), `rounded-md` small
   inner elements.
5. **Dark-only.** The preset's dark values live in `:root`; `<html class="dark">` exists
   solely so shadcn's baked-in `dark:` utilities stay on their dark branch — do not add a
   light theme or remove the class.
6. **Button divergences from stock shadcn**: bare `<Button>` is the filled green primary;
   `destructive` is restyled soft (soft red bg + toned text); a `snapshot` variant (amber
   fill) exists for base/snapshot overwrites; `square` maps text sizes onto icon sizes.
7. **`Tone`/`TONES`/`DOT_TONES` live in `@branchkit/ui/components/badge`** (`Tone` must
   stay exactly `"amber"|"green"|"muted"|"purple"|"red"` — core's `StatusTone` is a subset);
   use `Notice` for red/amber/green callout blocks instead of hand-built combos.
8. **Destructive or irreversible actions confirm via `ConfirmDialog`** (tone
   `destructive` = red for data loss, `snapshot` = amber for base/snapshot overwrites; use
   `typeToConfirm` for the highest-stakes ones). No inline arm/confirm boxes. Compose the
   `alert-dialog` parts directly only when ConfirmDialog can't express the flow.
9. **`Tooltip` is for explanatory hover content only**; truncated-text reveal keeps the
   native `title=` attribute.
10. **The gallery is the contract**: `gallery-screen.tsx` (dev-only, sidebar footer →
    "Components") must show every primitive and variant — new ones are added there in the
    same change (variant lists render from exported records like `BUTTON_VARIANT_KEYS` and
    `TONES`, so new variants appear automatically).

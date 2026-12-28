import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@branchkit/ui/components/alert-dialog";
import { Button } from "@branchkit/ui/components/button";
import { Input } from "@branchkit/ui/components/input";
import { zodResolver } from "@hookform/resolvers/zod";
import { type ChangeEvent, type ReactNode, useEffect } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

interface ConfirmDialogProps {
  /** Swaps the confirm label and locks the dialog open while the action runs. */
  busy?: boolean;
  busyLabel?: string;
  /** The dismiss button's label (e.g. "Close" when there is nothing left to confirm). */
  cancelLabel?: string;
  /** Extra dialog body (advisory lists, checkboxes, log streams, errors). */
  children?: ReactNode;
  confirmDisabled?: boolean;
  confirmLabel: string;
  description?: ReactNode;
  /** When set, the busy state offers a "Cancel operation" button wired to abort the running action. */
  onCancelRun?: () => void;
  onConfirm: () => void;
  /** Cancel (the only close path) calls this with false — reset parent state here. */
  onOpenChange: (open: boolean) => void;
  open: boolean;
  title: ReactNode;
  /** destructive = red (data loss), snapshot = amber (overwrites base/snapshot), default = primary (reversible, no data touched). */
  tone: "default" | "destructive" | "snapshot";
  /** Gate the confirm button on the user typing `expected` verbatim. */
  typeToConfirm?: { expected: string; placeholder?: string; prompt: ReactNode };
}

/**
 * The one confirm surface for destructive/irreversible actions. Built on the
 * shadcn AlertDialog, so Esc/outside-click do not dismiss it — Cancel is the way out.
 *
 * The type-to-confirm gate is a minimal react-hook-form: a zod refine that the typed
 * text equals `expected`, with `formState.isValid` gating the confirm button — the same
 * validation model as the project forms, so every gated input behaves identically.
 */
export function ConfirmDialog({
  busy = false,
  busyLabel,
  cancelLabel = "Cancel",
  children,
  confirmDisabled = false,
  confirmLabel,
  description,
  onCancelRun,
  onConfirm,
  onOpenChange,
  open,
  title,
  tone,
  typeToConfirm,
}: ConfirmDialogProps) {
  const expected = typeToConfirm?.expected;

  const { watch, setValue, reset, trigger, formState } = useForm<{ confirmText: string }>({
    resolver: zodResolver(
      z.object({ confirmText: z.string() }).refine((values) => expected === undefined || values.confirmText === expected)
    ),
    defaultValues: { confirmText: "" },
    mode: "onChange",
  });

  // Reset the typed gate whenever the dialog opens or closes.
  useEffect(() => {
    reset({ confirmText: "" });
  }, [open, reset]);

  // Re-validate whenever `expected` changes. A resolver/prop change is NOT an RHF
  // validation trigger, so without this `formState.isValid` stays stale when the gate
  // turns on mid-dialog (e.g. the delete-project "also drop databases" checkbox flips
  // typeToConfirm from undefined to defined) — which would leave the confirm button
  // unlocked without the user having typed `expected`.
  useEffect(() => {
    void trigger();
  }, [expected, trigger]);

  const typeGateLocked = typeToConfirm !== undefined && !formState.isValid;

  return (
    <AlertDialog onOpenChange={(next) => !busy && onOpenChange(next)} open={open}>
      <AlertDialogContent className="max-w-md gap-3 sm:max-w-md">
        <AlertDialogHeader className="place-items-start gap-1.5 text-left">
          <AlertDialogTitle className="text-sm">{title}</AlertDialogTitle>
          {description ? <AlertDialogDescription className="text-xs leading-relaxed">{description}</AlertDialogDescription> : null}
        </AlertDialogHeader>
        {children}
        {typeToConfirm ? (
          <div className="flex flex-col gap-2">
            <p className="text-amber text-xs" id="confirm-type-prompt">
              {typeToConfirm.prompt}
            </p>
            <Input
              aria-describedby="confirm-type-prompt"
              aria-label="Type to confirm"
              autoFocus
              onChange={(event: ChangeEvent<HTMLInputElement>) => setValue("confirmText", event.target.value, { shouldValidate: true })}
              placeholder={typeToConfirm.placeholder ?? typeToConfirm.expected}
              value={watch("confirmText")}
            />
          </div>
        ) : null}
        <AlertDialogFooter className="mx-0 mb-0 justify-start border-0 bg-transparent p-0 pt-1 sm:justify-start">
          <Button disabled={confirmDisabled || typeGateLocked} loading={busy} onClick={onConfirm} variant={tone}>
            {busy ? (busyLabel ?? confirmLabel) : confirmLabel}
          </Button>
          {/* While busy the dialog is locked open; when the caller wires onCancelRun the
              Cancel slot aborts the running operation instead of going dead. */}
          {busy && onCancelRun ? (
            <Button onClick={onCancelRun} variant="outline">
              Cancel operation
            </Button>
          ) : (
            <Button disabled={busy} onClick={() => onOpenChange(false)} variant="outline">
              {cancelLabel}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

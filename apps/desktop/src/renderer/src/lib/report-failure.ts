import { toast } from "@branchkit/ui/components/sonner";

/** Long enough to read a sentence and act on it. */
export const ERROR_MS = 12_000;

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Says on the screen that something did not work, for a failure that has no place of its own there. */
export function reportFailure(what: string, error: unknown): void {
  console.error(what, error);
  // The id: what fails again and again, as on each focus of the window, is one message.
  toast.error(what, { description: messageOf(error), duration: ERROR_MS, id: what });
}

/** Shows every failure that no code catches. So a call to the main process without a `catch` is never one that fails in silence. */
export function reportUnhandled(): () => void {
  const onRejection = ({ reason }: PromiseRejectionEvent): void => reportFailure("Something went wrong", reason);

  addEventListener("unhandledrejection", onRejection);

  return () => removeEventListener("unhandledrejection", onRejection);
}

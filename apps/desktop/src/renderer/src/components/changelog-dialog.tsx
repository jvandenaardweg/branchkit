import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@pg-worktrees/ui/components/alert-dialog";
import { Button } from "@pg-worktrees/ui/components/button";
import ReactMarkdown from "react-markdown";

interface ChangelogDialogProps {
  onOpenChange: (open: boolean) => void;
  open: boolean;
  /** The release's markdown notes; null falls back to a plain "no notes" line. */
  releaseNotes: string | null;
  version: string | null;
}

/**
 * Read-only changelog viewer for an available/downloaded update. Composed from the
 * AlertDialog parts directly (rule 8 — it's informational, not a confirm) and renders
 * `releaseNotes` with react-markdown, which emits React elements (no
 * dangerouslySetInnerHTML) so it stays within the renderer's strict CSP. Links open in
 * the browser via the window's http(s)-only open handler (target=_blank).
 */
export function ChangelogDialog({ open, onOpenChange, version, releaseNotes }: ChangelogDialogProps) {
  return (
    <AlertDialog onOpenChange={onOpenChange} open={open}>
      <AlertDialogContent className="max-h-[80vh] max-w-lg gap-3 sm:max-w-lg">
        <AlertDialogHeader className="place-items-start gap-1 text-left">
          <AlertDialogTitle className="text-sm">{version ? `What's new in ${version}` : "What's new"}</AlertDialogTitle>
        </AlertDialogHeader>
        <div className="max-h-[56vh] overflow-y-auto pr-1 text-foreground text-sm">
          {releaseNotes ? (
            <div className="flex flex-col gap-2 [&_a]:text-foreground [&_a]:underline [&_a]:underline-offset-2 [&_code]:font-mono [&_code]:text-xs [&_h1]:mt-3 [&_h1]:font-semibold [&_h1]:text-base [&_h2]:mt-3 [&_h2]:font-medium [&_h2]:text-foreground [&_h2]:text-sm [&_h3]:mt-2 [&_h3]:font-medium [&_li]:my-0.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:text-muted-foreground [&_ul]:list-disc [&_ul]:pl-5">
              <ReactMarkdown
                components={{
                  a: ({ node: _node, ...props }) => <a {...props} rel="noreferrer" target="_blank" />,
                }}
              >
                {releaseNotes}
              </ReactMarkdown>
            </div>
          ) : (
            <p className="text-muted-foreground">No release notes for this version.</p>
          )}
        </div>
        <AlertDialogFooter className="mx-0 mb-0 justify-start border-0 bg-transparent p-0 pt-1 sm:justify-start">
          <Button onClick={() => onOpenChange(false)} variant="outline">
            Close
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

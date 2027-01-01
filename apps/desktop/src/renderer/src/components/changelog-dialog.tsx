import { Button } from "@branchkit/ui/components/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@branchkit/ui/components/dialog";
import ReactMarkdown, { type Components } from "react-markdown";

interface ChangelogDialogProps {
  onOpenChange: (open: boolean) => void;
  open: boolean;
  /** The release's markdown notes; null falls back to a plain "no notes" line. */
  releaseNotes: string | null;
  version: string | null;
}

const markdownComponents: Components = {
  // oxlint-disable-next-line jsx-a11y/anchor-has-content -- the props bring it
  a: ({ node: _node, ...props }) => <a {...props} rel="noreferrer" target="_blank" />,
};

/**
 * Read-only changelog viewer for an available/downloaded update. Composed from the
 * plain Dialog parts (it's informational, not a confirm — light-dismiss stays on) and
 * renders `releaseNotes` with react-markdown, which emits React elements (no
 * dangerouslySetInnerHTML) so it stays within the renderer's strict CSP. Links open in
 * the browser via the window's http(s)-only open handler (target=_blank).
 */
export function ChangelogDialog({ open, onOpenChange, version, releaseNotes }: ChangelogDialogProps) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-h-[80vh] gap-3 sm:max-w-lg">
        <DialogHeader className="place-items-start gap-1 text-left">
          <DialogTitle size="sm">{version ? `What's new in ${version}` : "What's new"}</DialogTitle>
        </DialogHeader>
        <div className="max-h-[56vh] overflow-y-auto pr-1 text-foreground text-sm">
          {releaseNotes ? (
            <div className="flex flex-col gap-2 [&_a]:text-foreground [&_a]:underline [&_a]:underline-offset-2 [&_code]:font-mono [&_code]:text-xs [&_h1]:mt-3 [&_h1]:font-semibold [&_h1]:text-base [&_h2]:mt-3 [&_h2]:font-medium [&_h2]:text-foreground [&_h2]:text-sm [&_h3]:mt-2 [&_h3]:font-medium [&_li]:my-0.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:text-muted-foreground [&_ul]:list-disc [&_ul]:pl-5">
              <ReactMarkdown components={markdownComponents}>{releaseNotes}</ReactMarkdown>
            </div>
          ) : (
            <p className="text-muted-foreground">No release notes for this version.</p>
          )}
        </div>
        <DialogFooter variant="inline">
          <Button onClick={() => onOpenChange(false)} variant="outline">
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

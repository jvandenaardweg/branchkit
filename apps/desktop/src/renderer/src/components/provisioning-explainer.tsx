import { Button } from "@branchkit/ui/components/button";
import { Card } from "@branchkit/ui/components/card";

const STEPS: Array<{ body: string; title: string }> = [
  {
    title: "A worktree appears",
    body: "You — or an agent like Claude Code or Cursor — branches the code into a git worktree.",
  },
  {
    title: "Its database is cloned from the snapshot",
    body: "Schema, migrations, and data in one instant CREATE DATABASE … TEMPLATE copy. Parallel branches never share state.",
  },
  {
    title: "Its env file gets the branch's DATABASE_URL",
    body: "The worktree's env file (.env.local, .envrc, …) is detected and written, so whatever runs there connects to its own database — no copy-pasting connection strings.",
  },
  {
    title: "When the worktree disappears, the database is marked as orphaned",
    body: "Nothing is dropped automatically: sweep orphaned databases from the app whenever you like, or enable auto-drop in the project settings.",
  },
];

/**
 * The "how zero-click provisioning works" education card. Full variant tops the
 * Integrations view (all four lifecycle steps); the compact variant is the
 * topology empty state's teaser (first three steps + a setup button).
 */
export function ProvisioningExplainer({ compact = false, onOpenIntegrations }: { compact?: boolean; onOpenIntegrations?: () => void }) {
  const steps = compact ? STEPS.slice(0, 3) : STEPS;

  return (
    <Card padding="md" variant="inset">
      <div>
        <p className="font-medium text-foreground text-xs">{compact ? "No worktree databases yet" : "How zero-click provisioning works"}</p>
        {compact ? (
          <p className="mt-1 text-muted-foreground text-xs">Set up an integration once and every new worktree gets its own database:</p>
        ) : null}
      </div>
      <ol className="flex flex-col gap-2.5">
        {steps.map((step, index) => (
          <li className="flex items-start gap-2.5" key={step.title}>
            <span className="mt-px flex size-4 shrink-0 items-center justify-center rounded-full bg-surface-3 font-medium text-[10px] text-muted-foreground">
              {index + 1}
            </span>
            <span className="flex flex-col gap-0.5 text-xs">
              <span className="font-medium text-foreground">{step.title}</span>
              <span className="text-muted-foreground">{step.body}</span>
            </span>
          </li>
        ))}
      </ol>
      {compact && onOpenIntegrations ? (
        <Button className="self-start" onClick={onOpenIntegrations} size="sm" variant="outline">
          Set up integrations
        </Button>
      ) : null}
    </Card>
  );
}

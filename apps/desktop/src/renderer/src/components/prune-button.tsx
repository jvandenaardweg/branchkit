import { useState } from "react";
import { Button } from "./ui/button";

export function PruneButton({ projectId, onPruned }: { projectId: string; onPruned: () => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const prune = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const pruned = await window.api.prune(projectId);
      setMessage(pruned.length > 0 ? `pruned ${pruned.length}` : "nothing to prune");
      onPruned();
    } catch {
      setMessage("failed");
    } finally {
      setBusy(false);
      setTimeout(() => setMessage(null), 2500);
    }
  };

  return (
    <div className="flex items-center gap-2">
      {message ? <span className="text-faint text-xs">{message}</span> : null}
      <Button
        disabled={busy}
        onClick={prune}
        title="Remove git records for worktrees whose folder was deleted. Does not delete any files."
        variant="ghost"
      >
        {busy ? "pruning…" : "Prune stale"}
      </Button>
    </div>
  );
}

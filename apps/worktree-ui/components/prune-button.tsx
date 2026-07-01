"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

export function PruneButton({ onPruned }: { onPruned: () => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const prune = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/prune", { method: "POST" });
      const data = (await response.json()) as { pruned?: string[]; error?: string };
      const count = data.pruned?.length ?? 0;
      setMessage(count > 0 ? `pruned ${count}` : "nothing to prune");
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

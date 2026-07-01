import { LayersIcon, PlusIcon } from "./icons";
import { Button } from "./ui/button";

export function EmptyState({ onAdd }: { onAdd: () => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
      <div className="flex size-14 items-center justify-center rounded-2xl bg-panel-2 text-green">
        <LayersIcon className="size-7" />
      </div>
      <div>
        <h1 className="font-semibold text-lg text-text">No projects yet</h1>
        <p className="mt-1 max-w-sm text-muted text-sm">
          Add a project to pair a git repository with the Postgres server that hosts its per-worktree databases.
        </p>
      </div>
      <Button onClick={onAdd} variant="default">
        <PlusIcon className="size-4" />
        Add your first project
      </Button>
    </div>
  );
}

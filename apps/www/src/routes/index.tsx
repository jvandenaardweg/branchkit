import { Button } from "@pg-worktrees/ui/components/button";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/")({
  component: Home,
});

function Home() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-6 bg-background px-6 text-center text-foreground">
      <h1 className="text-4xl font-semibold tracking-tight">pg-worktrees</h1>
      <p className="max-w-md text-lg text-muted-foreground">Hello world. The landing page will be designed here.</p>
      <Button>Get started</Button>
    </main>
  );
}

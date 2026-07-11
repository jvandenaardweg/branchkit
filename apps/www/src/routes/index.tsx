import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/")({
  component: Home,
});

function Home() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-white px-6 text-center text-neutral-900 dark:bg-neutral-950 dark:text-neutral-50">
      <h1 className="text-4xl font-semibold tracking-tight">pg-worktrees</h1>
      <p className="max-w-md text-lg text-neutral-600 dark:text-neutral-400">Hello world. The landing page will be designed here.</p>
    </main>
  );
}

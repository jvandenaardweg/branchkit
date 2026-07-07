/**
 * Full-window new-project onboarding: a FlickeringGrid backdrop with a centered card
 * that first creates the project (name / repo / connection — everything else derived via
 * core's defaultNamingForBase), then offers the two things that make the tool zero-click:
 * the machine-global CLI shim and the per-project agent hooks (Claude Code / Cursor). The
 * step list is computed ONCE after create — from the new project's integration status — and
 * auto-slims (a fresh machine sees all steps; an already-wired one goes straight to a recap).
 * Every enrichment step is skippable and stays reachable later via Settings / the
 * Integrations tab. Serves both first-run (/setup, zero projects) and the sidebar's "Add
 * project" (/add, which passes onCancel + a title).
 *
 * Continue kicks the first snapshot build and lets it run in the BACKGROUND (fire-and-forget
 * from the click handler — not an effect, so StrictMode can't double-fire): the run is
 * registered in main's action-service, so the tray shows it and the topology shows it on
 * open, and the wizard neither tracks nor displays it. The project step already gates on
 * testConnection, which verifies the build's preconditions (base DB exists + role can CREATE
 * DATABASE), so a project can't be created unless the background build can succeed. Final
 * navigation is plain (no ?fresh handoff), which is why the topology no longer auto-refreshes.
 */

import { Button } from "@pg-worktrees/ui/components/button";
import { Card } from "@pg-worktrees/ui/components/card";
import { Notice } from "@pg-worktrees/ui/components/notice";
import { cn } from "@pg-worktrees/ui/lib/utils";
import type { CliInstallStatus, IntegrationStatus, IntegrationsStatus } from "@shared/api";
import { planWizardSteps, type WizardPlan, type WizardStep } from "@shared/setup-wizard-model";
import { useCallback, useRef, useState } from "react";
import { FlickeringGrid } from "./flickering-grid";
import { CheckIcon, ChevronLeftIcon, MinusIcon } from "./icons";
import { SetupHooksStep } from "./setup-hooks-step";
import { SetupProjectStep } from "./setup-project-step";
import { StepIndicator } from "./ui/step-indicator";

/** Set once the project is created; the wizard then walks created.plan.steps by index. */
interface CreatedState {
  integrations: IntegrationsStatus;
  plan: WizardPlan;
  projectId: string;
  projectName: string;
}

const STEP_LABELS: Record<WizardStep, string> = {
  project: "Project",
  cli: "CLI",
  hooks: "Agent",
  done: "Done",
};

/**
 * Fallback when the just-created project's integration probe throws (rare — it reads local
 * files right after create). We can't determine the CLI/hook state, so skip enrichment
 * straight to Done rather than guess: the plan is project→done (no empty hooks step), and
 * the recap shows the CLI as "skipped" — never a fabricated "unavailable in this build".
 */
const PROBE_FAILED_STATUS: IntegrationsStatus = {
  cli: { installed: false, onPath: false, state: "not-installed", target: "" },
  tools: [],
};
const PROBE_FAILED_PLAN: WizardPlan = { steps: ["project", "done"], tools: [] };

export function SetupWizard({
  onDone,
  onCancel,
  title = "Create your first project",
}: {
  onDone: (projectId: string) => void;
  /** When present (the "Add project" flow), renders a Cancel button on step 1. */
  onCancel?: () => void;
  title?: string;
}) {
  // index 0 = the project form; >= 1 walks created.plan.steps. `created` is set on the first
  // Continue and preserved when stepping Back to the form (which stays mounted, so its input
  // survives), letting a re-Continue update the same project instead of creating a duplicate.
  const [index, setIndex] = useState(0);
  const [created, setCreated] = useState<CreatedState | null>(null);
  const [cliBusy, setCliBusy] = useState(false);
  const [cliError, setCliError] = useState<string | null>(null);
  const buildKicked = useRef(false);

  const handleCreated = useCallback(async (projectId: string, projectName: string) => {
    // Kick the first snapshot build ONCE (ref-guarded so a Back → re-Continue can't re-run it),
    // in the background: it's registered in main's action-service (tray + topology surface it,
    // including failures), so the wizard neither awaits nor displays it. Swallow the handle's
    // done rejection so a background failure isn't an unhandled rejection here.
    if (!buildKicked.current) {
      buildKicked.current = true;
      window.api.runAction(projectId, { kind: "refresh" }, () => {}).done.catch(() => {});
    }
    const integrations = await window.api.integrations.status(projectId).catch(() => null);
    setCreated({
      projectId,
      projectName,
      plan: integrations ? planWizardSteps(integrations) : PROBE_FAILED_PLAN,
      integrations: integrations ?? PROBE_FAILED_STATUS,
    });
    setIndex(1);
  }, []);

  const advance = useCallback(() => {
    setCliError(null);
    // The Done step renders no advance button, so index can't overshoot the last step.
    setIndex((i) => i + 1);
  }, []);

  const goBack = useCallback(() => {
    setCliError(null);
    setIndex((i) => Math.max(i - 1, 0));
  }, []);

  const updateIntegrations = useCallback((next: IntegrationsStatus) => {
    setCreated((prev) => (prev ? { ...prev, integrations: next } : prev));
  }, []);

  const refreshIntegrations = useCallback(
    async (projectId: string) => {
      const next = await window.api.integrations.status(projectId).catch(() => null);
      if (next) {
        updateIntegrations(next);
      }
    },
    [updateIntegrations]
  );

  const step: WizardStep = created ? created.plan.steps[index] : "project";
  const stepperStepIds: WizardStep[] = created ? created.plan.steps : ["project", "cli", "hooks", "done"];
  const stepperSteps = stepperStepIds.map((id) => ({ id, label: STEP_LABELS[id] }));

  // Steps-phase derivations (created is non-null whenever index >= 1).
  const orderedTools = created
    ? created.plan.tools
        .map((toolName) => created.integrations.tools.find((t) => t.tool === toolName))
        .filter((t): t is IntegrationStatus => Boolean(t))
    : [];
  const cliActionable =
    created != null && step === "cli" && (created.integrations.cli.state === "not-installed" || created.integrations.cli.state === "stale");

  const installCli = async () => {
    if (!created) {
      return;
    }
    setCliBusy(true);
    setCliError(null);
    try {
      const result = await window.api.cli.install();
      if (result.state !== "installed") {
        setCliError(result.error ?? "The command-line tool could not be installed.");
        return;
      }
      await refreshIntegrations(created.projectId);
      advance();
    } catch (err) {
      setCliError(err instanceof Error ? err.message : "failed to install the command-line tool");
    } finally {
      setCliBusy(false);
    }
  };

  return (
    <div className="relative flex h-screen flex-col overflow-hidden bg-background text-foreground">
      {/* Flicker is the form aesthetic; freeze it once the enrichment steps begin, so it
          doesn't compete with a 60fps canvas. */}
      <FlickeringGrid className="pointer-events-none absolute inset-0" maxOpacity={0.1} paused={index > 0} />
      {/* Keeps the frameless window draggable; content stays padded away (py-14). */}
      <div className="app-drag absolute inset-x-0 top-0 z-10 h-14" />
      <div className="relative z-10 flex flex-1 items-center justify-center overflow-y-auto px-8 py-14">
        <div className="flex w-full max-w-md flex-col gap-10">
          {/* Match the card's px-8 so the rail's pips align with the card content below. */}
          <div className="px-8">
            <StepIndicator current={step} steps={stepperSteps} />
          </div>
          <Card className="w-full p-8 shadow-[0_8px_50px_0_rgba(0,0,0,0.3)]" variant="shell">
            {/* The project form stays mounted (hidden past step 1) so stepping Back preserves
                its input; existingProjectId makes a re-Continue update rather than re-create. */}
            <div className={index === 0 ? "" : "hidden"}>
              <SetupProjectStep
                existingProjectId={created?.projectId ?? null}
                onCancel={onCancel}
                onCreated={handleCreated}
                title={title}
              />
            </div>
            {index >= 1 && created ? (
              <div className="flex flex-col gap-6">
                {step === "cli" ? <CliStep cli={created.integrations.cli} /> : null}
                {step === "hooks" ? (
                  <SetupHooksStep
                    integrations={created.integrations}
                    onApplied={updateIntegrations}
                    onCliInstalled={() => refreshIntegrations(created.projectId)}
                    projectId={created.projectId}
                    tools={orderedTools}
                  />
                ) : null}
                {step === "done" ? (
                  <DoneStep
                    integrations={created.integrations}
                    onOpen={() => onDone(created.projectId)}
                    plan={created.plan}
                    projectName={created.projectName}
                  />
                ) : null}

                {step === "done" ? null : (
                  <div className="flex flex-col gap-4">
                    {cliError ? <Notice tone="red">{cliError}</Notice> : null}
                    <div className="flex items-center gap-2">
                      <Button aria-label="Back" disabled={cliBusy} onClick={goBack} square variant="outline">
                        <ChevronLeftIcon />
                      </Button>
                      <div className="ml-auto flex gap-2">
                        {cliActionable || step === "hooks" ? (
                          <Button disabled={cliBusy} onClick={advance} variant="outline">
                            Skip for now
                          </Button>
                        ) : null}
                        {cliActionable ? (
                          <Button disabled={cliBusy} onClick={installCli}>
                            {cliBusy
                              ? "installing…"
                              : created.integrations.cli.state === "stale"
                                ? "Update & continue"
                                : "Install & continue"}
                          </Button>
                        ) : (
                          <Button onClick={advance}>Continue</Button>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            ) : null}
          </Card>
        </div>
      </div>
    </div>
  );
}

/** The CLI step's body — always shown, adapting to the shim's state. */
function CliStep({ cli }: { cli: CliInstallStatus }) {
  if (cli.state === "installed") {
    return (
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <CheckIcon className="size-4 shrink-0 text-green" />
          <h2 className="font-semibold text-base text-foreground">Command-line tool ready</h2>
        </div>
        <p className="text-muted-foreground text-sm">
          The <span className="font-mono">pg-worktrees</span> shim is already installed at <span className="font-mono">{cli.target}</span> —
          no action needed. Agents and worktree hooks use it to provision database branches.
        </p>
      </div>
    );
  }
  if (cli.state === "unavailable") {
    return (
      <div className="flex flex-col gap-3">
        <h2 className="font-semibold text-base text-foreground">Command-line tool</h2>
        <p className="text-muted-foreground text-sm">
          Not available in this build — a development build without <span className="font-mono">pnpm build:cli</span>. The packaged app
          installs it for you.
        </p>
      </div>
    );
  }
  // not-installed | stale — offer the install/update.
  return (
    <div className="flex flex-col gap-3">
      <div>
        <h2 className="font-semibold text-base text-foreground">
          {cli.state === "stale" ? "Update the command-line tool" : "Install the command-line tool"}
        </h2>
        <p className="mt-1 text-muted-foreground text-sm">Agents and worktree hooks provision database branches through a small CLI:</p>
      </div>
      <Card padding="none" variant="inset">
        <pre className="overflow-auto p-3 font-mono text-foreground text-xs">
          {`$ pg-worktrees ensure --worktree <path>
  → clones a database branch
  → writes the worktree's env file`}
        </pre>
      </Card>
      <p className="text-muted-foreground text-xs">
        Installs to <span className="font-mono">{cli.target || "~/.local/bin/pg-worktrees"}</span>. No Docker required. Uninstall anytime
        from Settings.
      </p>
    </div>
  );
}

type RecapTone = "ok" | "skipped";

function RecapRow({ tone, label }: { tone: RecapTone; label: string }) {
  return (
    <div className="flex items-center gap-2.5 text-sm">
      <span className="flex size-4 shrink-0 items-center justify-center">
        {tone === "ok" ? <CheckIcon className="size-4 text-green" /> : <MinusIcon aria-hidden className="size-4 text-faint" />}
      </span>
      <span className={cn(tone === "ok" ? "text-foreground" : "text-muted-foreground")}>{label}</span>
    </div>
  );
}

function DoneStep({
  integrations,
  plan,
  projectName,
  onOpen,
}: {
  integrations: IntegrationsStatus;
  plan: WizardPlan;
  projectName: string;
  onOpen: () => void;
}) {
  const cliTone: RecapTone = integrations.cli.state === "installed" ? "ok" : "skipped";
  const cliLabel =
    integrations.cli.state === "installed"
      ? "Command-line tool installed"
      : integrations.cli.state === "unavailable"
        ? "Command-line tool — unavailable in this build"
        : "Command-line tool — skipped";

  return (
    <div className="flex flex-col gap-6">
      <h2 className="text-center font-semibold text-foreground text-lg">{projectName} is ready</h2>
      <div className="mx-auto flex flex-col gap-2">
        <RecapRow label={cliLabel} tone={cliTone} />
        {plan.tools.map((toolName) => {
          const tool = integrations.tools.find((t) => t.tool === toolName);
          if (!tool) {
            return null;
          }
          const tone: RecapTone = tool.state === "configured" ? "ok" : "skipped";
          const label =
            tool.state === "configured"
              ? `${tool.label} hooked up`
              : tool.state === "manual"
                ? `${tool.label} — manual setup needed`
                : `${tool.label} — skipped`;
          return <RecapRow key={tool.tool} label={label} tone={tone} />;
        })}
      </div>
      <p className="text-center text-muted-foreground text-sm">
        Try it: create a worktree from your agent or <span className="font-mono">git worktree add</span>. Its database branch appears here,
        already cloned and wired into its env file.
      </p>
      <Button className="mx-auto" onClick={onOpen}>
        Open project
      </Button>
    </div>
  );
}

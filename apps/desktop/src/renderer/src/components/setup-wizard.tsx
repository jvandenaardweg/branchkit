/**
 * Full-window new-project onboarding: a FlickeringGrid backdrop with a centered card
 * that first creates the project (name / repo / connection — everything else derived via
 * core's defaultNamingForBase), then offers the two things that make the tool zero-click:
 * the machine-global CLI shim and the per-project agent hooks (Claude Code / Cursor). The
 * step list is computed ONCE after create — from the new project's integration status. Every
 * step always appears; the cli/hooks steps adapt to what's already set up rather than drop.
 * The hooks step is skippable and both enrichments stay reachable later via Settings /
 * the Integrations tab; the CLI step only offers Install & continue (or plain Continue
 * once the shim is present). Serves both first-run (/setup, zero projects) and the sidebar's "Add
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

import { Button } from "@branchkit/ui/components/button";
import { Card } from "@branchkit/ui/components/card";
import { Notice } from "@branchkit/ui/components/notice";
import type { CliInstallStatus, IntegrationStatus, IntegrationsStatus } from "@shared/api";
import { planWizardSteps, type WizardPlan, type WizardStep } from "@shared/setup-wizard-model";
import { useCallback, useRef, useState } from "react";

import { isMac } from "../lib/platform";
import { reportFailure } from "../lib/report-failure";
import { CliDemoTerminal } from "./cli-demo-terminal";
import { FlickeringGrid } from "./flickering-grid";
import { BotIcon, CheckIcon, ChevronLeftIcon } from "./icons";
import { SetupHooksStep } from "./setup-hooks-step";
import { SetupProjectStep } from "./setup-project-step";
import { SetupStepIcon } from "./setup-step-icon";
import { ConfirmDialog } from "./ui/confirm-dialog";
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
  hooks: "AI Agents",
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

/** What is set up for the agents, or null when that can't be read, which it then says. */
const readIntegrations = (projectId: string): Promise<IntegrationsStatus | null> =>
  window.api.integrations.status(projectId).catch((error: unknown) => {
    reportFailure("Could not read the setup of your agents", error);

    return null;
  });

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
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  // The connection string the last snapshot build was kicked for — keyed (not a boolean)
  // so a Back → change-connection → re-Continue rebuilds for the NEW base instead of
  // finishing the wizard with a snapshot of the old one.
  const buildKickedFor = useRef<string | null>(null);

  const handleCreated = useCallback(async (projectId: string, projectName: string, connection: string) => {
    // Kick the first snapshot build in the background (guarded per connection, so a plain
    // Back → re-Continue can't re-run it): it's registered in main's action-service (tray +
    // topology surface it, including failures), so the wizard neither awaits nor displays it.
    // Swallow the handle's done rejection so a background failure isn't an unhandled rejection here.
    if (buildKickedFor.current !== connection) {
      buildKickedFor.current = connection;
      window.api.runAction(projectId, { kind: "refresh" }, () => {}).done.catch(() => {});
    }

    const integrations = await readIntegrations(projectId);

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
      const next = await readIntegrations(projectId);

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

  // Drives the hooks step's single advance button: "Skip for now" reads honestly only
  // while nothing is configured; once a tool is set up, moving on is a plain Continue.
  const anyToolConfigured = orderedTools.some((tool) => tool.state === "configured");

  // Cancel on the form BEFORE anything was created just leaves; after a Back the project
  // (and its background build) already exist, so "Cancel" must not silently keep them —
  // confirm whether to discard the project or return to the wizard with it kept.
  const handleCancel = onCancel ? () => (created ? setConfirmDiscard(true) : onCancel()) : undefined;

  const discardProject = async () => {
    if (!created) {
      return;
    }

    setDiscarding(true);

    try {
      await window.api.projects.remove(created.projectId);
    } finally {
      setDiscarding(false);
      setConfirmDiscard(false);
      onCancel?.();
    }
  };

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
    <div className="relative flex h-full flex-col overflow-hidden bg-background text-foreground">
      <FlickeringGrid className="pointer-events-none absolute inset-0" maxOpacity={0.1} />
      {/* Keeps the frameless mac window draggable; content stays padded away (py-14).
          Omitted on framed (Linux) windows, where the overlay would swallow clicks. */}
      {isMac ? <div className="app-drag absolute inset-x-0 top-0 z-10 h-14" /> : null}
      {/* my-auto (not items-center): flex centering on an overflow container clips the
          overflow ABOVE center when content is taller than the viewport — auto margins
          center when there's room and degrade to normal scroll when there isn't. */}
      <div className="relative z-10 flex flex-1 justify-center overflow-y-auto px-8 py-14">
        <div className="my-auto flex w-full max-w-md flex-col gap-10">
          {/* Match the card's px-8 so the rail's pips align with the card content below. */}
          <div className="px-8">
            <StepIndicator current={step} steps={stepperSteps} />
          </div>
          <Card className="w-full" elevated padding="lg" variant="shell">
            {/* The project form stays mounted (hidden past step 1) so stepping Back preserves
                its input; existingProjectId makes a re-Continue update rather than re-create. */}
            <div className={index === 0 ? "" : "hidden"}>
              <SetupProjectStep
                existingProjectId={created?.projectId ?? null}
                onCancel={handleCancel}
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
                {step === "done" ? <DoneStep onOpen={() => onDone(created.projectId)} projectName={created.projectName} /> : null}

                {step === "done" ? null : (
                  <div className="flex flex-col gap-4">
                    {cliError ? <Notice tone="red">{cliError}</Notice> : null}
                    <div className="flex items-center gap-2">
                      <Button aria-label="Back" disabled={cliBusy} onClick={goBack} square variant="outline">
                        <ChevronLeftIcon />
                      </Button>
                      <div className="ml-auto flex gap-2">
                        {/* One advance button per step — two differently-worded buttons doing the
                            same thing read as a choice that isn't one. */}
                        {step === "hooks" ? (
                          anyToolConfigured ? (
                            <Button onClick={advance}>Continue</Button>
                          ) : (
                            <Button onClick={advance} variant="outline">
                              Skip for now
                            </Button>
                          )
                        ) : cliActionable ? (
                          <Button loading={cliBusy} onClick={installCli}>
                            {cliBusy
                              ? "Installing…"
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
      <ConfirmDialog
        busy={discarding}
        busyLabel="Discarding…"
        confirmLabel="Discard project"
        description={
          created ? (
            <>
              “{created.projectName}” was already created when you continued. Discard removes it from the app; Cancel returns to the wizard
              with it kept.
            </>
          ) : undefined
        }
        onConfirm={() => void discardProject()}
        onOpenChange={setConfirmDiscard}
        open={confirmDiscard}
        title="Discard new project?"
        tone="destructive"
      />
    </div>
  );
}

/** The CLI step's body — always shown, adapting to the shim's state. */
function CliStep({ cli }: { cli: CliInstallStatus }) {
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

  // installed | stale | not-installed — same pitch for all three; only the closing line differs.
  return (
    <div>
      <SetupStepIcon step="cli" />
      <div className="mt-4 text-center">
        <h2 className="font-semibold text-foreground text-xl">
          {cli.state === "stale" ? "Update the command-line tool" : "Install the command-line tool"}
        </h2>
        <p className="mt-1 text-muted-foreground text-sm">
          You'll use this app to see and manage your database branches. Your tools can't click buttons — they use the CLI:
        </p>
      </div>
      <div className="mt-8 flex flex-col gap-3">
        <CliDemoTerminal />
        <p className="flex items-center justify-center gap-1.5 text-muted-foreground text-xs">
          <BotIcon className="size-4 shrink-0" />
          Run automatically by coding agents and worktree hooks.
        </p>
        {cli.state === "installed" ? (
          <div className="flex items-center justify-center gap-2 text-green text-sm">
            <CheckIcon className="size-4 shrink-0" />
            <span>Already installed — no action needed.</span>
          </div>
        ) : (
          <p className="text-muted-foreground text-xs">
            Installs to <span className="font-mono">{cli.target || "~/.local/bin/branchkit-desktop"}</span>. No Docker required. Uninstall
            anytime from Settings.
          </p>
        )}
      </div>
    </div>
  );
}

function DoneStep({ projectName, onOpen }: { projectName: string; onOpen: () => void }) {
  return (
    <div>
      <SetupStepIcon step="done" />
      <div className="mt-4 text-center">
        <h2 className="font-semibold text-foreground text-xl">Project is ready</h2>
        <p className="mt-1 text-muted-foreground text-sm">
          Create a worktree in {projectName} from your agent or with <span className="font-mono">git worktree add</span> — its database
          branch appears here, already cloned and wired into its env file.
        </p>
        {/* The build was kicked fire-and-forget on Continue — say so, or the promise above
            reads as already-delivered while the first clone may still be waiting on it. */}
        <p className="mt-2 text-faint text-xs">The first snapshot is building in the background — progress shows in the menu bar.</p>
      </div>
      <div className="mt-8 flex">
        <Button className="mx-auto" onClick={onOpen}>
          Open project
        </Button>
      </div>
    </div>
  );
}

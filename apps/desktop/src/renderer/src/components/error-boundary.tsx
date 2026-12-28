import { Button } from "@branchkit/ui/components/button";
import { Card } from "@branchkit/ui/components/card";
import { Notice } from "@branchkit/ui/components/notice";
import { Component, createRef, type ErrorInfo, type ReactNode } from "react";

import { copyText } from "../lib/copy-text";
import { CopyIcon, RefreshIcon } from "./icons";

interface Props {
  children: ReactNode;
  /** `screen` (default) fills the window; `panel` keeps the crash inside a pane so the shell survives. */
  variant?: "screen" | "panel";
}

interface State {
  error: Error | null;
}

/**
 * Error boundary. A render-time throw below would otherwise blank the window (React
 * unmounts the whole tree on an uncaught error), so we catch it and show a centered card
 * with the failure and recovery affordances. Deliberately self-contained: the top-level
 * instance wraps the app's providers (any of which could be what threw) and its own UI
 * leans only on context-free primitives, so the fallback can always render. The `panel`
 * variant scopes a crash to one pane (e.g. the detail panel) instead of dropping the
 * whole window mid-operation.
 */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null };
  private headingRef = createRef<HTMLHeadingElement>();

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    // Surface in devtools too — the card shows the message + stack, this keeps the
    // component stack (which the Error object doesn't carry) for debugging.
    console.error("Uncaught render error:", error, info.componentStack);
  }

  override componentDidUpdate(_prevProps: Props, prevState: State) {
    // Move focus to the alert heading when the fallback first appears so a screen reader
    // (and keyboard) land on the error, not wherever focus was when the tree unmounted.
    if (!prevState.error && this.state.error) {
      this.headingRef.current?.focus();
    }
  }

  private handleRetry = () => {
    // Soft recovery: clear the error and re-render the tree. If whatever threw is
    // deterministic it'll throw again and we're back here — but transient throws recover
    // without losing the whole window (which a full reload would).
    this.setState({ error: null });
  };

  override render() {
    const { error } = this.state;

    if (!error) {
      return this.props.children;
    }

    const details = `${error.name}: ${error.message}${error.stack ? `\n\n${error.stack}` : ""}`;
    const panel = (this.props.variant ?? "screen") === "panel";

    return (
      <div
        className={
          panel
            ? "flex h-full min-w-0 items-start justify-center overflow-y-auto bg-card p-4 text-foreground"
            : "flex h-screen items-center justify-center bg-background p-6 text-foreground"
        }
        role="alert"
      >
        <Card className="w-full max-w-lg" variant="default">
          <h1 className="font-semibold text-base text-foreground outline-none" ref={this.headingRef} tabIndex={-1}>
            Something went wrong
          </h1>
          <p className="text-muted-foreground text-sm">
            The app hit an unexpected error and couldn't finish rendering. Trying again usually clears a transient glitch; if it keeps
            happening, reload — the details below can help track down the cause.
          </p>
          <Notice tone="red">
            <p className="break-words font-medium">
              {error.name}: {error.message}
            </p>
          </Notice>
          {error.stack ? (
            <details className="rounded-lg border border-border bg-surface-2">
              <summary className="cursor-pointer select-none px-3 py-2 font-medium text-muted-foreground text-sm">Details</summary>
              <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words border-border border-t px-3 py-2 font-mono text-[11px] text-muted-foreground leading-relaxed">
                {error.stack}
              </pre>
            </details>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button onClick={this.handleRetry}>
              <RefreshIcon data-icon="inline-start" />
              Try again
            </Button>
            <Button onClick={() => window.location.reload()} variant="outline">
              Reload app
            </Button>
            <Button onClick={() => copyText(details)} variant="ghost">
              <CopyIcon data-icon="inline-start" />
              Copy error
            </Button>
          </div>
        </Card>
      </div>
    );
  }
}

import { Component, type ErrorInfo, type ReactNode } from "react";
import { RefreshIcon } from "./icons";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import { Notice } from "./ui/notice";

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Top-level error boundary. A render-time throw anywhere below would otherwise blank the
 * window (React unmounts the whole tree on an uncaught error), so we catch it and show a
 * centered card with the failure and a reload. Deliberately self-contained: it wraps the
 * app's providers (any of which could be what threw) and its own UI leans only on
 * context-free primitives, so the fallback can always render.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Surface in devtools too — the card shows the message + stack, this keeps the
    // component stack (which the Error object doesn't carry) for debugging.
    console.error("Uncaught render error:", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) {
      return this.props.children;
    }
    return (
      <div className="flex h-screen items-center justify-center bg-bg p-6 text-text">
        <Card className="w-full max-w-lg" variant="default">
          <h1 className="font-semibold text-base text-text">Something went wrong</h1>
          <p className="text-muted text-sm">
            The app hit an unexpected error and couldn't finish rendering. Reloading usually clears it — if it keeps happening, the details
            below can help track down the cause.
          </p>
          <Notice tone="red">
            <p className="break-words font-medium">
              {error.name}: {error.message}
            </p>
          </Notice>
          {error.stack ? (
            <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-panel-2 p-3 font-mono text-[11px] text-muted leading-relaxed">
              {error.stack}
            </pre>
          ) : null}
          <Button className="self-start" onClick={() => window.location.reload()} variant="default">
            <RefreshIcon />
            Reload app
          </Button>
        </Card>
      </div>
    );
  }
}

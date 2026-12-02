import React from "react";
import { AlertTriangle, RefreshCcw } from "lucide-react";
import { Button } from "@/components/ui/button";

interface ErrorBoundaryState {
  error: Error | null;
}

// Per-playground error boundary — shows an inline error card, doesn't kill the page.
export class PlaygroundErrorBoundary extends React.Component<
  { children: React.ReactNode; name?: string; onReset?: () => void },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error(`[PlaygroundError] ${this.props.name ?? "unknown"}:`, error);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="size-4 text-destructive mt-0.5" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-destructive">
                {this.props.name ?? "Component"} crashed
              </p>
              <p className="mt-1 truncate font-mono text-xs text-muted-foreground">
                {this.state.error.message}
              </p>
              <Button
                variant="outline"
                size="sm"
                className="mt-3"
                onClick={() => {
                  this.setState({ error: null });
                  this.props.onReset?.();
                }}
              >
                <RefreshCcw className="mr-2 size-3.5" /> Reset
              </Button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
